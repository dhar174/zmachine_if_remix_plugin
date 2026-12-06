import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { Json } from "../src/contracts.ts";
import { capture, checkpointView, fingerprint, nativeIdentity, nativeStory, objects, openStory, priorFixtureAdapter,
  priorWorkerTransportAdapter, restore, send, storyBytes, validateStoryBytes } from "../src/native/checkpoint.ts";
import { inspectFixtureObjects, lookupFixtureCapability } from "../src/native/inspector.ts";

const objectId = (number: number) => `native:${nativeStory}:${number}`;

void test("fixture inspector binds coverage to exact identity and supported input boundaries", () => {
  const identity = nativeIdentity();
  const capability = lookupFixtureCapability(identity, "inspect.visible_objects", "line");
  assert.equal(capability.ok, true);
  if (!capability.ok) return;
  assert.match(capability.value.inspector_build, /^[a-f0-9]{64}$/u);
  assert.deepEqual(capability.value.write_set, []);
  assert.deepEqual(capability.value.dependent_effects, []);
  assert.ok(capability.value.preconditions.includes("exact current head"));
  assert.ok(capability.value.evidence.includes("engine/tests/fixture-mcp.test.ts"));
  assert.equal(lookupFixtureCapability(identity, "inspect.visible_objects", "character").ok, true);
  for (const adapter of [priorFixtureAdapter, priorWorkerTransportAdapter]) {
    const prior = lookupFixtureCapability({ ...identity, adapter_build: adapter }, "inspect.visible_objects", "line");
    assert.ok(prior.ok);
    assert.equal(prior.value.identity.adapter_build, adapter);
  }
  for (const changed of [
    { ...identity, story_sha256: "0".repeat(64) },
    { ...identity, runtime_build: "0".repeat(64) },
    { ...identity, adapter_build: "0".repeat(64) },
    { ...identity, checkpoint_format: "format:other" },
  ]) {
    const rejected = lookupFixtureCapability(changed, "inspect.visible_objects", "line");
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.equal(rejected.error.status, "CAPABILITY_MISSING");
  }
  for (const operation of ["native.teleport", "native.personality", "native.relocate_item"]) {
    const rejected = lookupFixtureCapability(identity, operation, "line");
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.equal(rejected.error.status, "CAPABILITY_MISSING");
  }
  assert.equal(lookupFixtureCapability(identity, "inspect.visible_objects", "halted").ok, false);
});

void test("fixture inspection preserves checkpoint and distinguishes same-name visible objects", () => {
  const bytes = storyBytes();
  const adapter = openStory(bytes);
  adapter.start();
  send(adapter, { kind: "line", text: "seed 42" });
  const chamber = capture(adapter);
  const chamberResult = inspectFixtureObjects(nativeIdentity(), chamber);
  assert.equal(chamberResult.ok, true);
  if (!chamberResult.ok) return;
  assert.equal(chamberResult.value.objects.some(({ id }) => id === objectId(objects.pedestal)), false);
  assert.equal(inspectFixtureObjects(nativeIdentity(), chamber, objectId(objects.pedestal)).ok, false);

  send(adapter, { kind: "line", text: "north" });
  const checkpoint = capture(adapter);
  const beforeFingerprint = fingerprint(adapter);
  const reference = restore(checkpoint, bytes);
  const inspected = inspectFixtureObjects(nativeIdentity(), checkpoint);
  assert.equal(inspected.ok, true);
  if (!inspected.ok) return;
  const tokens = inspected.value.objects.filter(({ name }) => name === "brass token");
  assert.deepEqual(tokens.map(({ id }) => id).sort(), [objectId(objects.red), objectId(objects.blue)].sort());
  assert.deepEqual(tokens.map(({ qualifier }) => qualifier).sort(), ["blue token", "red token"]);
  for (const token of tokens) {
    assert.deepEqual(token.structural_parent, { state: "known", value: objectId(objects.gallery) });
    assert.deepEqual(token.semantic_role, { state: "unknown" });
    assert.deepEqual(token.unmapped_attributes, { state: "unknown" });
    assert.deepEqual(token.unmapped_properties, { state: "unknown" });
  }
  const ambiguous = inspectFixtureObjects(nativeIdentity(), checkpoint, "brass token");
  assert.equal(ambiguous.ok, false);
  if (!ambiguous.ok) assert.equal(ambiguous.error.status, "NEEDS_CLARIFICATION");
  const selected = inspectFixtureObjects(nativeIdentity(), checkpoint, objectId(objects.red));
  assert.equal(selected.ok, true);
  if (selected.ok) assert.deepEqual(selected.value.objects.map(({ id }) => id), [objectId(objects.red)]);
  const legacy = inspectFixtureObjects(nativeIdentity(), checkpoint, `native:object-${objects.blue}`);
  assert.equal(legacy.ok, true);
  if (legacy.ok) assert.deepEqual(legacy.value.objects.map(({ id }) => id), [objectId(objects.blue)]);
  const foreign = inspectFixtureObjects(nativeIdentity(), checkpoint, `native:${"f".repeat(64)}:${objects.red}`);
  assert.equal(foreign.ok, false);

  assert.deepEqual(fingerprint(adapter), beforeFingerprint);
  assert.deepEqual(capture(adapter), checkpoint);
  const next = { kind: "line", text: "look" } as const;
  assert.equal(send(adapter, next).delta, send(reference, next).delta);
  assert.deepEqual({ ...fingerprint(adapter), undoDepth: 0 }, { ...fingerprint(reference), undoDepth: 0 });
  assert.deepEqual(capture(adapter), capture(reference));
});

