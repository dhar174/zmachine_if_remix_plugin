import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { genericIdentity, runGeneric } from "../src/native/generic.ts";
import { decodeZString, detectDynamicRoomReuse, extractQuetzalUmem, extractStatusHeadline, genericRoomTracking, indexZ5Story,
  inspectZ5Checkpoint, qualifyGenericRoomInspection, readInformNameAddresses, verifiedInformSynonyms,
  Z5StoryIndexCache } from "../src/turn/z5-inspector.ts";
import { advanceGenericRemixOnNativePlay, applyGenericRemixTransition, applyScenePresentation,
  genericRemixNativeAdvanceConsistent, historicalGenericRemixNativeAdvanceConsistent,
  legacyGenericRemixNativeAdvanceConsistent, resolveCurrentAnchor } from "../src/turn/generic-remix.ts";
import type { GenericRemixState } from "../src/turn/generic-remix-contracts.ts";
import type { RetainedStoryProfile } from "../src/turn/z5-inspector.ts";

const twoRoomPath = new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url);
const pinnedFixturePath = new URL("../../tests/fixtures/zmachine/fixture.z5", import.meta.url);

function makeQuetzal(memory: Buffer): string {
  const umemLen = memory.length;
  const umemChunk = Buffer.alloc(8 + umemLen + (umemLen % 2));
  umemChunk.write("UMem", 0, "ascii");
  umemChunk.writeUInt32BE(umemLen, 4);
  memory.copy(umemChunk, 8);
  const ifzs = Buffer.from("IFZS", "ascii");
  const form = Buffer.alloc(8 + ifzs.length + umemChunk.length);
  form.write("FORM", 0, "ascii");
  form.writeUInt32BE(ifzs.length + umemChunk.length, 4);
  ifzs.copy(form, 8);
  umemChunk.copy(form, 12);
  return form.toString("base64");
}

function encodeZWord(text: string): Buffer {
  // Simple lowercase/space V5 3-word encoder for deterministic synthetic fixture tests.
  const zc: number[] = [];
  for (const ch of text) {
    if (ch === " ") zc.push(0);
    else if (ch >= "a" && ch <= "z") zc.push(ch.charCodeAt(0) - 97 + 6);
    else if (ch >= "A" && ch <= "Z") zc.push(4, ch.charCodeAt(0) - 65 + 6);
  }
  while (zc.length === 0 || zc.length % 3 !== 0) zc.push(5);
  const words = zc.length / 3;
  const out = Buffer.alloc(words * 2);
  for (let i = 0; i < words; i++) {
    const a = zc[i * 3]!, b = zc[i * 3 + 1]!, c = zc[i * 3 + 2]!;
    const val = ((i === words - 1 ? 1 : 0) << 15) | (a << 10) | (b << 5) | c;
    out.writeUInt16BE(val, i * 2);
  }
  return out;
}

function makeSyntheticV5(configure: (story: Buffer, writeObject: (obj: number, fields: {
  parent?: number; sibling?: number; child?: number; name: string; propAddr: number;
}) => void, globalsOffset: number, dictOffset: number) => void) {
  const abbrev = 0x40; // 192 bytes (32*3*2) at 0x40..0xff
  const dict = 0x100; // 4 + 9 = 13 bytes -> 0x10d
  const objs = 0x120; // defaults (126 bytes) + objects
  const table = objs + 126;
  const globals = 0x260; // 480 bytes -> 0x440
  const dynamic = 0x460;
  const high = 0x460;
  const end = 0x500;
  const story = Buffer.alloc(end);
  story[0] = 5;
  story.writeUInt16BE(high, 0x04);
  story.writeUInt16BE(high + 4, 0x06); // PC
  story.writeUInt16BE(dict, 0x08);
  story.writeUInt16BE(objs, 0x0a);
  story.writeUInt16BE(globals, 0x0c);
  story.writeUInt16BE(dynamic, 0x0e);
  story.writeUInt16BE(abbrev, 0x18);
  story.writeUInt16BE(end / 4, 0x1a);
  // 1-entry sorted dict ("look")
  story[dict] = 0;
  story[dict + 1] = 9;
  story.writeInt16BE(1, dict + 2);
  encodeZWord("look").subarray(0, 6).copy(story, dict + 4);

  const writeObject = (obj: number, fields: { parent?: number; sibling?: number; child?: number; name: string; propAddr: number }) => {
    const entry = table + (obj - 1) * 14;
    story.writeUInt16BE(fields.parent ?? 0, entry + 6);
    story.writeUInt16BE(fields.sibling ?? 0, entry + 8);
    story.writeUInt16BE(fields.child ?? 0, entry + 10);
    story.writeUInt16BE(fields.propAddr, entry + 12);
    const enc = encodeZWord(fields.name);
    story[fields.propAddr] = enc.length / 2;
    enc.copy(story, fields.propAddr + 1);
  };
  configure(story, writeObject, globals, dict);
  const checksum = story.subarray(64, end).reduce((s, b) => (s + b) & 0xffff, 0);
  story.writeUInt16BE(checksum, 0x1c);
  const sha = createHash("sha256").update(story).digest("hex");
  const checkpointFor = (memory: Buffer, status: string) => ({
    vm: { boundary: { kind: "line" }, payload: { quetzalB64: makeQuetzal(memory), readData: { buffer: Array(80).fill(0) } } },
    rng: { startup: 1, current: 1, vm_seed: 1 },
    observation: { input: null, text: "Test text.", status },
  });
  return { story, sha, dynamic, globals, table, checkpointFor };
}

void test("Z5 StoryProfile reuses bounded static analysis without caching runtime observations", () => {
  const story = readFileSync(twoRoomPath);
  const digest = createHash("sha256").update(story).digest("hex");
  let row: { digest: string; build: string; version: number; body: string } | undefined;
  let reads = 0, writes = 0;
  const profile: RetainedStoryProfile = {
    key: "retained-story", cache: new Z5StoryIndexCache(),
    read: (sha: string, build: string, version: number) => {
      reads++;
      return row?.digest === sha && row.build === build && row.version === version ? row.body : undefined;
    },
    retain: (index, publication) => {
      assert.ok(publication);
      writes++;
      row = { digest: index.story_sha256, ...publication };
      profile.cache.remember(profile.key, index);
    },
  };
  assert.equal(indexZ5Story(story, "0".repeat(64), profile), undefined);
  assert.deepEqual([reads, writes], [0, 0]);
  const original = indexZ5Story(story, digest, profile);
  assert.ok(original);
  assert.ok(row);
  assert.deepEqual([reads, writes], [1, 1]);
  assert.equal(indexZ5Story(story, digest, profile), original);
  assert.deepEqual([reads, writes], [1, 1]);

  profile.cache = new Z5StoryIndexCache();
  const opening = runGeneric(story, { kind: "bootstrap" });
  const before = inspectZ5Checkpoint(story, opening.checkpoint, { storySha256: digest, profile });
  assert.equal(before?.room.status, "verified");
  assert.equal(before.room.short_name, "Stone Courtyard");
  assert.deepEqual([reads, writes], [2, 1]);
  const moved = runGeneric(story, { kind: "execute", checkpoint: opening.checkpoint, input: { kind: "line", text: "north" } });
  const after = inspectZ5Checkpoint(story, moved.checkpoint, { storySha256: digest, profile });
  assert.equal(after?.room.status, "verified");
  assert.equal(after.room.short_name, "Timber Study");
  assert.deepEqual([reads, writes], [2, 1]);

  const different = Buffer.from(story);
  different.writeUInt16BE(story.readUInt16BE(2) ^ 1, 2);
  assert.equal(indexZ5Story(different, digest, profile), undefined);
  assert.equal(indexZ5Story(Buffer.alloc(64), undefined, profile), undefined);
  assert.deepEqual([reads, writes], [2, 1]);

  for (const corrupt of [{ build: "obsolete" }, { version: 2 }, { body: "{" },
    { body: JSON.stringify({ ...original, globals: 65535 }) },
    { body: JSON.stringify({ ...original, fingerprint: { ...original.fingerprint, turn_counter_global: 2 } }) },
    { body: " ".repeat(512 * 1024 + 1) }]) {
    assert.ok(row);
    row = { ...row, ...corrupt };
    profile.cache = new Z5StoryIndexCache();
    assert.deepEqual(indexZ5Story(story, digest, profile), original);
  }
  assert.deepEqual([reads, writes], [8, 7]);
  profile.cache.forget(profile.key);
  assert.equal(profile.cache.get(profile.key, digest), undefined);
  assert.deepEqual(indexZ5Story(story, digest, profile), original);
  assert.deepEqual([reads, writes], [9, 7]);
  assert.notEqual(indexZ5Story(different, undefined, profile)?.story_sha256, digest);
  assert.deepEqual([reads, writes], [10, 8]);
});

void test("Z5 intake separates compiler header markers from qualified library metadata", () => {
  for (const [path, serial] of [[twoRoomPath, "261215"], [pinnedFixturePath, "261022"]] as const) {
    const index = indexZ5Story(readFileSync(path));
    assert.equal(index?.compiler, "inform6");
    assert.equal(index.compiler_version, "6.44");
    assert.deepEqual(index.fingerprint, {
      release: 1, serial, library: "inform6_standard", library_version: "6.12.8",
      turn_counter_global: 13, parser_profile: "inform_standard",
    });
  }

  const different = Buffer.from(readFileSync(twoRoomPath));
  different.writeUInt16BE(42, 0x02);
  const headerOnly = indexZ5Story(different);
  assert.equal(headerOnly?.compiler_version, "6.44");
  assert.deepEqual(headerOnly.fingerprint, {
    release: 42, serial: "261215", library: "unknown", library_version: null,
    turn_counter_global: null, parser_profile: "unknown",
  });

  // Node's ASCII decoder strips high bits, which could turn these bytes into false markers.
  different[0x12] = 0xb2;
  different[0x3c] = 0xb6;
  const unrecognized = indexZ5Story(different);
  assert.equal(unrecognized?.compiler, "generic_v5");
  assert.equal(unrecognized.compiler_version, undefined);
  assert.deepEqual(unrecognized.fingerprint, { ...headerOnly.fingerprint, serial: null });
});

void test("Z5 StoryProfile indexes dictionary-backed object names only for exact verified Inform layouts", () => {
  const story = readFileSync(pinnedFixturePath);
  let publication: { version: number; body: string } | undefined;
  let writes = 0;
  const profile: RetainedStoryProfile = {
    key: "inform-object-names", cache: new Z5StoryIndexCache(),
    read: (_sha, _build, version) => publication?.version === version ? publication.body : undefined,
    retain: (index, value) => { writes++; publication = value; profile.cache.remember(profile.key, index); },
  };
  const index = indexZ5Story(story, undefined, profile);
  assert.ok(index);
  assert.deepEqual(index.object_names.find(({ object_number }) => object_number === 30)?.synonyms, ["brass", "key"]);
  assert.deepEqual(index.object_names.find(({ object_number }) => object_number === 35)?.synonyms, ["basalt", "pedestal", "anchor"]);
  assert.equal(indexZ5Story(story, undefined, profile), index);

  profile.cache = new Z5StoryIndexCache();
  assert.deepEqual(indexZ5Story(story, undefined, profile), index);
  assert.equal(writes, 1);

  const different = Buffer.from(story);
  different.writeUInt16BE(42, 0x02);
  const unverified = indexZ5Story(different);
  assert.deepEqual(unverified?.object_names, []);
  assert.ok(unverified?.vocabulary.includes("brass"));
});