void test("fixture inspection refuses a different story and a corrupted checkpoint", () => {
  const bytes = storyBytes();
  const sameRelease = Buffer.from(bytes);
  const storyEnd = sameRelease.readUInt16BE(0x1a) * 4;
  sameRelease.writeUInt8(sameRelease.readUInt8(storyEnd - 1) ^ 1, storyEnd - 1);
  const checksum = sameRelease.subarray(64, storyEnd).reduce((sum, byte) => (sum + byte) & 0xffff, 0);
  sameRelease.writeUInt16BE(checksum, 0x1c);
  assert.deepEqual(sameRelease.subarray(2, 4), bytes.subarray(2, 4));
  assert.deepEqual(sameRelease.subarray(0x12, 0x18), bytes.subarray(0x12, 0x18));
  assert.equal(validateStoryBytes(sameRelease), false);
  assert.match(openStory(sameRelease).start().delta, /G1A IO Probe Fixture/u);
  const changedDigest = createHash("sha256").update(sameRelease).digest("hex");
  assert.notEqual(changedDigest, nativeStory);
  const adapter = openStory(bytes);
  adapter.start();
  send(adapter, { kind: "line", text: "seed 42" });
  const checkpoint = capture(adapter);
  const identity = nativeIdentity();
  const otherStory = inspectFixtureObjects({ ...identity, story_sha256: changedDigest }, checkpoint);
  assert.equal(otherStory.ok, false);
  if (!otherStory.ok) assert.equal(otherStory.error.status, "CAPABILITY_MISSING");
  const corrupted = structuredClone(checkpoint) as Record<string, unknown>;
  corrupted.identity = { ...corrupted.identity as Record<string, unknown>, storySha256: "2".repeat(64) };
  const invalid = inspectFixtureObjects(identity, corrupted as unknown as Json);
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.equal(invalid.error.status, "VALIDATION_FAILED");
});

void test("fixture inspection accepts an actual character prompt without advancing it", () => {
  const adapter = openStory(storyBytes());
  adapter.start();
  send(adapter, { kind: "line", text: "seed 42" });
  send(adapter, { kind: "line", text: "menu" });
  const checkpoint = capture(adapter);
  assert.equal(checkpointView(checkpoint).pending.kind, "character");
  const before = fingerprint(adapter);
  assert.equal(inspectFixtureObjects(nativeIdentity(), checkpoint).ok, true);
  assert.deepEqual(fingerprint(adapter), before);
  assert.deepEqual(capture(adapter), checkpoint);
});

void test("fixture inspection reads the vault door state after native actions", () => {
  const adapter = openStory(storyBytes());
  adapter.start();
  for (const text of ["seed 42", "take brass key", "north"]) send(adapter, { kind: "line", text });
  const inspectDoor = () => {
    const result = inspectFixtureObjects(nativeIdentity(), capture(adapter), objectId(objects.door), true);
    assert.equal(result.ok, true);
    if (!result.ok) throw new Error("Door inspection failed");
    return result.value.objects[0]?.mapped_attributes;
  };
  assert.deepEqual(inspectDoor(), { locked: true, open: false });
  for (const text of ["unlock vault door with brass key", "open vault door"]) send(adapter, { kind: "line", text });
  assert.deepEqual(inspectDoor(), { locked: false, open: true });
});