void test("Z5 Inform name verification rejects invalid property tables or changed dictionary references", () => {
  const story = readFileSync(pinnedFixturePath);
  const index = indexZ5Story(story);
  assert.ok(index);
  const memory = story.subarray(0, index.dynamic);
  const object = 30;
  const pointer = index.objects + 126 + (object - 1) * 14 + 12;
  const nameAddresses = readInformNameAddresses(memory, index, object);
  assert.ok(nameAddresses);
  assert.equal(nameAddresses.length, 2);
  assert.deepEqual(verifiedInformSynonyms(story, memory, index, object), ["brass", "key"]);

  const property = memory.readUInt16BE(pointer);
  const [brass, key] = nameAddresses as [number, number];
  const start = memory.indexOf(Buffer.from([brass >> 8, brass & 255, key >> 8, key & 255]), property);
  assert.ok(start > property + 1);
  assert.equal(memory[start - 2], 0x81);
  assert.equal(memory[start - 1], 0x84);
  assert.equal(memory[start + 4], 0);
  for (const damage of [
    (b: Buffer) => b.writeUInt16BE(pointer, pointer),
    (b: Buffer) => b.writeUInt16BE(index.dynamic, pointer),
    (b: Buffer) => b.writeUInt8(4, start - 1),
    (b: Buffer) => b.writeUInt8(0x85, start - 1),
    (b: Buffer) => b.writeUInt8(1, start + 4),
  ]) {
    const changed = Buffer.from(memory);
    damage(changed);
    assert.equal(readInformNameAddresses(changed, index, object), undefined);
    assert.equal(verifiedInformSynonyms(story, changed, index, object), undefined);
  }
  for (const address of [brass + 1, key, index.dynamic - 1]) {
    const changed = Buffer.from(memory);
    changed.writeUInt16BE(address, start);
    assert.deepEqual(readInformNameAddresses(changed, index, object), [address, key]);
    assert.equal(verifiedInformSynonyms(story, changed, index, object), undefined);
  }
  assert.equal(verifiedInformSynonyms(story, memory.subarray(0, -1), index, object), undefined);
});

void test("Z5 Inform synonym projection derives words from exact story bytes after a corrupt cold profile hit", () => {
  const story = readFileSync(pinnedFixturePath);
  const keyObject = 30;
  const profile: RetainedStoryProfile = {
    key: "corrupt-object-names", cache: new Z5StoryIndexCache(),
    read: () => undefined,
    retain: () => undefined,
  };
  const canonical = indexZ5Story(story, undefined, profile);
  assert.ok(canonical);
  assert.ok(canonical.vocabulary.includes("pedestal"));
  const wrongAlphabet = "z".repeat(26);
  const corrupt = { ...canonical, alphabets: [wrongAlphabet, ...canonical.alphabets.slice(1)],
    object_names: canonical.object_names.map((entry) => entry.object_number === keyObject
      ? { ...entry, synonyms: ["brass", "pedestal"] } : entry) };
  profile.read = () => JSON.stringify(corrupt);
  const restored = indexZ5Story(story, canonical.story_sha256, profile);
  assert.ok(restored);
  assert.equal(restored.alphabets[0], wrongAlphabet);
  assert.deepEqual(restored.object_names.find(({ object_number }) => object_number === keyObject)?.synonyms,
    ["brass", "pedestal"]);
  const memory = story.subarray(0, restored.dynamic);
  assert.deepEqual(verifiedInformSynonyms(story, memory, restored, keyObject), ["brass", "key"]);
  const different = Buffer.from(story);
  different.writeUInt16BE(42, 0x02);
  assert.equal(verifiedInformSynonyms(different, memory, restored, keyObject), undefined);
});

void test("Z5 StoryProfile restores vocabulary expanded by Unicode lowercasing", () => {
  const { story, sha } = makeSyntheticV5((bytes, _writeObject, _globals, dictionary) => {
    // Nine Z-characters from a custom A0 alphabet decode to U+0130.
    bytes.writeUInt16BE(0x480, 0x34);
    bytes.writeUInt16BE(0x4d0, 0x36);
    bytes[0x480] = 155;
    bytes.writeUInt16BE(3, 0x4d0);
    bytes.writeUInt16BE(0x4d8, 0x4d6);
    bytes[0x4d8] = 1;
    bytes.writeUInt16BE(0x0130, 0x4d9);
    encodeZWord("aaaaaaaaa").copy(bytes, dictionary + 4);
  });
  let body: string | undefined;
  let publications = 0;
  const profile: RetainedStoryProfile = {
    key: "unicode-story", cache: new Z5StoryIndexCache(),
    read: () => body,
    retain: (_index, publication) => { body = publication?.body; publications++; },
  };
  const decoded = indexZ5Story(story, sha, profile);
  assert.deepEqual(decoded?.vocabulary, ["İ".repeat(9).toLowerCase()]);
  profile.cache = new Z5StoryIndexCache();
  assert.deepEqual(indexZ5Story(story, sha, profile), decoded);
  assert.equal(publications, 1);
});

void test("Z5 inspector decodes two-room Inform 6 story, tracks revisits, and detects dynamic room reuse", () => {
  const story = readFileSync(twoRoomPath);
  const index = indexZ5Story(story);
  assert.ok(index);
  assert.equal(index.compiler, "inform6");
  assert.equal(index.compiler_version, "6.44");
  assert.equal(index.object_count, 27);
  assert.ok(index.vocabulary.includes("north"));
  assert.ok(index.vocabulary.includes("south"));
  assert.ok(index.vocabulary.includes("look"));

  const identity = genericIdentity(index.story_sha256);
  assert.equal(genericRoomTracking(identity), "qualified");
  assert.equal(genericRoomTracking({ ...identity, story_sha256: "f".repeat(64) }), "checkpoint_only");
  assert.equal(genericRoomTracking({ ...identity, runtime_build: "other" }), "checkpoint_only");
  assert.equal(genericRoomTracking({ ...identity, adapter_build: "other" }), "checkpoint_only");
  assert.equal(genericRoomTracking({ ...identity, checkpoint_format: "other" }), "unavailable");
  assert.equal(genericRoomTracking(), "unknown");
  assert.equal(qualifyGenericRoomInspection(undefined, identity), undefined);

  const open = runGeneric(story, { kind: "bootstrap" });
  const start = inspectZ5Checkpoint(story, open.checkpoint);
  assert.ok(start);
  assert.equal(start.room.status, "verified");
  assert.equal(start.room.short_name, "Stone Courtyard");
  assert.equal(qualifyGenericRoomInspection(start, identity)?.room.status, "verified");
  assert.equal(qualifyGenericRoomInspection(start, { ...identity,
    adapter_build: "b8a1d6fee84c22c094d05963ffa688c88ccee99edf22cdf45c196a2546c749cd" })?.room.status, "verified");
  assert.equal(qualifyGenericRoomInspection(start, { ...identity, story_sha256: "f".repeat(64) })?.room.status, "unverified");
  assert.equal(qualifyGenericRoomInspection(start, { ...identity, runtime_build: "other" })?.room.status, "unverified");
  assert.equal(qualifyGenericRoomInspection(start, { ...identity, adapter_build: "other" })?.room.status, "unverified");
  assert.equal(qualifyGenericRoomInspection(start, { ...identity, checkpoint_format: "other" })?.room.status, "unverified");
  const startRoomId = start.room.id;
  const startRoomNum = start.room.object_number;

  const movedNorth = runGeneric(story, { kind: "execute", checkpoint: open.checkpoint, input: { kind: "line", text: "north" } });
  const north = inspectZ5Checkpoint(story, movedNorth.checkpoint);
  assert.ok(north);
  assert.equal(north.room.status, "verified");
  assert.equal(north.room.short_name, "Timber Study");
  assert.notEqual(north.room.id, startRoomId);

  const movedSouth = runGeneric(story, { kind: "execute", checkpoint: movedNorth.checkpoint, input: { kind: "line", text: "south" } });
  const back = inspectZ5Checkpoint(story, movedSouth.checkpoint);
  assert.ok(back);
  assert.equal(back.room.status, "verified");
  assert.equal(back.room.id, startRoomId);
  assert.equal(back.room.object_number, startRoomNum);

  assert.equal(extractStatusHeadline("Stone Courtyard     Score: 0  Moves: 3"), "Stone Courtyard");
  assert.equal(extractStatusHeadline("Maze Room 0/4"), "Maze Room");

  const syntheticBefore = { ...start, room: { ...start.room, status_headline: "Maze Room A" } };
  const syntheticAfter = { ...start, room: { ...start.room, status_headline: "Maze Room B" } };
  assert.equal(detectDynamicRoomReuse(syntheticBefore, syntheticAfter), startRoomNum);

  const downgraded = inspectZ5Checkpoint(story, open.checkpoint, { dynamicRooms: [startRoomNum] });
  assert.ok(downgraded);
  assert.equal(downgraded.room.status, "unverified");
});

void test("suspended checkpoint edits archive their descendants without reviving them in a new checkpoint", () => {
  const state: GenericRemixState = {
    version: "1.0.0", rooms: {}, dynamic_rooms: [], checkpoint_suspended: true,
    checkpoint_presentation: { name: "Old scene", updated_at_revision: 1 },
    entities: [
      { id: "remix:old-room", kind: "location", label: "Old room", description: "Old", anchor_id: "checkpoint", exit_label: "Old" },
      { id: "remix:nested-item", kind: "item", label: "Nested", location_id: "remix:old-room" },
      { id: "remix:carried", kind: "item", label: "Carried", location_id: "remix:player" },
    ],
    facts: [{ id: "fact:old", subject_id: "remix:nested-item", field: "clue", value: "Old clue", visibility: "player" }],
  };
  const source = { checkpoint: { story_sha256: "a".repeat(64), revision: 3, checkpoint_format: "format:ifvms-generic-v1",
    native_state: { pending_input: { kind: "line" as const }, payload_sha256: "b".repeat(64) }, clocks: { policy: "native_running" as const } },
    generic_remix: state };
  const planning = { location_scope: "checkpoint" as const, anchor_id: "checkpoint" as const, persists_on_revisit: false };
  const action = { kind: "presentation.scene" as const, name: "New scene" };
  const archived = applyGenericRemixTransition(source, action, planning, "c".repeat(64));
  assert.ok(archived.ok);
  assert.equal(archived.value.nextState?.checkpoint_presentation?.name, "New scene");
  assert.deepEqual(archived.value.nextState?.entities.map((entity) => entity.id), ["remix:carried"]);
  assert.deepEqual(archived.value.nextState?.suspended_checkpoints?.[0]?.entities.map((entity) => entity.id), ["remix:old-room", "remix:nested-item"]);
  assert.equal(archived.value.nextState?.suspended_checkpoints?.[0]?.facts[0]?.value, "Old clue");
  const legacy = applyGenericRemixTransition(source, action, planning, "c".repeat(64), "legacy");
  assert.ok(legacy.ok);
  assert.equal(legacy.value.nextState?.suspended_checkpoints, undefined);
  assert.equal(legacy.value.nextState?.entities.length, 3);
  const duplicate = applyGenericRemixTransition(source, { kind: "remix.entity", op: "add", entity_kind: "item",
    entity_id: "remix:nested-item", label: "Duplicate" }, planning, "d".repeat(64));
  assert.ok(!duplicate.ok);
  assert.equal(duplicate.error.status, "VALIDATION_FAILED");
  const full = { ...source, generic_remix: { ...state, suspended_checkpoints: Array.from({ length: 128 }, () =>
    ({ presentation: { name: "Archived", updated_at_revision: 1 }, entities: [], facts: [] })) } };
  const overLimit = applyGenericRemixTransition(full, action, planning, "e".repeat(64));
  assert.ok(!overLimit.ok);
  assert.equal(overLimit.error.status, "ABORTED");
});

void test("Z5 inspector supports Inform 6.33 G00 + G03 layout and ZIL ROOMS containers including vehicles", () => {
  // 1) Synthetic ZIL V5 story with ROOMS container (obj 1) -> Harbor (obj 2) -> Rowboat (obj 3) -> Cretin (obj 4) + Brass Lamp (obj 5) + Compass (obj 6),
  // plus Cove (obj 7).
  const zil = makeSyntheticV5((story, writeObject, globals) => {
    writeObject(1, { parent: 0, child: 2, name: "Rooms", propAddr: 0x200 });
    writeObject(2, { parent: 1, sibling: 7, child: 3, name: "Harbor", propAddr: 0x20a });
    writeObject(3, { parent: 2, sibling: 5, child: 4, name: "Rowboat", propAddr: 0x214 });
    writeObject(4, { parent: 3, child: 6, name: "cretin", propAddr: 0x220 });
    writeObject(5, { parent: 2, name: "Brass Lamp", propAddr: 0x22a });
    writeObject(6, { parent: 4, name: "Pocket Watch", propAddr: 0x238 });
    writeObject(7, { parent: 1, name: "Rocky Cove", propAddr: 0x246 });
    story.writeUInt16BE(2, globals); // HERE = Harbor
  });
  const mem1 = Buffer.from(zil.story.subarray(0, zil.dynamic));
  const zilIndex = indexZ5Story(zil.story);
  assert.equal(zilIndex?.compiler, "generic_v5");
  assert.equal(zilIndex.fingerprint.library, "unknown");
  assert.equal(zilIndex.fingerprint.turn_counter_global, null);
  const atHarbor = inspectZ5Checkpoint(zil.story, zil.checkpointFor(mem1, "Harbor   Score: 0  Moves: 1"));
  assert.ok(atHarbor);
  assert.equal(atHarbor.compiler, "zil_rooms");
  assert.equal(atHarbor.room.status, "verified");
  assert.equal(atHarbor.room.object_number, 2);
  assert.equal(atHarbor.room.short_name, "Harbor");
  assert.equal(atHarbor.room.player_object, 4);
  assert.equal(atHarbor.room.rooms_container, 1);
  assert.deepEqual(atHarbor.visible_objects.map((o) => o.name), ["Rowboat", "Brass Lamp"]);
  assert.deepEqual(atHarbor.inventory.map((o) => o.name), ["Pocket Watch"]);

  // Move vehicle + player to Rocky Cove (obj 7), then back to Harbor -> must produce exact same room id.
  const mem2 = Buffer.from(mem1);
  mem2.writeUInt16BE(7, zil.table + (3 - 1) * 14 + 6); // Rowboat parent = 7
  mem2.writeUInt16BE(0, zil.table + (2 - 1) * 14 + 10); // Harbor child = 0
  mem2.writeUInt16BE(3, zil.table + (7 - 1) * 14 + 10); // Rocky Cove child = Rowboat
  mem2.writeUInt16BE(0, zil.table + (3 - 1) * 14 + 8);
  mem2.writeUInt16BE(7, zil.globals);
  const atCove = inspectZ5Checkpoint(zil.story, zil.checkpointFor(mem2, "Rocky Cove   Score: 0  Moves: 2"));
  assert.ok(atCove);
  assert.equal(atCove.room.status, "verified");
  assert.equal(atCove.room.object_number, 7);
  assert.notEqual(atCove.room.id, atHarbor.room.id);

  const backAtHarbor = inspectZ5Checkpoint(zil.story, zil.checkpointFor(mem1, "Harbor   Score: 0  Moves: 3"));
  assert.equal(backAtHarbor?.room.status, "verified");
  if (backAtHarbor?.room.status === "verified") assert.equal(backAtHarbor.room.id, atHarbor.room.id);

  // 2) Inform 6.33 layout with custom non-alias player in G03 and room in G00:
  const i633 = makeSyntheticV5((story, writeObject, globals) => {
    story.write("6.33", 0x3c, "ascii");
    writeObject(1, { parent: 0, child: 2, name: "Mossy Hall", propAddr: 0x200 });
    writeObject(2, { parent: 1, name: "Wanderer", propAddr: 0x20e });
    story.writeUInt16BE(1, globals); // G00 = Mossy Hall
    story.writeUInt16BE(2, globals + 6); // G03 = Wanderer
  });
  const i633Mem = Buffer.from(i633.story.subarray(0, i633.dynamic));
  const i633Insp = inspectZ5Checkpoint(i633.story, i633.checkpointFor(i633Mem, "Mossy Hall"));
  assert.ok(i633Insp);
  assert.equal(i633Insp.compiler, "inform6");
  assert.equal(i633Insp.room.status, "verified");
  assert.equal(i633Insp.room.object_number, 1);
  assert.equal(i633Insp.room.player_object, 2);
  assert.equal(qualifyGenericRoomInspection(i633Insp, genericIdentity(i633.sha))?.room.status, "unverified");
});

void test("Z5 inspector fails closed without throwing or hanging on malformed and adversarial binaries", () => {
  // 1) Truncated / invalid header
  assert.equal(indexZ5Story(Buffer.alloc(32)), undefined);
  assert.equal(inspectZ5Checkpoint(Buffer.from("not-a-z5"), {}), undefined);

  // 2) Cyclic abbreviation table (abbrev 0 points to Z-word referencing abbrev 0)
  const cyclicAbbrevStory = makeSyntheticV5((story, writeObject, globals) => {
    story.writeUInt16BE(0x200 / 2, 0x40); // slot 0 -> byte addr 0x200
    // Z-string at 0x200: zchars [1, 0, 5] => abbreviation slot 0 + shift
    story.writeUInt16BE(0x8000 | (1 << 10) | (0 << 5) | 5, 0x200);
    writeObject(1, { parent: 0, child: 2, name: "Start", propAddr: 0x204 });
    writeObject(2, { parent: 1, name: "yourself", propAddr: 0x20e });
    story.writeUInt16BE(1, globals);
  });
  const idx = indexZ5Story(cyclicAbbrevStory.story);
  assert.ok(idx);
  // Must terminate immediately at depth 1 (word at 0x200 expands slot 0 whose word ends with space/empty)
  const decoded = decodeZString(cyclicAbbrevStory.story, 0x200, idx, { maxWords: 16, maxChars: 64 });
  assert.equal(typeof decoded, "string");

  // 3) Cyclic parent chain in UMem (obj 1 <-> obj 2) -> must return unverified without hanging
  const cyclicParent = Buffer.from(cyclicAbbrevStory.story.subarray(0, cyclicAbbrevStory.dynamic));
  cyclicParent.writeUInt16BE(2, cyclicAbbrevStory.table + (1 - 1) * 14 + 6); // parent(1) = 2
  cyclicParent.writeUInt16BE(1, cyclicAbbrevStory.table + (2 - 1) * 14 + 6); // parent(2) = 1
  const cyclicRes = inspectZ5Checkpoint(cyclicAbbrevStory.story, cyclicAbbrevStory.checkpointFor(cyclicParent, "Start"));
  assert.ok(cyclicRes);
  assert.equal(cyclicRes.room.status, "unverified");

  // 4) Out-of-range property pointers in UMem + corrupted sibling chain + bad quetzal base64
  const badProps = Buffer.from(cyclicAbbrevStory.story.subarray(0, cyclicAbbrevStory.dynamic));
  badProps.writeUInt16BE(0xfffe, cyclicAbbrevStory.table + (1 - 1) * 14 + 12); // propAddr beyond EOF
  badProps.writeUInt16BE(0xffff, cyclicAbbrevStory.table + (2 - 1) * 14 + 12);
  const badPropRes = inspectZ5Checkpoint(cyclicAbbrevStory.story, cyclicAbbrevStory.checkpointFor(badProps, "Start"));
  assert.ok(badPropRes);
  assert.equal(badPropRes.room.status, "unverified");

  assert.equal(extractQuetzalUmem("!!!not-base64!!!", 512), undefined);
  const badQ = inspectZ5Checkpoint(cyclicAbbrevStory.story, {
    vm: { boundary: { kind: "line" }, payload: { quetzalB64: Buffer.from("FORM\0\0\0\x04XXXX").toString("base64") } },
    rng: { startup: 1, current: 1, vm_seed: 1 },
    observation: { input: null, text: "", status: "Start" },
  });
  assert.ok(badQ);
  assert.equal(badQ.room.status, "unverified");
});

void test("generic remix rejects notes-only overlay presentation edits and preserves checkpoint/dynamic edits safely across native turns", () => {
  const roomId = `native:${"a".repeat(64)}:room:1`;
  const before: GenericRemixState = {
    version: "1.0.0",
    rooms: { [roomId]: { name: "Original Room", updated_at_revision: 1 } },
    checkpoint_presentation: { name: "Ephemeral Hall", description: "Anchored at unverified checkpoint.", updated_at_revision: 2 },
    dynamic_rooms: [],
    entities: [
      { id: "remix:loc-ephemeral", kind: "location", label: "Misty Alcove", description: "Anchored at unverified checkpoint.", anchor_id: "checkpoint", exit_label: "Misty Alcove" },
      { id: "remix:item-carried", kind: "item", label: "Pocket Lantern", location_id: "remix:player" },
    ],
    facts: [
      { id: "fact:lantern", subject_id: "remix:item-carried", field: "clue:glow", value: "Warm amber", visibility: "player" },
    ],
  };

  assert.equal(applyScenePresentation(before, { kind: "presentation.scene", notes: "should be rejected on overlay room" }, "remix:loc-ephemeral", 2), undefined);

  // Missing or changed headlines do not prove a room mismatch; the active edit stays visible with a limitation.
  const afterLook = advanceGenericRemixOnNativePlay(before, undefined, undefined);
  assert.ok(afterLook);
  assert.equal(afterLook.checkpoint_presentation?.name, "Ephemeral Hall");
  assert.equal(afterLook.checkpoint_suspended, undefined);
  assert.equal(genericRemixNativeAdvanceConsistent(before, afterLook), true);
  const repeatedHeadline = { compiler: "inform6" as const, object_count: 10, vocabulary_count: 20,
    room: { status: "unverified" as const, reason: "unknown location", status_headline: "Hall" },
    visible_objects: [], inventory: [] };
  assert.equal(advanceGenericRemixOnNativePlay(before, repeatedHeadline, repeatedHeadline)?.checkpoint_suspended, undefined);
  const changedHeadline = { ...repeatedHeadline, room: { ...repeatedHeadline.room, status_headline: "Another title" } };
  assert.equal(advanceGenericRemixOnNativePlay(before, repeatedHeadline, changedHeadline)?.checkpoint_suspended, undefined);

  // A changed headline on the same object does not prove the checkpoint edit moved; dynamic reuse still preserves room edits.
  const afterMove = advanceGenericRemixOnNativePlay(
    before,
    { compiler: "inform6", object_count: 10, vocabulary_count: 20, room: { status: "verified", id: roomId, object_number: 1, short_name: "Hall", player_object: 2, status_headline: "Hall" }, visible_objects: [], inventory: [] },
    { compiler: "inform6", object_count: 10, vocabulary_count: 20, room: { status: "verified", id: roomId, object_number: 1, short_name: "Hall", player_object: 2, status_headline: "Crypt" }, visible_objects: [], inventory: [] },
  );
  assert.ok(afterMove);
  assert.equal(afterMove.checkpoint_presentation?.name, "Ephemeral Hall");
  assert.equal(afterMove.checkpoint_suspended, undefined);
  assert.deepEqual(afterMove.dynamic_rooms, [1]);
  assert.equal(afterMove.last_verified_room, roomId);
  assert.equal(afterMove.rooms[roomId]?.name, "Original Room");
  assert.deepEqual(afterMove.entities.map((e) => e.id), ["remix:loc-ephemeral", "remix:item-carried"]);
  assert.equal(genericRemixNativeAdvanceConsistent(before, afterMove), true);
  assert.equal(historicalGenericRemixNativeAdvanceConsistent(before, afterMove, "preserve-v2"), true);
  assert.equal(historicalGenericRemixNativeAdvanceConsistent(before, afterMove, "preserve-v1"), false);
  assert.equal(historicalGenericRemixNativeAdvanceConsistent(before, afterMove), false);
  const verifiedBefore = { compiler: "inform6" as const, object_count: 10, vocabulary_count: 20,
    room: { status: "verified" as const, id: roomId, object_number: 1, short_name: "Hall", player_object: 2 },
    visible_objects: [], inventory: [] };
  const verifiedAfter = { ...verifiedBefore, room: { ...verifiedBefore.room, id: `native:${"a".repeat(64)}:room:2`, object_number: 2 } };
  const legacyRooms: GenericRemixState = { version: "1.0.0", dynamic_rooms: [], entities: [], facts: [], rooms: {
    [roomId]: { name: "First old edit", updated_at_revision: 1 },
    [verifiedAfter.room.id]: { name: "Second old edit", updated_at_revision: 2 },
  } };
  assert.equal(resolveCurrentAnchor(legacyRooms, repeatedHeadline, roomId).anchor_id, roomId);
  assert.equal(resolveCurrentAnchor(legacyRooms, repeatedHeadline, roomId).persists_on_revisit, false);
  assert.equal(resolveCurrentAnchor(legacyRooms, repeatedHeadline, `native:${"a".repeat(64)}:room:3`).scope, "checkpoint");
  const provisional = advanceGenericRemixOnNativePlay(legacyRooms, repeatedHeadline, changedHeadline, roomId);
  assert.equal(provisional?.provisional_room, roomId);
  assert.equal(resolveCurrentAnchor(provisional, changedHeadline, verifiedAfter.room.id).anchor_id, roomId);
  assert.equal(historicalGenericRemixNativeAdvanceConsistent(legacyRooms, provisional, "preserve-v2"), true);
  assert.equal(historicalGenericRemixNativeAdvanceConsistent(legacyRooms, provisional, "preserve-v1"), false);
  assert.equal(historicalGenericRemixNativeAdvanceConsistent(legacyRooms,
    { ...provisional, provisional_room: `native:${"a".repeat(64)}:room:3` }, "preserve-v2"), false);
  assert.equal(historicalGenericRemixNativeAdvanceConsistent(provisional,
    { ...provisional, provisional_room: verifiedAfter.room.id }, "preserve-v2"), false);
  const laterVerified = advanceGenericRemixOnNativePlay(provisional, changedHeadline, verifiedAfter);
  assert.equal(resolveCurrentAnchor(laterVerified, verifiedAfter).anchor_id, roomId);
  const confirmedOther = { ...verifiedAfter, room: { ...verifiedAfter.room, id: `native:${"a".repeat(64)}:room:3`, object_number: 3 } };
  const changedVerified = advanceGenericRemixOnNativePlay(laterVerified, verifiedAfter, confirmedOther);
  assert.equal(changedVerified?.provisional_room, undefined);
  assert.equal(resolveCurrentAnchor(changedVerified, confirmedOther).anchor_id, confirmedOther.room.id);
  assert.equal(resolveCurrentAnchor(before, verifiedBefore).scope, "checkpoint");
  const mismatch = advanceGenericRemixOnNativePlay(before, verifiedBefore, verifiedAfter);
  assert.equal(mismatch?.checkpoint_suspended, true);
  assert.equal(mismatch?.checkpoint_presentation?.name, "Ephemeral Hall");

  // Candidate 9f88b02 pruned checkpoint artifacts and newly reused room presentations on native Play.
  const legacy = { ...before, checkpoint_presentation: undefined, dynamic_rooms: [1], rooms: {},
    entities: [before.entities[1]!], facts: before.facts };
  assert.equal(legacyGenericRemixNativeAdvanceConsistent(before, legacy), true);
  assert.equal(genericRemixNativeAdvanceConsistent(before, legacy), false);
  assert.equal(historicalGenericRemixNativeAdvanceConsistent(before, legacy), true);
  assert.equal(historicalGenericRemixNativeAdvanceConsistent(before, legacy, "preserve-v1"), false);
  assert.equal(legacyGenericRemixNativeAdvanceConsistent({ ...before, checkpoint_suspended: true }, legacy), false);
  assert.equal(legacyGenericRemixNativeAdvanceConsistent(before, { ...legacy, facts: [] }), false);
  const checkpointOnly: GenericRemixState = { version: "1.0.0", rooms: {}, dynamic_rooms: [], entities: [], facts: [],
    checkpoint_presentation: { name: "Old checkpoint", updated_at_revision: 1 } };
  assert.equal(legacyGenericRemixNativeAdvanceConsistent(checkpointOnly, undefined), true);
});

void test("generic remix bounds derived exit labels, fences suspended transitions directly, and detects verified mismatch across unverified turns", () => {
  const storySha = "a".repeat(64);
  const room1 = `native:${storySha}:room:1`;
  const room2 = `native:${storySha}:room:2`;
  const baseCheckpoint = {
    story_sha256: storySha,
    revision: 2,
    checkpoint_format: "format:ifvms-generic-v1",
    native_state: { pending_input: { kind: "line" as const }, payload_sha256: "b".repeat(64) },
    clocks: { policy: "native_running" as const },
  };
  const checkpointPlanning = { location_scope: "checkpoint" as const, anchor_id: "checkpoint" as const, persists_on_revisit: false };

  // Issue #1b: default exit_label trims trailing whitespace after 128-char truncation.
  const paddedLongLabel = `${"A".repeat(127)} Hallway`;
  const added = applyGenericRemixTransition(
    { checkpoint: baseCheckpoint },
    { kind: "remix.entity", op: "add", entity_kind: "location", label: paddedLongLabel, description: "A long-named annex." },
    checkpointPlanning,
    "c".repeat(64),
  );
  assert.equal(added.ok, true);
  if (added.ok) {
    const loc = added.value.nextState?.entities[0];
    assert.equal(loc?.kind, "location");
    if (loc?.kind === "location") {
      assert.equal(loc.exit_label, "A".repeat(127));
    }
  }

  // Issue #2: applyGenericRemixTransition directly fences take, drop, and checkpoint-anchored interact when suspended.
  const suspendedState: GenericRemixState = {
    version: "1.0.0",
    rooms: {},
    checkpoint_presentation: { name: "Old Scene", updated_at_revision: 1 },
    checkpoint_suspended: true,
    dynamic_rooms: [],
    entities: [
      { id: "remix:old-item", kind: "item", label: "Old Key", location_id: "checkpoint" },
      { id: "remix:carried-item", kind: "item", label: "Carried Coin", location_id: "remix:player" },
    ],
    facts: [],
  };
  for (const action of [
    { kind: "remix.navigate" as const, transition: "take" as const, target_id: "remix:old-item" },
    { kind: "remix.navigate" as const, transition: "drop" as const, target_id: "remix:carried-item" },
    { kind: "remix.navigate" as const, transition: "interact" as const, target_id: "remix:old-item", text: "Inspect old key." },
  ]) {
    const blocked = applyGenericRemixTransition({ checkpoint: baseCheckpoint, generic_remix: suspendedState },
      action, checkpointPlanning, "d".repeat(64));
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.error.status, "CAPABILITY_MISSING");
  }
  const carriedInteract = applyGenericRemixTransition({ checkpoint: baseCheckpoint, generic_remix: suspendedState },
    { kind: "remix.navigate", transition: "interact", target_id: "remix:carried-item", text: "Flip coin." },
    checkpointPlanning, "e".repeat(64));
  assert.equal(carriedInteract.ok, true);

  // Issue #3: a verified room change across an intervening unverified turn still suspends checkpoint edits and clears provisional_room.
  const unverified = {
    compiler: "inform6" as const, object_count: 10, vocabulary_count: 20,
    room: { status: "unverified" as const, reason: "transient unverified turn" },
    visible_objects: [], inventory: [],
  };
  const verifiedRoom2 = {
    compiler: "inform6" as const, object_count: 10, vocabulary_count: 20,
    room: { status: "verified" as const, id: room2, object_number: 2, short_name: "Garden", player_object: 3 },
    visible_objects: [], inventory: [],
  };
  const priorVerifiedWithCheckpoint: GenericRemixState = {
    version: "1.0.0",
    rooms: { [room1]: { name: "Hall", updated_at_revision: 1 } },
    checkpoint_presentation: { name: "Transient Note", updated_at_revision: 2 },
    last_verified_room: room1,
    provisional_room: room1,
    dynamic_rooms: [],
    entities: [],
    facts: [],
  };
  const afterReturnToVerified = advanceGenericRemixOnNativePlay(priorVerifiedWithCheckpoint, unverified, verifiedRoom2);
  assert.ok(afterReturnToVerified);
  assert.equal(afterReturnToVerified.checkpoint_suspended, true);
  assert.equal(afterReturnToVerified.last_verified_room, room2);
  assert.equal(afterReturnToVerified.provisional_room, undefined);
  assert.equal(genericRemixNativeAdvanceConsistent(priorVerifiedWithCheckpoint, afterReturnToVerified), true);
  assert.equal(resolveCurrentAnchor(afterReturnToVerified, verifiedRoom2).anchor_id, room2);
});
