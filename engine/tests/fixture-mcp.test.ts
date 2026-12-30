import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createRequire } from "node:module";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { test } from "node:test";
import { z } from "zod";
import { Authority } from "../src/auth/authority.ts";
import { OwnerId, RequestIdentity, canonicalDigest, canonicalJson } from "../src/contracts.ts";
import { decodePortable, encodePortable, importedSession, portableBytes } from "../src/fixture/portable-session.ts";
import { compilerView, fixtureContext, receiptView } from "../src/fixture/session-contracts.ts";
import { publicReference, redactPlayerWarnings } from "../src/fixture/context.ts";
import { checkNarration, groundedReceipt } from "../src/fixture/narration.ts";
import { ContextMemory, FactSelection, NarrationCheck, NativeTranscript, ReadExplanation, maxTranscriptBytes } from "../src/fixture/read-contracts.ts";
import { restoreIntent, restoreResult } from "../src/fixture/recovery-contracts.ts";
import { createFixtureExecutor, fixtureImage } from "../src/fixture/synthetic-world.ts";
import { fixtureServer } from "../src/mcp/server.ts";
import { createDemoTrace } from "../src/mcp/demo-trace.ts";
import { chunkBytes, inlineZ5Upload, pickerResourceUri, uploadComplete, uploadProgress } from "../src/mcp/inline-z5-upload.ts";
import { scopes } from "../src/mcp/tools.ts";
import { capture, checkpointView, fingerprint, heidiStory, matchesCurrentNativeAdapter, nativeIdentity, nativePayload, nativeStory, openStory, priorGlkAdapter, priorOverlapAdapter, priorFixtureAdapter,
  priorInspectionAdapter, priorRelocationAdapter, priorWorkerTransportAdapter, restore, send, storyBytes, storyUploadBytes } from "../src/native/checkpoint.ts";
import { genericView, runGeneric } from "../src/native/generic.ts";
import { lookupFixtureCapability } from "../src/native/inspector.ts";
import { createNativeFixtureExecutor, openNativeFixture } from "../src/native/executor.ts";
import { previewPolicy } from "../src/policy/policy-resolver.ts";
import { DurableReceipt, TurnImage, failure } from "../src/turn/contracts.ts";
import type { Access, FaultPoint, TurnExecutor } from "../src/turn/contracts.ts";
import { TurnService } from "../src/turn/service.ts";
import { defaultNativeInspectionProvider, Z5StoryIndexCache, type NativeInspectionProvider } from "../src/turn/z5-inspector.ts";
import { SQLiteTurns, activeLineageBackfillBatch, branchKey, buildTranscriptPage } from "../src/turn/sqlite-turns.ts";
import { atPedestal, bridgeContext } from "../src/turn/extension-bridge.ts";
import { persistedTransitionValid } from "../src/world/history.ts";
import { remixStateRef } from "../src/world/model.ts";
import { edit, endpoint, makeFixture, play, take } from "./turn-fixture.ts";

import { mountPicker } from "./z5-picker-card.ts";

const origin = "https://fixture.test";
const version = "1.0.0";
const pickerHtml = "<!doctype html><title>Test picker</title>";
const owner = OwnerId.parse("owner:fixture");
const other = OwnerId.parse("owner:other");
const outcome = z.object({ status: z.string() });
const context = z.object({ context: fixtureContext });
const prepared = z.object({ candidate_id: z.string(), diff_digest: z.string() });
const receipt = z.object({ receipt: receiptView });
const inspection = z.object({ receipts: z.array(receiptView), context: fixtureContext });
type Context = z.infer<typeof fixtureContext>;

function clause(text: string, source_id: string, id: string, quote: string, entries: unknown[]) {
  const index = text.indexOf(quote);
  assert.ok(index >= 0);
  const start = [...text.slice(0, index)].length;
  return { id, quote, source: { source_id, start, end: start + [...quote].length }, entries };
}
const assignment = (field: string, value: string) => ({ kind: "assignment", entity_id: "remix:room", field, value });
const protection = (id: string, field: string) => ({
  kind: "invariant", id, protected: true,
  scope: { origins: ["remix"], domains: ["presentation"], entity_ids: ["remix:room"], region_ids: [] },
  guard: { id: "field.unchanged", enforcement: "structural", parameters: { field } },
});

async function harness(directory: string, browserEnabled = true, fault?: (point: FaultPoint) => void,
  profile: "synthetic" | "synthetic-rules" | "native-z5" = "synthetic", clock = Date.now, transfers = false,
  heidiTrial = true, trace?: ReturnType<typeof createDemoTrace>, privateZ5Beta = false, inline = false,
  inspector?: NativeInspectionProvider) {
  const executor = profile === "native-z5" ? createNativeFixtureExecutor() : createFixtureExecutor();
  const service = new TurnService(join(directory, "fixture.sqlite"), executor, clock, fault, profile,
    transfers ? { key: Buffer.alloc(32, 42), heidiTrial, privateZ5Beta } : undefined, undefined, inspector);
  const auth = {
    authenticate: (req: IncomingMessage) => {
      const token = req.headers.authorization;
      return Promise.resolve(token ? { owner: token === "Bearer other" ? other : owner,
        scopes: new Set(token === "Bearer reader" ? [scopes.read] :
          token === "Bearer commit-only" ? [scopes.commit] : Object.values(scopes)) } : undefined);
    },
    browser: (req: IncomingMessage) => req.headers.cookie === "fixture=owner" ? { owner, csrf: "csrf-owner" } :
      req.headers.cookie === "fixture=other" ? { owner: other, csrf: "csrf-other" } : undefined,
    login: () => {},
    callback: () => Promise.resolve(),
    metadata: { resource: "https://fixture.test/resource", authorization_servers: ["https://idp.test/"], scopes_supported: Object.values(scopes) },
  };
  const server = fixtureServer(service, origin, auth, { browserEnabled, ...(trace ? { trace } : {}),
    ...(inline ? { inlinePicker: { html: pickerHtml, clock } } : {}) });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;
  let id = 0;
  let closed = false;
  async function rpc(method: string, params: unknown, token = "owner") {
    const response = await fetch(base + "/mcp", { method: "POST",
      headers: { authorization: "Bearer " + token, accept: "application/json, text/event-stream", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
    const body = await response.text();
    assert.equal(response.status, 200, body);
    const payload = response.headers.get("content-type")?.includes("text/event-stream")
      ? body.split("\n").find((line) => line.startsWith("data:"))?.slice(5) : body;
    assert.ok(payload, body);
    return z.object({ result: z.unknown() }).parse(JSON.parse(payload)).result;
  }
  async function call(name: string, args: unknown, token?: string) {
    const raw = await rpc("tools/call", { name, arguments: args }, token);
    return z.object({ structuredContent: z.object({ version: z.literal(version), result: z.unknown() }) }).parse(raw).structuredContent.result;
  }
  function browserRequest(path: string, method: string, browser: string, requestOrigin: string, body?: string | Buffer | Buffer[],
    extra: Record<string, string> = {}) {
    return new Promise<Response>((resolve, reject) => {
      const call = request(base + path, { method,
        headers: { host: "fixture.test", origin: requestOrigin, cookie: "fixture=" + browser,
          ...(body ? { "content-type": "application/json" } : {}), ...extra },
      }, (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
        incoming.on("error", reject);
        incoming.on("end", () => {
          const headers = new Headers();
          for (const [key, value] of Object.entries(incoming.headers)) {
            if (typeof value === "string") headers.set(key, value);
          }
          resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode ?? 500, headers }));
        });
      });
      call.on("error", reject);
      if (extra.expect === "100-continue") call.flushHeaders();
      else if (Array.isArray(body)) {
        assert.equal(call.hasHeader("content-length"), false);
        call.setTimeout(5_000, () => call.destroy(new Error("Streamed upload timed out.")));
        Readable.from(body).pipe(call);
      } else call.end(body);
    });
  }
  function post(path: string, payload: Record<string, unknown>, browser = "owner", requestOrigin = origin) {
    return browserRequest(path, "POST", browser, requestOrigin, JSON.stringify({ csrf: "csrf-" + browser, ...payload }));
  }
  function get(path: string, browser = "owner") {
    return browserRequest(path, "GET", browser, origin);
  }
  async function reference(path: string, payload: Record<string, unknown>, pattern: RegExp) {
    const response = await post(path, payload);
    const html = await response.text();
    assert.equal(response.status, 200, html);
    const ref = pattern.exec(html)?.[0];
    assert.ok(ref, html);
    return ref;
  }
  async function open(launch_handle: string) {
    return context.parse(await call("open_story_session", { version, launch_handle })).context;
  }
  async function record(head: Context["head"], request_id: string, purpose: string, text: string) {
    const source_ref = await reference("/fixture-source", { ...head, request_id, purpose, text }, /source:[0-9a-f-]{36}/u);
    const compiler = z.object({ compiler: compilerView }).parse(await call("get_turn_context", {
      version, session_id: head.session_id, branch_id: head.branch_id, request_id, source_ref })).compiler;
    assert.equal(compiler.text, text);
    return { target: { ...head, request_id }, compiler, action: { kind: "directive", source_ref } };
  }
  return { base, rpc, call, post, get, open, record, service,
    upload(path: string, bytes: Buffer, browser = "owner", headers: Record<string, string> = {}) {
      return browserRequest(path, "POST", browser, origin, bytes, { "content-type": "application/octet-stream",
        "x-csrf-token": "csrf-" + browser, "x-upload-consent": "yes", "content-length": String(bytes.length), ...headers });
    },
    streamUpload(path: string, chunks: Buffer[], headers: Record<string, string>) {
      return browserRequest(path, "POST", "owner", origin, chunks, { "content-type": "application/octet-stream",
        "x-csrf-token": "csrf-owner", "x-upload-consent": "yes", "transfer-encoding": "chunked", ...headers });
    },
    launch: () => reference("/fixture-launch", {}, /launch:[0-9a-f-]{36}/u),
    async approve({ candidate_id, diff_digest }: z.infer<typeof prepared>) {
      const response = await post("/approve", { candidate: candidate_id, digest: diff_digest });
      assert.equal(response.status, 200, await response.text());
    },
    async close() {
      if (closed) return;
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      service.close();
      closed = true;
    },
  };
}

async function initialDraft(fixture: Awaited<ReturnType<typeof harness>>, draft: Context) {
  const first = "Set the room label to Lantern Room.";
  const second = "Protect the inscription.";
  const unresolved = "Make the room remember my childhood.";
  const stored = await fixture.record(draft.head, "request:initial", "initial", [first, second, unresolved].join(" "));
  const { text, source_id, context_digest } = stored.compiler;
  const interpretation = { version, context_digest, clauses: [
    clause(text, source_id, "label", first, [assignment("presentation:label", "Lantern Room")]),
    clause(text, source_id, "protect", second, [protection("rule:inscription", "presentation:inscription")]),
    clause(text, source_id, "memory", unresolved, [{ kind: "unresolved", reason: "No memory capability." }]),
  ] };
  const prepare = { version, target: stored.target, action: { ...stored.action, interpretation } };
  const inactive = z.object({ status: z.literal("INACTIVE"), proposal_digest: z.string(), subset_url: z.url() })
    .parse(await fixture.call("prepare_turn", prepare));
  return { ...stored, prepare, inactive };
}

async function saveCombined(fixture: Awaited<ReturnType<typeof harness>>, head: Context["head"], request_id: string) {
  const args = { version, target: { ...head, request_id } };
  const raw = await fixture.call("save_session", args);
  assert.equal(outcome.parse(raw).status, "SAVED", JSON.stringify(raw));
  const { save_id } = z.object({ save_id: z.string() }).parse(raw);
  assert.deepEqual(await fixture.call("save_session", args), raw);
  return save_id;
}

async function reviewRestore(fixture: Awaited<ReturnType<typeof harness>>, args: unknown, confirm = true) {
  const requested = z.object({ status: z.literal("NEEDS_BROWSER_CONTROL"), control_url: z.url() }).parse(
    await fixture.call("restore_session", args));
  const path = new URL(requested.control_url);
  const id = path.searchParams.get("id");
  assert.ok(id);
  const wrongOwner = await fixture.get(path.pathname + path.search, "other");
  assert.equal(wrongOwner.status, 404);
  const page = await fixture.get(path.pathname + path.search);
  assert.equal(page.status, 200);
  const digest = /name="digest" value="([0-9a-f]{64})"/u.exec(await page.text())?.[1];
  assert.ok(digest);
  assert.equal((await fixture.post("/fixture-restore", { id, digest, csrf: "bad" })).status, 403);
  assert.equal((await fixture.post("/fixture-restore", { id, digest }, "other")).status, 404);
  if (confirm) assert.equal((await fixture.post("/fixture-restore", { id, digest })).status, 200);
  return { id, digest };
}

async function activateFixture(fixture: Awaited<ReturnType<typeof harness>>, existingDraft?: Context) {
  const draft = existingDraft ?? await fixture.open(await fixture.launch());
  const initial = await initialDraft(fixture, draft);
  assert.equal((await fixture.post("/fixture-subset", { source_ref: initial.action.source_ref,
    proposal_digest: initial.inactive.proposal_digest, clause_ids: ["label", "protect"] })).status, 303);
  const stage = prepared.parse(await fixture.call("prepare_turn", initial.prepare));
  await fixture.approve(stage);
  const published = await fixture.call("commit_turn", { version, target: initial.target, action: initial.action, ...stage });
  assert.equal(outcome.parse(published).status, "COMMITTED");
  const { session_id, branch_id } = draft.head;
  return { version, session_id, branch_id };
}

void test("authenticated native object inspection is scoped, revision-bound and nonmutating", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-native-inspector-"));
  const path = join(directory, "fixture.sqlite");
  let fixture = await harness(directory, true, undefined, "native-z5");
  const query = { kind: "native_objects" };
  const response = z.object({
    status: z.literal("INSPECTION"),
    native_inspection: z.object({
      capability: z.object({ id: z.literal("capability:fixture-visible-object-inspection"),
        identity: z.object({ story_sha256: z.string(), runtime_build: z.string(), adapter_build: z.string() }),
        inspector_build: z.string(), write_set: z.array(z.string()) }),
      objects: z.array(z.object({ id: z.string(), name: z.string(), synonyms: z.array(z.string()).optional(), structural_parent: z.unknown(),
        mapped_attributes: z.record(z.string(), z.boolean()), semantic_role: z.unknown(),
        unmapped_attributes: z.unknown(), unmapped_properties: z.unknown() })),
    }),
  });
  try {
    const draft = await fixture.open(await fixture.launch());
    const ref = { version, session_id: draft.head.session_id, branch_id: draft.head.branch_id };
    const args = (head: Context["head"], extra: object = {}) => ({ ...ref, expected_head: head, query: { ...query, ...extra } });
    assert.ok(!draft.operations.includes("native.inspect"));
    assert.ok(!draft.retrieval?.capability_ids.includes("capability:fixture-visible-object-inspection"));
    assert.equal(outcome.parse(await fixture.call("inspect_session", args(draft.head))).status, "CAPABILITY_MISSING");
    await activateFixture(fixture, draft);
    const read = async () => context.parse(await fixture.call("get_turn_context", ref)).context;
    const chamber = await read();
    assert.ok(chamber.operations.includes("native.inspect"));
    assert.ok(chamber.retrieval?.capability_ids.includes("capability:fixture-visible-object-inspection"));
    assert.equal(outcome.parse(await fixture.call("inspect_session", { ...ref, query })).status, "VALIDATION_FAILED");
    assert.equal(outcome.parse(await fixture.call("inspect_session", args(chamber.head), "other")).status, "VALIDATION_FAILED");
    const before = publishedImage(path);
    const rowsBefore = fixtureRows(path);
    const first = response.parse(await fixture.call("inspect_session", args(chamber.head), "reader")).native_inspection;
    assert.equal(first.capability.identity.story_sha256, nativeStory);
    assert.deepEqual(first.capability.write_set, []);
    assert.deepEqual(first.objects.find(({ id }) => id === `native:${nativeStory}:30`)?.synonyms, ["brass", "key"]);
    assert.deepEqual(first.objects.find(({ id }) => id === `native:${nativeStory}:31`)?.synonyms, ["stone", "panel"]);
    assert.ok(!first.objects.some(({ synonyms }) => synonyms?.includes("red") || synonyms?.includes("anchor")));
    assert.ok(!JSON.stringify(first).includes("basalt pedestal"));
    assert.ok(!JSON.stringify(first).includes("vault door"));
    assert.equal(outcome.parse(await fixture.call("inspect_session",
      args(chamber.head, { object_id: `native:${nativeStory}:35` }))).status, "VALIDATION_FAILED");
    assert.deepEqual(publishedImage(path), before);
    assert.deepEqual(fixtureRows(path), rowsBefore);

    const take = await commitFixtureInput(fixture, chamber.head, "request:inspector-take", { kind: "line", text: "take brass key" });
    assert.equal(outcome.parse(take.result).status, "COMMITTED");
    const move = await commitFixtureInput(fixture, (await read()).head, "request:inspector-north", { kind: "line", text: "north" });
    assert.equal(outcome.parse(move.result).status, "COMMITTED");
    assert.equal(outcome.parse(await fixture.call("inspect_session", args(chamber.head))).status, "STALE_REVISION");
    const gallery = await read();
    const galleryImage = publishedImage(path);
    const objects = response.parse(await fixture.call("inspect_session", args(gallery.head))).native_inspection.objects;
    const carried = objects.find(({ id }) => id === `native:${nativeStory}:30`);
    assert.deepEqual(carried?.synonyms, ["brass", "key"]);
    assert.deepEqual(carried?.structural_parent, { state: "known", value: `native:${nativeStory}:21` });
    assert.ok(!objects.some(({ synonyms }) => synonyms?.includes("panel")));
    assert.ok(!objects.some(({ id, synonyms }) => id === `native:${nativeStory}:35` || synonyms?.includes("anchor")));
    assert.deepEqual(objects.find(({ id }) => id === `native:${nativeStory}:34`)?.mapped_attributes, {});
    const tokens = objects.filter(({ name }) => name === "brass token");
    assert.deepEqual(tokens.map(({ id }) => id).sort(), [`native:${nativeStory}:32`, `native:${nativeStory}:33`].sort());
    for (const token of tokens) {
      assert.deepEqual(token.synonyms, ["brass", "token", token.id.endsWith(":32") ? "red" : "blue"]);
      assert.deepEqual(token.structural_parent, { state: "known", value: `native:${nativeStory}:28` });
      assert.deepEqual(token.semantic_role, { state: "unknown" });
    }
    assert.equal(outcome.parse(await fixture.call("inspect_session",
      args(gallery.head, { object_id: "brass token" }))).status, "NEEDS_CLARIFICATION");
    assert.equal(outcome.parse(await fixture.call("inspect_session",
      args(gallery.head, { object_id: `native:${"f".repeat(64)}:32` }))).status, "VALIDATION_FAILED");
    assert.deepEqual(publishedImage(path), galleryImage);

    const editor = await fixture.post("/fixture-mode", { ...gallery.head, request_id: "request:inspector-edit", command: "/edit" });
    assert.equal(editor.status, 200, await editor.text());
    const editorView = response.parse(await fixture.call("inspect_session", args(gallery.head))).native_inspection;
    assert.deepEqual(editorView.objects.find(({ id }) => id === `native:${nativeStory}:34`)?.mapped_attributes,
      { locked: true, open: false });
    assert.deepEqual(editorView.objects.map(({ id }) => id), objects.map(({ id }) => id));
    assert.deepEqual(publishedImage(path), galleryImage);

    const db = new DatabaseSync(path);
    try {
      const native = nativePayload.parse(galleryImage.native);
      const tampered = TurnImage.parse({ ...galleryImage, native: { ...native, opening: {
        ...native.opening, output: ["tampered", native.opening.output[1] ?? ""],
      } } });
      const badRuntime = TurnImage.parse({ ...galleryImage, checkpoint: { ...galleryImage.checkpoint, runtime_build: "f".repeat(64) } });
      const badAdapter = TurnImage.parse({ ...galleryImage, checkpoint: { ...galleryImage.checkpoint, adapter_build: "f".repeat(64) } });
      const badStory = TurnImage.parse({ ...galleryImage, checkpoint: { ...galleryImage.checkpoint, story_sha256: heidiStory } });
      for (const [changed, status] of [[tampered, "VALIDATION_FAILED"], [badRuntime, "CAPABILITY_MISSING"],
        [badAdapter, "CAPABILITY_MISSING"], [badStory, "CAPABILITY_MISSING"]] as const) {
        assert.equal(db.prepare("UPDATE checkpoints SET body=?,digest=? WHERE id=?")
          .run(canonicalJson(changed), canonicalDigest(changed), galleryImage.checkpoint.checkpoint_id).changes, 1);
        assert.equal(outcome.parse(await fixture.call("inspect_session", args(gallery.head))).status, status);
        if (changed === badRuntime || changed === badAdapter) {
          const withheld = await read();
          assert.ok(!withheld.operations.includes("native.inspect"));
          assert.ok(!withheld.retrieval?.capability_ids.includes("capability:fixture-visible-object-inspection"));
        }
      }
      assert.equal(db.prepare("UPDATE checkpoints SET body=?,digest=? WHERE id=?")
        .run(canonicalJson(galleryImage), canonicalDigest(galleryImage), galleryImage.checkpoint.checkpoint_id).changes, 1);
    } finally { db.close(); }

    const play = await fixture.post("/fixture-mode", { ...gallery.head, request_id: "request:inspector-play", command: "/play" });
    assert.equal(play.status, 200, await play.text());
    const save_id = await saveCombined(fixture, gallery.head, "request:inspector-save");
    const advanced = await commitFixtureInput(fixture, gallery.head, "request:inspector-advance", { kind: "line", text: "look" });
    assert.equal(outcome.parse(advanced.result).status, "COMMITTED");
    const restoreArgs = { version, target: { ...(await read()).head, request_id: "request:inspector-restore" }, save_id };
    await reviewRestore(fixture, restoreArgs);
    assert.equal(outcome.parse(await fixture.call("restore_session", restoreArgs)).status, "RESTORED");
    const restored = await read();
    assert.equal(outcome.parse(await fixture.call("inspect_session", args(gallery.head))).status, "STALE_REVISION");
    assert.deepEqual(response.parse(await fixture.call("inspect_session", args(restored.head))).native_inspection.objects, objects);
    const legacy = publishedImage(path);
    legacy.checkpoint.adapter_build = priorFixtureAdapter;
    await fixture.close();
    const legacyDb = new DatabaseSync(path);
    try {
      assert.equal(legacyDb.prepare("UPDATE checkpoints SET body=?,digest=? WHERE id=?")
        .run(canonicalJson(legacy), canonicalDigest(legacy), legacy.checkpoint.checkpoint_id).changes, 1);
    } finally { legacyDb.close(); }
    fixture = await harness(directory, true, undefined, "native-z5");
    const legacyView = response.parse(await fixture.call("inspect_session", args(restored.head))).native_inspection;
    assert.equal(legacyView.capability.identity.adapter_build, priorFixtureAdapter);
    assert.deepEqual(legacyView.objects, objects);
    assert.deepEqual(publishedImage(path), legacy);

    const second = await fixture.open(await fixture.launch());
    assert.notEqual(second.head.session_id, restored.head.session_id);
    const foreignHead = await fixture.call("inspect_session", { ...args(restored.head),
      session_id: second.head.session_id, branch_id: second.head.branch_id });
    assert.equal(outcome.parse(foreignHead).status, "STALE_REVISION");
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("#29 approved native brass-key relocation changes the original parser and restores exactly", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-native-relocation-"));
  let fault: FaultPoint | undefined;
  const reached: FaultPoint[] = [];
  const fixture = await harness(directory, true, (point) => {
    if (fault === point) {
      reached.push(point);
      throw new Error("Interrupt the relocation at " + point);
    }
  }, "native-z5", Date.now, true);
  const path = join(directory, "fixture.sqlite");
  try {
    const seed = await fixture.upload("/private-story", storyBytes(), "owner", { "x-upload-purpose": "open" });
    assert.equal(seed.status, 200, await seed.clone().text());
    const { value: launch } = z.object({ ok: z.literal(true), value: z.string() }).parse(await seed.json());
    const ref = await activateFixture(fixture, await fixture.open(launch));
    const read = async () => context.parse(await fixture.call("get_turn_context", ref)).context;
    const play = async (request: string, text: string) => receipt.parse((await commitFixtureInput(
      fixture, (await read()).head, "request:relocation-" + request, { kind: "line", text },
    )).result).receipt;
    const initial = await read();
    assert.ok(!initial.operations.includes("native.relocate"));
    assert.equal((await play("take", "take brass key")).in_fiction_result, "success");
    const holding = await read();
    const save_id = await saveCombined(fixture, holding.head, "request:relocation-save");
    const before = publishedImage(path);
    const action = { kind: "native.relocate", item_id: `native:${nativeStory}:30`, destination_id: `native:${nativeStory}:27` };
    const request = { version, target: { ...holding.head, request_id: "request:relocation-edit" }, action };
    assert.equal(outcome.parse(await fixture.call("prepare_turn", request)).status, "NEEDS_APPROVAL");
    const mode = await fixture.post("/fixture-mode", { ...request.target, command: "/edit" });
    assert.equal(mode.status, 200, await mode.text());
    assert.ok((await read()).operations.includes("native.relocate"));
    const invalidActions = [
      { ...action, destination_id: action.item_id },
      { ...action, destination_id: `native:${nativeStory}:21` },
      { ...action, destination_id: `native:${nativeStory}:29` },
      { ...action, item_id: `native:${nativeStory}:31` },
      { ...action, item_id: `native:${"f".repeat(64)}:30` },
    ];
    for (const [index, rejection] of invalidActions.entries()) {
      const target = { ...holding.head, request_id: "request:relocation-bad-" + index };
      assert.equal(outcome.parse(await fixture.call("prepare_turn", { version, target, action: rejection })).status, "CAPABILITY_MISSING");
      assert.deepEqual(publishedImage(path), before);
    }
    assert.equal(outcome.parse(await fixture.call("prepare_turn", request, "other")).status, "VALIDATION_FAILED");
    const pending = { ...request, target: { ...holding.head, request_id: "request:relocation-pending" } };
    const pendingPreview = prepared.parse(await fixture.call("prepare_turn", pending));
    await fixture.approve(pendingPreview);
    const response = await fixture.call("prepare_turn", request);
    assert.equal(outcome.parse(response).status, "PREPARED", JSON.stringify(response));
    const staged = prepared.parse(response);
    const commit = { ...request, ...staged };
    assert.equal(outcome.parse(await fixture.call("commit_turn", commit)).status, "NEEDS_APPROVAL");
    assert.deepEqual(publishedImage(path), before);
    await fixture.approve(staged);
    const changed = await fixture.call("commit_turn", { ...commit, action: { ...action, destination_id: action.item_id } });
    assert.equal(outcome.parse(changed).status, "VALIDATION_FAILED");
    for (const point of ["after_checkpoint", "before_commit"] as const) {
      fault = point;
      assert.equal(outcome.parse(await fixture.call("commit_turn", commit)).status, "ABORTED");
      assert.deepEqual(publishedImage(path), before);
    }
    fault = "after_commit";
    assert.equal(outcome.parse(await fixture.call("commit_turn", commit)).status, "ABORTED");
    assert.deepEqual(reached, ["after_checkpoint", "before_commit", "after_commit"]);
    fault = undefined;
    const [result, duplicate] = await Promise.all([fixture.call("commit_turn", commit), fixture.call("commit_turn", commit)]);
    assert.deepEqual(result, duplicate);
    const published = receipt.parse(result).receipt;
    assert.equal(published.in_fiction_result, "success", JSON.stringify(result));
    assert.equal(published.time_cost, 0);
    assert.deepEqual(published.native_output, []);
    assert.equal(published.native_relocation?.item_id, action.item_id);
    assert.equal(published.native_relocation?.to_id, action.destination_id);
    const after = publishedImage(path);
    assert.equal(after.checkpoint.revision, before.checkpoint.revision + 1);
    assert.equal(published.native_relocation?.from_id, `native:${nativeStory}:21`);
    assert.equal(published.native_relocation?.pre_checkpoint, before.checkpoint.checkpoint_id);
    assert.equal(published.native_relocation?.post_checkpoint, after.checkpoint.checkpoint_id);
    assert.deepEqual(after.checkpoint.clocks, before.checkpoint.clocks);
    assert.deepEqual(after.snapshot.policy, before.snapshot.policy);
    assert.deepEqual(after.snapshot.world, before.snapshot.world);
    assert.equal((await read()).native?.projection?.inventory.some(({ name }) => name === "brass key"), false);
    assert.deepEqual(await fixture.call("commit_turn", commit), result);
    assert.deepEqual(publishedImage(path), after);
    const afterSave = await saveCombined(fixture, (await read()).head, "request:relocation-post-save");
    const access = { owner_id: owner, session_id: holding.head.session_id, branch_id: holding.head.branch_id };
    const grant = take(fixture.service.authorizePrivateDownload(access, afterSave));
    const bytes = take(fixture.service.exportPrivateSession(access, afterSave, grant));
    const transferKey = Buffer.alloc(32, 42);
    const archive = decodePortable(bytes, owner, transferKey);
    assert.ok(archive);
    const [initialEntry, firstTurn] = archive;
    assert.ok(initialEntry && firstTurn?.receipt);
    assert.ok(persistedTransitionValid(initialEntry.image, firstTurn.image, firstTurn.events, firstTurn.receipt));
    const differentAdapter = structuredClone(firstTurn.image);
    differentAdapter.checkpoint.adapter_build = priorWorkerTransportAdapter;
    assert.equal(persistedTransitionValid(initialEntry.image, differentAdapter, firstTurn.events, firstTurn.receipt), false);
    const receiptless = structuredClone(initialEntry.image);
    assert.ok(persistedTransitionValid(initialEntry.image, receiptless, [], null));
    receiptless.checkpoint.adapter_build = priorWorkerTransportAdapter;
    assert.equal(persistedTransitionValid(initialEntry.image, receiptless, [], null), false);
    const edited = archive.at(-1);
    assert.ok(edited?.receipt);
    const untouchedArchive = structuredClone(archive);
    edited.events = [{ kind: "native_relocation", item_id: action.item_id, from_id: action.destination_id, to_id: action.destination_id }];
    const forged = encodePortable(archive, transferKey);
    assert.ok(forged);
    assert.equal(decodePortable(forged, owner, transferKey), undefined);
    assert.deepEqual(decodePortable(bytes, owner, transferKey), untouchedArchive);
    const legacyArchive = structuredClone(untouchedArchive);
    for (const entry of legacyArchive) entry.image.checkpoint.adapter_build = priorInspectionAdapter;
    const mislabeled = encodePortable(legacyArchive, transferKey);
    assert.ok(mislabeled);
    assert.equal(decodePortable(mislabeled, owner, transferKey), undefined);
    const destinationDir = mkdtempSync(join(tmpdir(), "zirp-relocation-import-"));
    const destination = await harness(destinationDir, true, undefined, "native-z5", Date.now, true);
    try {
      const upload = await destination.upload("/private-story", storyBytes(), "owner", { "x-upload-purpose": "combined" });
      assert.equal(upload.status, 200, await upload.clone().text());
      const { value: handle } = z.object({ ok: z.literal(true), value: z.string() }).parse(await upload.json());
      const imported = await destination.upload("/private-import", bytes, "owner", {
        "x-story-handle": handle, "x-import-request": randomUUID(),
      });
      assert.equal(imported.status, 200, await imported.clone().text());
      const { value } = z.object({ ok: z.literal(true), value: importedSession }).parse(await imported.json());
      const importedRef = { version, session_id: value.head.session_id, branch_id: value.head.branch_id };
      const importedContext = context.parse(await destination.call("get_turn_context", importedRef)).context;
      assert.equal(importedContext.native?.projection?.inventory.some(({ name }) => name === "brass key"), false);
      assert.deepEqual(importedContext.clocks, holding.clocks);
      assert.deepEqual(publishedImage(join(destinationDir, "fixture.sqlite")).native, after.native);
      for (const adapter of [priorRelocationAdapter, priorWorkerTransportAdapter]) {
        const priorRelocation = structuredClone(untouchedArchive);
        for (const entry of priorRelocation) entry.image.checkpoint.adapter_build = adapter;
        const priorPackage = encodePortable(priorRelocation, transferKey);
        assert.ok(priorPackage);
        const decodedPrior = decodePortable(priorPackage, owner, transferKey);
        assert.ok(decodedPrior, "The earlier adapter can retain its signed relocation history.");
        assert.equal(canonicalDigest(decodedPrior), canonicalDigest(priorRelocation));
        const priorUpload = take(destination.service.uploadPrivateStory(owner, "combined", storyBytes()));
        const importedPrior = take(await destination.service.importPrivateSession(owner, priorUpload, randomUUID(), priorPackage));
        const priorContext = context.parse(await destination.call("get_turn_context", { version,
          session_id: importedPrior.head.session_id, branch_id: importedPrior.head.branch_id })).context;
        assert.equal(priorContext.native?.projection?.inventory.length, 0);
        assert.deepEqual(priorContext.clocks, holding.clocks);
      }
    } finally {
      await destination.close();
      rmSync(destinationDir, { recursive: true, force: true });
    }
    assert.equal((await fixture.post("/fixture-mode", { ...(await read()).head,
      request_id: "request:relocation-play", command: "/play" })).status, 200);
    assert.doesNotMatch((await play("inventory", "inventory")).native_output.join(""), /brass key/iu);
    assert.equal((await play("retake", "take brass key")).in_fiction_result, "success");
    const restoreArgs = { version, target: { ...(await read()).head, request_id: "request:relocation-restore" }, save_id };
    await reviewRestore(fixture, restoreArgs);
    assert.equal(outcome.parse(await fixture.call("restore_session", restoreArgs)).status, "RESTORED");
    assert.deepEqual(publishedImage(path).native, before.native);
    assert.deepEqual(publishedImage(path).checkpoint.clocks, before.checkpoint.clocks);
    assert.equal(outcome.parse(await fixture.call("commit_turn", { ...pending, ...pendingPreview })).status, "STALE_REVISION");
    assert.match((await play("restored-inventory", "inventory")).native_output.join(""), /brass key/iu);
    const playerId = `native:${nativeStory}:21`;
    const protectorCases = [
      { field: "inventory:holder", ids: ["native:object-30"] },
      { field: "inventory:holder", ids: [action.item_id] },
      { field: "inventory:contents", ids: [playerId] },
      { field: "inventory:contents", ids: [action.destination_id] },
    ];
    for (const [index, { field, ids }] of protectorCases.entries()) {
      const head = (await read()).head;
      const protectedRequest = "request:relocation-protect-" + index;
      assert.equal((await fixture.post("/fixture-mode", { ...head, request_id: protectedRequest, command: "/edit" })).status, 200);
      const invariant = protection("rule:protect-native-inventory-" + index, field);
      await commitFixtureEdit(fixture, head, protectedRequest, "amendment", "Keep this native inventory relation unchanged.", {
        ...invariant, scope: { origins: ["native"], domains: ["inventory"], entity_ids: ids, region_ids: [] },
      });
      const protectedImage = publishedImage(path);
      const protectedResult = await fixture.call("prepare_turn", {
        version, action, target: { ...(await read()).head, request_id: "request:relocation-protected-" + index },
      });
      assert.equal(outcome.parse(protectedResult).status, "POLICY_CONFLICT", JSON.stringify(protectedResult));
      assert.deepEqual(publishedImage(path), protectedImage);
      if (index === 2) {
        const protectedHistory = structuredClone(untouchedArchive);
        for (const { image } of protectedHistory.slice(-2)) {
          const { applicability, history } = image.snapshot;
          const policy = { ...protectedImage.snapshot.policy, revision: image.snapshot.policy.revision };
          image.snapshot.policy = policy;
          image.checkpoint.policy_ref = "blob:" + canonicalDigest({ policy, applicability, history });
        }
        const signedPolicyConflict = encodePortable(protectedHistory, transferKey);
        assert.ok(signedPolicyConflict);
        assert.equal(decodePortable(signedPolicyConflict, owner, transferKey), undefined);
      }
      const playHead = (await read()).head;
      assert.equal((await fixture.post("/fixture-mode", { ...playHead, request_id: "request:protected-drop-mode-" + index, command: "/play" })).status, 200);
      const protectedDrop = await fixture.call("prepare_turn", { version,
        target: { ...playHead, request_id: "request:protected-drop-" + index },
        action: { kind: "play", input: { kind: "line", text: "drop brass key" } },
      });
      assert.equal(outcome.parse(protectedDrop).status, "POLICY_CONFLICT", JSON.stringify(protectedDrop));
      assert.deepEqual(publishedImage(path), protectedImage);
      const restoreAfterProtection = { version, save_id, target: {
        ...(await read()).head, request_id: "request:relocation-restore-policy-" + index,
      } };
      await reviewRestore(fixture, restoreAfterProtection);
      assert.equal(outcome.parse(await fixture.call("restore_session", restoreAfterProtection)).status, "RESTORED");
      assert.deepEqual(publishedImage(path).snapshot.policy, before.snapshot.policy);
    }
    assert.equal((await fixture.post("/fixture-mode", { ...(await read()).head,
      request_id: "request:relocation-for-vault", command: "/play" })).status, 200);
    assert.equal((await play("gallery", "north")).in_fiction_result, "success");
    assert.equal((await play("gallery-drop", "drop brass key")).in_fiction_result, "success");
    const galleryHead = (await read()).head;
    const gallerySave = await saveCombined(fixture, galleryHead, "request:relocation-gallery-save");
    const galleryProtection = "request:protect-gallery-contents";
    assert.equal((await fixture.post("/fixture-mode", { ...galleryHead, request_id: galleryProtection, command: "/edit" })).status, 200);
    await commitFixtureEdit(fixture, galleryHead, galleryProtection, "amendment", "Protect the gallery contents.", {
      ...protection("rule:protect-gallery-contents", "inventory:contents"),
      scope: { origins: ["native"], domains: ["inventory"], entity_ids: [`native:${nativeStory}:28`], region_ids: [] },
    });
    const protectedGallery = publishedImage(path);
    const galleryPlay = (await read()).head;
    assert.equal((await fixture.post("/fixture-mode", { ...galleryPlay,
      request_id: "request:protected-unlock-mode", command: "/play" })).status, 200);
    const protectedUnlock = await fixture.call("prepare_turn", { version,
      target: { ...galleryPlay, request_id: "request:protected-unlock" },
      action: { kind: "play", input: { kind: "line", text: "unlock vault door with brass key" } },
    });
    assert.equal(outcome.parse(protectedUnlock).status, "POLICY_CONFLICT", JSON.stringify(protectedUnlock));
    assert.deepEqual(publishedImage(path), protectedGallery);
    const restoreGallery = { version, target: { ...(await read()).head, request_id: "request:restore-gallery" }, save_id: gallerySave };
    await reviewRestore(fixture, restoreGallery);
    assert.equal(outcome.parse(await fixture.call("restore_session", restoreGallery)).status, "RESTORED");
    const unlocked = await play("unlock", "unlock vault door with brass key");
    assert.equal(unlocked.in_fiction_result, "success");
    assert.match(unlocked.native_output.join(""), /first taking the brass key/iu);
    assert.equal((await play("open", "open vault door")).in_fiction_result, "success");
    assert.equal((await play("vault", "north")).in_fiction_result, "success");
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("bounded rules through authenticated MCP launch, approve, gossip, offer, accept, and restore", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-mcp-rules-"));
  const fixture = await harness(directory, true, undefined, "synthetic-rules");
  t.after(async () => {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const ref = await activateFixture(fixture);
  const read = async () => context.parse(await fixture.call("get_turn_context", ref)).context;
  let head = (await read()).head;
  const mode = async (command: string) => {
    const response = await fixture.post("/fixture-mode", { ...head, request_id: "request:mode", command });
    assert.equal(response.status, 200, await response.text());
  };
  const prepareAction = (request_id: string, action: unknown) => ({ version, target: { ...head, request_id }, action });
  const stage = async (args: ReturnType<typeof prepareAction>) =>
    prepared.parse(await fixture.call("prepare_turn", args));
  const item = "remix:market-token";
  const npc = "remix:guard";
  const text = "We are old friends.";
  const topic = "topic:old-friends";
  const rule = {
    version, id: "behavior:gossip", owner: npc, when: { kind: "speech" },
    conditions: [{ kind: "speech.equals", text }, { kind: "topic.unknown", topic }, { kind: "item.held", item }],
    effects: [{ kind: "belief.record", topic }, { kind: "offer.create", item }],
  };
  const install = prepareAction("request:rule-install", { kind: "rule.install", mode: "EDITOR", rule });
  assert.equal(outcome.parse(await fixture.call("prepare_turn", install)).status, "NEEDS_APPROVAL");
  assert.equal(outcome.parse(await fixture.call("prepare_turn", install, "reader")).status, "INSUFFICIENT_SCOPE");
  await mode("/edit");
  const draft = await stage(install);
  const approval = await fixture.get("/candidate?id=" + draft.candidate_id);
  assert.equal(approval.status, 200);
  assert.match(await approval.text(), /behavior:gossip/u);
  assert.equal(outcome.parse(await fixture.call("commit_turn", { ...install, ...draft })).status, "NEEDS_APPROVAL");
  await fixture.approve(draft);
  assert.equal(outcome.parse(await fixture.call("commit_turn", { ...install, ...draft })).status, "COMMITTED");
  head = (await read()).head;
  assert.equal((await read()).behavior_rules, undefined);
  assert.deepEqual(inspection.parse(await fixture.call("inspect_session", { ...ref, query: { kind: "rules" } })).context.behavior_rules,
    [rule]);
  await mode("/play");

  const gossip = prepareAction("request:gossip", { kind: "overlay.speech", text });
  const preview = await fixture.call("prepare_turn", gossip);
  assert.doesNotMatch(JSON.stringify(preview), /topic:old-friends|behavior:gossip/u);
  const speechArgs = { ...gossip, ...prepared.parse(preview) };
  const nativeAction = { kind: "play", input: { kind: "line", text } };
  const spoofedSpeech = { ...speechArgs, action: nativeAction };
  const conflictResult = z.object({ status: z.literal("VALIDATION_FAILED"), subtype: z.literal("IDEMPOTENCY_CONFLICT") });
  conflictResult.parse(await fixture.call("commit_turn", spoofedSpeech));
  const speech = receipt.parse(await fixture.call("commit_turn", speechArgs)).receipt;
  conflictResult.parse(await fixture.call("commit_turn", spoofedSpeech));
  conflictResult.parse(await fixture.call("prepare_turn", { ...gossip, action: nativeAction }));
  assert.equal(speech.behavior_steps, undefined);
  assert.equal(speech.event_ids.length, 3);
  assert.equal(speech.time_cost, 1);
  const active = await read();
  assert.equal(active.behavior_rules, undefined);
  const offer = active.pending_offers?.[0];
  assert.ok(offer);
  assert.deepEqual(active.pending_offers, [{ ...offer, item, giver: npc, recipient: "remix:player" }]);
  assert.deepEqual(inspection.parse(await fixture.call("inspect_session", { ...ref,
    query: { kind: "offers" } })).context.pending_offers, [offer]);
  const id = { generation_id: speech.generation_id, request_id: speech.request_id };
  assert.deepEqual(inspection.parse(await fixture.call("inspect_session", { ...ref,
    query: { kind: "receipt", ...id } })).receipts, [speech]);
  assert.deepEqual(receipt.parse(await fixture.call("commit_turn", speechArgs)).receipt, speech);
  assert.equal(outcome.parse(await fixture.call("prepare_turn", { ...gossip, action: { ...gossip.action as object, text: "Changed" } })).status,
    "VALIDATION_FAILED");

  await t.test("#88 all receipt reads redact off-scene prose from a persisted version 2 offer", async () => {
    const legitimate = speech.narration_facts.find((note) => note.includes(offer.id));
    assert.ok(legitimate);
    const hidden = "The distant guard in the vault offers an unseen reward.";
    const db = new DatabaseSync(join(directory, "fixture.sqlite"));
    const overwrite = db.prepare("UPDATE requests SET receipt=json_set(receipt, '$.receipt.narration_facts', json(?)) " +
      "WHERE json_extract(receipt, '$.receipt.session_id')=? AND json_extract(receipt, '$.receipt.branch_id')=? " +
      "AND json_extract(receipt, '$.receipt.generation_id')=? AND json_extract(receipt, '$.receipt.request_id')=?");
    const writeNotes = (notes: string[]) => {
      assert.equal(overwrite.run(JSON.stringify(notes), ref.session_id, ref.branch_id, id.generation_id, id.request_id).changes, 1);
    };
    try {
      for (const localNotes of [[], [legitimate]]) {
        writeNotes([hidden, ...localNotes]);
        const history = inspection.parse(await fixture.call("inspect_session", { ...ref, query: { kind: "history" } }));
        const historical = history.receipts.find(({ request_id }) => request_id === id.request_id);
        const exact = inspection.parse(await fixture.call("inspect_session", { ...ref, query: { kind: "receipt", ...id } }));
        const preparedReplay = await fixture.call("prepare_turn", gossip);
        const committedReplay = await fixture.call("commit_turn", speechArgs);
        assert.ok(speech.why && speech.grounded_claims);
        const grounded_claims = speech.grounded_claims.filter(({ claim }) =>
          claim.kind === "outcome" || localNotes.includes(canonicalJson(claim)));
        const expected = { ...speech, narration_facts: localNotes, grounded_claims,
          why: { ...speech.why, evidence_ids: grounded_claims.map(({ evidence_id }) => evidence_id) } };
        assert.equal(outcome.parse(preparedReplay).status, "COMMITTED");
        assert.equal(outcome.parse(committedReplay).status, "COMMITTED");
        assert.deepEqual(historical, expected);
        assert.deepEqual(exact.receipts, [expected]);
        assert.deepEqual(receipt.parse(preparedReplay).receipt, expected);
        assert.deepEqual(receipt.parse(committedReplay).receipt, expected);
      }
      assert.deepEqual(await read(), active);
    } finally {
      try { writeNotes(speech.narration_facts); } finally { db.close(); }
    }
  });

  head = active.head;
  const pendingSave = await saveCombined(fixture, head, "request:save-pending");
  const accept = prepareAction("request:offer-accept", { kind: "offer.accept", offer_id: offer.id });
  const competing = prepareAction("request:competing-accept", { kind: "offer.accept", offer_id: offer.id });
  const acceptArgs = { ...accept, ...await stage(accept) };
  const competingArgs = { ...competing, ...await stage(competing) };
  const offerAlias = { kind: "play", input: { kind: "line",
    text: "offer.accept:" + canonicalDigest({ kind: "offer.accept", offer_id: offer.id }) } };
  conflictResult.parse(await fixture.call("commit_turn", { ...acceptArgs, action: offerAlias }));
  const [first, duplicate, competitor] = await Promise.all([fixture.call("commit_turn", acceptArgs),
    fixture.call("commit_turn", acceptArgs), fixture.call("commit_turn", competingArgs)]);
  assert.deepEqual(duplicate, first);
  const statuses = [outcome.parse(first).status, outcome.parse(competitor).status].sort();
  assert.deepEqual(statuses, ["COMMITTED", "STALE_REVISION"]);
  const firstWon = outcome.parse(first).status === "COMMITTED";
  const winner = firstWon ? first : competitor;
  assert.equal(receipt.parse(winner).receipt.event_ids.length, 2);
  assert.deepEqual(await fixture.call("commit_turn", firstWon ? acceptArgs : competingArgs), winner);
  assert.equal((await read()).pending_offers?.length, 0);
  head = (await read()).head;
  const consumedSave = await saveCombined(fixture, head, "request:save-consumed");

  for (const [save_id, expected] of [[pendingSave, 1], [consumedSave, 0]] as const) {
    const restore = { version, target: { ...head, request_id: "request:restore-" + expected }, save_id };
    await reviewRestore(fixture, restore);
    assert.equal(outcome.parse(await fixture.call("restore_session", restore)).status, "RESTORED");
    const restored = await read();
    head = restored.head;
    assert.equal(restored.pending_offers?.length, expected);
    assert.deepEqual(inspection.parse(await fixture.call("inspect_session", { ...ref, query: { kind: "receipt", ...id } }))
      .receipts[0]?.narration_facts, speech.narration_facts);
  }
  await mode("/edit");
  const inspected = inspection.parse(await fixture.call("inspect_session", { ...ref, query: { kind: "receipt", ...id } }));
  assert.deepEqual(inspected.receipts[0]?.behavior_steps?.map(({ rule_id, effect }) => [rule_id, effect.kind]),
    [[rule.id, "belief.record"], [rule.id, "offer.create"]]);

  await t.test("#26 A41 hidden-state canary is absent from both ordinary MCP response formats", async () => {
    const actor_id = "remix:distant-guard";
    const field = "world:private_note";
    const canaries = [[actor_id, "The concealed test answer is QUARTZ-GULL-749."],
      [npc, "The nearby guard's secret is IVORY-MOTH-451."]] as const;
    const request_id = "request:record-canary";
    const access = { owner_id: owner, session_id: head.session_id, branch_id: head.branch_id };
    const envelope = { ...head, owner_id: owner, version, request_id, intent: "editor",
      input: { kind: "line", text: "Record the private clue." } };
    const stage = take(fixture.service.prepareTurn(access, envelope, { ...head, owner_id: owner, version, request_id,
      mode: "EDITOR", operations: canaries.map(([entity_id, value]) => ({ kind: "remix.assign", entity_id, field, value })),
      declared_effects: [], amendment: null }));
    assert.equal(stage.kind, "prepared");
    const { candidate_id } = stage.handle;
    const grant = take(fixture.service.browser.confirm(owner, candidate_id, stage.diff_digest));
    take(await fixture.service.commitTurn(access, envelope, candidate_id,
      { candidate_id, source: "approval", reference: grant.grant_id, diff_digest: stage.diff_digest }));
    head = (await read()).head;

    const fact = (entity_id: string) => ({ kind: "fact", entity_id, field });
    const knowledge = { kind: "knowledge", actor_id: npc };
    const exact = z.object({ fact: FactSelection });
    const memories = z.object({ memories: z.array(ContextMemory) });
    const lookup = (query: object) => fixture.call("inspect_session", { ...ref, expected_head: head, query });
    for (const [entity, canary] of canaries) {
      const explicit = exact.parse(await lookup(fact(entity))).fact;
      assert.equal(explicit.status, "PRESENT");
      assert.equal(explicit.fact.value, canary);
    }
    assert.ok(memories.parse(await lookup(knowledge)).memories.some((memory) =>
      memory.kind === "belief" && memory.topic === topic));
    const raw = async (name: string, args: object, token?: string) => {
      const response = z.object({ structuredContent: z.unknown(),
        content: z.array(z.object({ type: z.literal("text"), text: z.string() })).length(1),
      }).parse(await fixture.rpc("tools/call", { name, arguments: { ...ref, ...args } }, token));
      assert.deepEqual(JSON.parse(response.content[0]!.text), response.structuredContent);
      const text = JSON.stringify(response);
      for (const [, canary] of canaries) assert.ok(!text.includes(canary));
      assert.ok(!text.includes(topic));
    };
    await raw("get_turn_context", { expected_head: head, focus_entity_id: actor_id });
    await mode("/play");
    const inspect = (query: object) => raw("inspect_session", { expected_head: head, query });
    for (const [entity] of canaries) {
      await raw("get_turn_context", { expected_head: head, focus_entity_id: entity });
      await inspect(fact(entity));
      assert.deepEqual(exact.parse(await lookup(fact(entity))).fact, { status: "UNRESOLVED" });
    }
    for (const kind of ["facts", "rules", "offers", "history", "transcript"]) await inspect({ kind });
    await inspect({ kind: "rule", rule_id: rule.id });
    await inspect(knowledge);
    const ownerReceipt = { generation_id: envelope.generation_id, request_id };
    const claims = speech.grounded_claims?.slice(0, 1);
    assert.ok(claims?.length);
    await inspect({ kind: "receipt", ...ownerReceipt });
    await inspect({ kind: "narration", ...ownerReceipt, claims });
    await inspect({ kind: "narration", ...id, claims });
    await raw("get_turn_context", { expected_head: head }, "other");
    assert.deepEqual(memories.parse(await lookup(knowledge)).memories, []);
  });
});

function publishedImage(path: string, scope?: Access) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const select = "SELECT body FROM checkpoints JOIN heads ON checkpoints.id=heads.checkpoint";
    const record = scope ? db.prepare(select + " WHERE heads.branch=?").get(branchKey(scope)) : db.prepare(select).get();
    const row = z.object({ body: z.string() }).parse(record);
    return TurnImage.parse(JSON.parse(row.body));
  } finally { db.close(); }
}

function fixtureRows(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return ["heads", "checkpoints", "requests", "events", "authority", "checkpoint_links"].map((table) =>
      db.prepare("SELECT * FROM " + table + " ORDER BY rowid").all());
  } finally { db.close(); }
}

void test("#26 binds fixture reads to the head and flags unsupported narration", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-grounded-mcp-"));
  const fixture = await harness(directory);
  t.after(async () => {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const ref = await activateFixture(fixture);
  const read = async () => context.parse(await fixture.call("get_turn_context", ref)).context;
  const opening = await read();
  const save_id = await saveCombined(fixture, opening.head, "request:before-grounded-look");
  const { result } = await commitFixtureInput(fixture, opening.head, "request:grounded-look", { kind: "line", text: "look" });
  const committed = receipt.parse(result).receipt;
  const current = await read();
  const database = join(directory, "fixture.sqlite");
  const before = fixtureRows(database);

  await t.test("stale and current heads", async () => {
    const stale = z.object({ status: z.literal("STALE_REVISION"), why: ReadExplanation }).parse(
      await fixture.call("get_turn_context", { ...ref, expected_head: opening.head }));
    assert.deepEqual(stale.why, { code: "stale_revision", rule_ids: [], capability_ids: [], evidence_ids: [] });
    const fresh = await fixture.call("get_turn_context", { ...ref, expected_head: current.head });
    assert.deepEqual(context.parse(fresh).context.retrieval?.scene,
      { id: "remix:room", owner: "remix" });
    assert.ok(current.retrieval?.recent.some(({ request_id }) => request_id === committed.request_id));
  });

  await t.test("invented exit using a real receipt event ID", async () => {
    const evidence_id = committed.event_ids[0];
    assert.ok(evidence_id);
    const query = {
      kind: "narration", generation_id: committed.generation_id, request_id: committed.request_id,
      claims: [
        { evidence_id, claim: { kind: "overlay.connect", connection: "remix:invented-exit",
          from: "remix:room", to: "remix:invented-vault" } },
        { evidence_id, claim: { kind: "overlay.create", entity: "remix:imagined-key", entity_kind: "item", label: "Imagined key" } },
        { evidence_id, claim: { kind: "promise", actor_id: "remix:player", text: "I guarantee safe passage." } },
      ],
    };
    const readback = z.object({ narration: NarrationCheck }).parse(await fixture.call("inspect_session", { ...ref, expected_head: current.head, query }));
    assert.equal(readback.narration.status, "FALLBACK");
    assert.deepEqual(readback.narration.defects, [0, 1, 2].map((index) => ({ index, code: "UNSUPPORTED_CLAIM" })));
    assert.deepEqual(readback.narration.fallback.native_output, committed.native_output);
    assert.ok(committed.grounded_claims?.length);
    const correct = { ...query, claims: committed.grounded_claims };
    const checked = z.object({ narration: NarrationCheck }).parse(await fixture.call("inspect_session", { ...ref, query: correct }));
    assert.equal(checked.narration.status, "GROUNDED");

    const unreferenced = z.object({ narration: NarrationCheck }).parse(await fixture.call("inspect_session", {
      ...ref, expected_head: current.head, query: { ...query, claims: [{ ...query.claims[0], evidence_id: null }] },
    })).narration;
    assert.equal(unreferenced.status, "FALLBACK");
    assert.deepEqual(unreferenced.defects, [{ index: 0, code: "UNSUPPORTED_CLAIM" }]);

    const fallbackOnly = z.object({ narration: NarrationCheck }).parse(await fixture.call("inspect_session", {
      ...ref, expected_head: current.head, query: { ...query, claims: [] },
    })).narration;
    assert.equal(fallbackOnly.status, "FALLBACK");
    assert.deepEqual(fallbackOnly.defects, []);
    assert.deepEqual(fallbackOnly.fallback, readback.narration.fallback);

    const claimedPriorAnswer = "The answer I remember is RAINGLASS-882.";
    const fromMemory = { ...query, claims: [{ evidence_id, claim: { kind: "knowledge", actor_id: "remix:player", text: claimedPriorAnswer } }] };
    const blocked = await fixture.call("inspect_session", { ...ref, query: fromMemory });
    assert.equal(z.object({ narration: NarrationCheck }).parse(blocked).narration.status, "FALLBACK");
    assert.doesNotMatch(JSON.stringify(blocked), /RAINGLASS-882/u);
  });

  assert.deepEqual(fixtureRows(database), before);

  await t.test("restore displaces the previous retrieval and preserves an exact historical receipt", async () => {
    const recorded = await fixture.record(current.head, "request:compiler-head", "assignment", "Name the room Revision Check.");
    const compilerArgs = { ...ref, request_id: recorded.target.request_id, source_ref: recorded.action.source_ref };
    assert.equal(outcome.parse(await fixture.call("get_turn_context", { ...compilerArgs, expected_head: opening.head })).status,
      "STALE_REVISION");
    assert.deepEqual(z.object({ compiler: compilerView }).parse(
      await fixture.call("get_turn_context", { ...compilerArgs, expected_head: current.head })).compiler, recorded.compiler);
    const editorCommit = await commitFixtureEdit(fixture, current.head, "request:displaced-editor", "assignment",
      "Name the room After the Look.", assignment("presentation:label", "After the Look."));
    const afterEdit = await read();
    const restore = { version, target: { ...afterEdit.head, request_id: "request:undo-grounded-look" }, save_id };
    await reviewRestore(fixture, restore);
    assert.equal(outcome.parse(await fixture.call("restore_session", restore)).status, "RESTORED");
    const restored = await read();
    assert.notEqual(restored.head.generation_id, current.head.generation_id);
    assert.deepEqual(restored.restored_from, opening.head);
    assert.equal(restored.retrieval?.recent.some(({ request_id }) => request_id === committed.request_id), false);
    assert.equal(outcome.parse(await fixture.call("inspect_session", { ...ref, expected_head: current.head, query: { kind: "history" } })).status,
      "STALE_REVISION");
    const past = await fixture.call("inspect_session", { ...ref, expected_head: restored.head, query: {
      kind: "receipt", generation_id: committed.generation_id, request_id: committed.request_id } });
    assert.deepEqual(inspection.parse(past).receipts, [committed]);
    assert.equal(z.object({ receipt_on_active_lineage: z.boolean() }).parse(past).receipt_on_active_lineage, false);
    const historical = { generation_id: committed.generation_id, request_id: committed.request_id };
    const ownerReceipt = { generation_id: editorCommit.target.generation_id, request_id: editorCommit.target.request_id };
    const inspect = (query: object) => fixture.call("inspect_session", { ...ref, expected_head: restored.head, query });
    const claims = committed.grounded_claims;
    assert.ok(claims?.length);
    const narration = z.object({ narration: NarrationCheck, receipt_on_active_lineage: z.boolean().optional() });
    const displaced = narration.parse(await inspect({ kind: "narration", ...historical, claims }));
    assert.equal(displaced.narration.status, "GROUNDED");
    assert.equal(displaced.receipt_on_active_lineage, false);
    const readOwner = () => inspect({ kind: "receipt", ...ownerReceipt }).then((value) => inspection.parse(value).receipts[0]);
    assert.deepEqual((await readOwner())?.event_ids, []);
    const checkOwner = () => inspect({ kind: "narration", ...ownerReceipt, claims }).then((value) => narration.parse(value));
    const publicOwner = await checkOwner();
    assert.equal(publicOwner.narration.status, "UNRESOLVED");
    assert.equal(publicOwner.receipt_on_active_lineage, undefined);
    assert.equal((await fixture.post("/fixture-mode", { ...restored.head, request_id: "request:history-editor", command: "/edit" })).status, 200);
    assert.ok((await readOwner())?.event_ids.length);
    assert.deepEqual(await checkOwner(), publicOwner);
  });
});

void test("#26 reads the seeded native projection without taking a turn", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-grounded-native-"));
  const fixture = await harness(directory, true, undefined, "native-z5");
  t.after(async () => {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const ref = await activateFixture(fixture);
  const current = context.parse(await fixture.call("get_turn_context", ref)).context;
  assert.equal(current.retrieval?.scene?.owner, "native");
  assert.equal(current.retrieval?.scene?.id, current.native?.projection?.room.id);
  assert.ok(current.retrieval?.capability_ids.includes("capability:z5-line"));
  const keys = current.retrieval?.facts.map(({ entity_id, field }) => canonicalJson([entity_id, field])) ?? [];
  assert.ok(keys.length && new Set(keys).size === keys.length);
  assert.ok(current.retrieval?.facts.every(({ entity_id }) => entity_id.startsWith("native:")));
  const database = join(directory, "fixture.sqlite");
  const before = fixtureRows(database);
  const fact = async (entity_id: string, field = "inventory:held", expected_head = current.head) => z.object({ fact: FactSelection }).parse(
    await fixture.call("inspect_session", { ...ref, expected_head, query: { kind: "fact", entity_id, field },
  })).fact;
  assert.equal((await fact("native:object-30")).status, "ABSENT");
  assert.deepEqual(await fact("native:object-9999"), { status: "UNRESOLVED" });
  assert.deepEqual(await fact("native:object-30", "world:private_note"), { status: "UNRESOLVED" });
  const wrongBoundary = await fixture.call("prepare_turn", { version, target: { ...current.head, request_id: "request:wrong-grounded-boundary" },
    action: { kind: "play", input: { kind: "character", value: "q" } } });
  assert.deepEqual(z.object({ status: z.literal("CAPABILITY_MISSING"), why: ReadExplanation }).parse(wrongBoundary).why,
    { code: "input_boundary", rule_ids: [], capability_ids: ["capability:z5-character"], evidence_ids: [] });
  assert.deepEqual(fixtureRows(database), before);

  const { commit, result } = await commitFixtureInput(fixture, current.head, "request:grounded-inventory", { kind: "line", text: "inventory" });
  const committed = receipt.parse(result).receipt;
  assert.equal(committed.time_cost, 1);
  assert.equal(committed.native_output.join(""), "You're carrying nothing.\n[F06:turn=2]\n\n>");
  const after = context.parse(await fixture.call("get_turn_context", ref)).context;
  assert.equal(after.clocks?.native, (current.clocks?.native ?? 0) + 1);
  assert.equal(after.clocks?.overlay, current.clocks?.overlay);
  const receiptId = { request_id: committed.request_id, generation_id: committed.generation_id };
  const inspect = (query: object) => fixture.call("inspect_session", { ...ref, expected_head: after.head, query });
  assert.deepEqual(inspection.parse(await inspect({ kind: "receipt", ...receiptId })).receipts, [committed]);
  assert.ok(committed.grounded_claims?.length === 1);
  assert.deepEqual(committed.grounded_claims[0]?.claim, { kind: "outcome", result: "success" });
  const check = async (claims: unknown) => z.object({ narration: NarrationCheck }).parse(
    await inspect({ kind: "narration", ...receiptId, claims })).narration;
  const grounded = await check(committed.grounded_claims);
  const fallback = await check([{ ...committed.grounded_claims[0], claim: { kind: "outcome", result: "failure" } }]);
  assert.equal(grounded.status, "GROUNDED");
  assert.equal(fallback.status, "FALLBACK");
  for (const result of [grounded, fallback]) {
    assert.deepEqual(result.fallback.native_output.map((text) => Buffer.from(text)), committed.native_output.map((text) => Buffer.from(text)));
  }

  await t.test("#93 rejects stored native outcomes or transcripts that contradict the producing checkpoints", async () => {
    const checkpoint = publishedImage(database).checkpoint.checkpoint_id;
    const db = new DatabaseSync(database);
    try {
      const stored = z.object({ receipt: z.string() }).parse(db.prepare("SELECT receipt FROM requests WHERE checkpoint=?").get(checkpoint)).receipt;
      const update = db.prepare("UPDATE requests SET receipt=json_set(?, '$.receipt.in_fiction_result', ?, '$.receipt.native_output', json(?)) WHERE checkpoint=?");
      const forgedText = "Forged transcript outside the native checkpoint.";
      try {
        for (const [outcome, output] of [
          ["failure", [forgedText]],
          ["failure", committed.native_output],
          ["success", [forgedText]],
          ["success", []],
        ] as const) {
          assert.equal(update.run(stored, outcome, JSON.stringify(output), checkpoint).changes, 1);
          const beforeRead = fixtureRows(database);
          const readback = await check([{ ...committed.grounded_claims?.[0], claim: { kind: "outcome", result: outcome } }]);
          assert.equal(readback.status, "UNRESOLVED");
          assert.deepEqual(readback.defects, []);
          assert.deepEqual(readback.fallback.native_output, []);
          assert.deepEqual(readback.fallback.claims, []);
          assert.ok(!JSON.stringify(readback).includes(forgedText));
          const inspected = inspection.parse(await inspect({ kind: "receipt", ...receiptId })).receipts[0];
          const recent = inspection.parse(await inspect({ kind: "history" })).receipts.find(({ request_id }) => request_id === committed.request_id);
          const replayed = receipt.parse(await fixture.call("commit_turn", commit)).receipt;
          for (const view of [inspected, recent, replayed]) {
            assert.ok(view);
            assert.equal(view.in_fiction_result, "unresolved");
            assert.deepEqual(view.native_output, []);
            assert.equal(view.grounded_claims, undefined);
          }
          assert.deepEqual(fixtureRows(database), beforeRead);
        }
      } finally {
        assert.equal(db.prepare("UPDATE requests SET receipt=? WHERE checkpoint=?").run(stored, checkpoint).changes, 1);
      }
    } finally { db.close(); }
    assert.equal((await check(committed.grounded_claims)).status, "GROUNDED");
  });

  const taken = await commitFixtureInput(fixture, after.head, "request:grounded-held", { kind: "line", text: "take native:object-30" });
  assert.equal(receipt.parse(taken.result).receipt.in_fiction_result, "success");
  const held = await fact("native:object-30", "inventory:held", context.parse(await fixture.call("get_turn_context", ref)).context.head);
  assert.equal(held.status, "PRESENT");
  assert.equal(held.fact.value, true);

  const latestHead = async () => context.parse(await fixture.call("get_turn_context", ref)).context.head;
  for (const [command, expectedOutcome, expectedTime] of [["take stone panel", "failure", 1], ["menu", "success", 0]] as const) {
    const { result } = await commitFixtureInput(fixture, await latestHead(), "request:proof-" + expectedOutcome,
      { kind: "line", text: command });
    const actual = receipt.parse(result).receipt;
    assert.equal(actual.in_fiction_result, expectedOutcome);
    assert.equal(actual.time_cost, expectedTime);
    assert.deepEqual(actual.grounded_claims?.map(({ claim }) => claim), [{ kind: "outcome", result: expectedOutcome }]);
    const replay = z.object({ narration: NarrationCheck }).parse(await fixture.call("inspect_session", {
      ...ref, expected_head: await latestHead(),
      query: { kind: "narration", generation_id: actual.generation_id, request_id: actual.request_id, claims: actual.grounded_claims },
    })).narration;
    assert.equal(replay.status, "GROUNDED");
    assert.deepEqual(replay.fallback.native_output, actual.native_output);
  }
});

async function commitFixtureInput(fixture: Awaited<ReturnType<typeof harness>>, head: Context["head"], request_id: string,
  input: { kind: "line"; text: string } | { kind: "character"; value: string }) {
  const args = { version, target: { ...head, request_id }, action: { kind: "play", input } };
  const preview = prepared.parse(await fixture.call("prepare_turn", args));
  const commit = { ...args, ...preview };
  return { commit, result: await fixture.call("commit_turn", commit) };
}

async function commitFixtureEdit(fixture: Awaited<ReturnType<typeof harness>>, head: Context["head"], id: string,
  purpose: "assignment" | "amendment", text: string, entry: unknown, publish = true) {
  const recorded = await fixture.record(head, id, purpose, text);
  const interpretation = { version, context_digest: recorded.compiler.context_digest,
    clauses: [clause(text, recorded.compiler.source_id, "edit", text, [entry])] };
  const request = { version, target: recorded.target, action: recorded.action };
  const previewResponse = await fixture.call("prepare_turn", { ...request, action: { ...request.action, interpretation } });
  assert.equal(outcome.parse(previewResponse).status, "PREPARED", JSON.stringify({ id, result: previewResponse }));
  const preview = prepared.parse(previewResponse);
  await fixture.approve(preview);
  const commit = { ...request, ...preview };
  if (publish) assert.equal(outcome.parse(await fixture.call("commit_turn", commit)).status, "COMMITTED");
  return commit;
}

void test("#27 demo trace preserves known references in prose and structured values", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-integrated-trace-"));
  const path = join(directory, "trace.ndjson");
  const trace = createDemoTrace(path, fileURLToPath(new URL("../../", import.meta.url)));
  t.after(() => {
    trace.close();
    rmSync(directory, { recursive: true, force: true });
  });
  trace.write(trace.begin(), "inspect_session", 1, { text: "Inspect remix:vault.keeper." }, {
    entity_id: "remix:vault.keeper", other_id: "remix:vault.keeper..", reference: "Here is remix:vault.keeper.. today.",
  });
  const refs = { fact: "fact:private-fact", evidence: "evidence:private-evidence", policy: "policy:private-policy", scope: "scope:private-scope" };
  trace.write(trace.begin(), "inspect_session", 1, { refs }, { refs });
  trace.write(trace.begin(), "get_turn_context", 1, { refs }, { refs });
  const body = readFileSync(path, "utf8");
  const [first, ...later] = body.trim().split("\n").map((line) => JSON.parse(line) as unknown);
  const captured = z.object({
    arguments: z.object({ text: z.string() }),
    result: z.object({ entity_id: z.string(), other_id: z.string(), reference: z.string() }),
  }).parse(first);
  assert.equal(captured.arguments.text, "Inspect " + captured.result.entity_id + ".");
  assert.equal(captured.result.reference, "Here is " + captured.result.other_id + " today.");
  assert.notEqual(captured.result.entity_id, captured.result.other_id);
  const references = z.object({ refs: z.record(z.string(), z.string()) });
  const linked = later.map((row) => z.object({ arguments: references, result: references }).parse(row));
  assert.equal(linked.length, 2);
  for (const [category, original] of Object.entries(refs)) {
    const alias = linked[0]?.result.refs[category];
    assert.ok(alias?.startsWith("<" + category + "-"));
    assert.ok(!body.includes(original));
    assert.ok(linked.every((row) => row.arguments.refs[category] === alias && row.result.refs[category] === alias));
  }
});

void test("#27 runs the private seeded Z5 Play, generation, Editor, revisit and recovery loop", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-integrated-demo-"));
  const image = () => publishedImage(join(directory, "fixture.sqlite"));
  const tracePath = join(directory, "demo.ndjson");
  const checkout = fileURLToPath(new URL("../../", import.meta.url));
  const otherWorktree = mkdtempSync(join(directory, "other-checkout-"));
  writeFileSync(join(otherWorktree, ".git"), "gitdir: /example/worktrees/other\n");
  const deniedTrace = join(otherWorktree, "demo.ndjson");
  assert.throws(() => createDemoTrace(deniedTrace, checkout), /outside Git worktrees/u);
  assert.equal(existsSync(deniedTrace), false);
  const trace = createDemoTrace(tracePath, checkout);
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, trace);
  t.after(async () => {
    await fixture.close();
    trace.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const upload = await fixture.upload("/private-story", storyBytes(), "owner", { "x-upload-purpose": "open" });
  assert.equal(upload.status, 200, await upload.clone().text());
  const { value: launch } = z.object({ ok: z.literal(true), value: z.string() }).parse(await upload.json());
  const draft = await fixture.open(launch);
  assert.equal(draft.story_sha256, nativeStory);
  assert.equal(draft.state, "draft");
  assert.equal(draft.native?.projection, null);

  const permission = (id: string, action: string, origins: string[], domains: string[], entity_ids: string[], region_ids: string[]) => ({
    kind: "permission", id, action, decision: "allow", triggers: ["player_attempt"], scope: { origins, domains, entity_ids, region_ids },
  });
  const region = ["region:pedestal-extension"];
  const permits = [
    permission("rule:demo-room", "generate.location", ["remix"], ["identity", "presentation"], [], region),
    permission("rule:demo-passage", "generate.connection", ["remix"], ["topology"], [], region),
    permission("rule:demo-native-topology", "generate.connection", ["native"], ["topology"],
      ["native:object-21", "native:object-29", "native:object-35"], []),
    permission("rule:demo-native-progression", "generate.connection", ["native"], ["progression"],
      ["native:object-34", "native:fixture"], []),
    permission("rule:demo-character", "generate.character", ["remix"], ["identity", "presentation"], [], region),
    permission("rule:demo-item", "generate.item", ["remix"], ["identity", "inventory"], [], region),
    permission("rule:demo-rule", "generate.rule", ["remix"], ["characterization", "inventory"], [], region),
  ];
  const fidelity = "Preserve the original game’s authored progression and characterization.";
  const allow = "Allow a new room and its passage, local characters and non-container items, and bounded witnessed-speech rules only beyond the basalt pedestal inside Records Vault.";
  const setInscription = "Set the fixture inscription once to “Listen closely.”";
  const preOpening = "Before the original opening plays, replace it with a different opening.";
  const source = await fixture.record(draft.head, "request:demo-initial", "initial", [fidelity, allow, setInscription, preOpening].join(" "));
  const { text, source_id, context_digest } = source.compiler;
  const initial = { version, target: source.target, action: { ...source.action, interpretation: {
    version, context_digest, clauses: [
      clause(text, source_id, "fidelity", fidelity, [{ kind: "preference", text: fidelity }]),
      clause(text, source_id, "allow", allow, permits),
      clause(text, source_id, "inscription", setInscription, [assignment("presentation:inscription", "Listen closely.")]),
      clause(text, source_id, "opening", preOpening, [{ kind: "unresolved", reason: "The original opening already ran." }]),
    ],
  } } };
  const ref = { version, session_id: draft.head.session_id, branch_id: draft.head.branch_id };
  const read = async () => context.parse(await fixture.call("get_turn_context", ref)).context;
  const inactive = z.object({ status: z.literal("INACTIVE"), proposal_digest: z.string(),
    clauses: z.array(z.object({ id: z.string(), status: z.string() })) }).parse(
    await fixture.call("prepare_turn", initial));
  assert.deepEqual(inactive.clauses, [
    { id: "fidelity", status: "supported" },
    { id: "allow", status: "supported" },
    { id: "inscription", status: "supported" },
    { id: "opening", status: "unresolved" },
  ]);
  assert.equal((await read()).state, "draft");
  assert.equal((await fixture.post("/fixture-subset", {
    source_ref: source.action.source_ref, proposal_digest: inactive.proposal_digest, clause_ids: ["fidelity", "allow", "inscription"],
  })).status, 303);
  const initialCandidate = prepared.parse(await fixture.call("prepare_turn", initial));
  await fixture.approve(initialCandidate);
  const activated = await fixture.call("commit_turn", { ...initial, action: source.action, ...initialCandidate });
  assert.equal(outcome.parse(activated).status, "COMMITTED", JSON.stringify(activated));
  assert.deepEqual((await read()).native?.opening, draft.native?.opening);
  assert.ok((await read()).facts.some(({ field, value }) => field === "presentation:inscription" && value === "Listen closely."));
  const policy = image().snapshot.policy;
  assert.equal(policy.policy_amendment.defaults.fidelity, "preserve_authored_behavior");
  assert.equal(policy.policy_amendment.defaults.unlisted_generation, "deny");
  assert.ok(policy.preferences.some(({ text: preference }) => preference === fidelity));
  assert.equal(policy.world_patch.length, 0);

  const native = async (id: string, command: string) => {
    const result = await commitFixtureInput(fixture, (await read()).head, "request:demo-" + id, { kind: "line", text: command });
    return { ...result, visible: receipt.parse(result.result).receipt };
  };
  assert.equal((await native("key", "take brass key")).visible.in_fiction_result, "success");
  const panel = await native("panel", "take stone panel");
  assert.equal(panel.visible.in_fiction_result, "failure");
  assert.equal(panel.visible.time_cost, 1);
  assert.match(panel.visible.native_output.join("\n"), /chime/iu);
  const afterPanel = await read();
  assert.deepEqual(await fixture.call("commit_turn", panel.commit), panel.result);
  assert.deepEqual(await read(), afterPanel);
  assert.equal((await native("approach", "north")).visible.in_fiction_result, "success");
  assert.equal((await native("locked", "north")).visible.in_fiction_result, "failure");
  assert.equal((await native("unlock", "unlock vault door with brass key")).visible.in_fiction_result, "success");
  assert.equal((await native("open", "open vault door")).visible.in_fiction_result, "success");
  assert.equal((await native("vault", "north")).visible.in_fiction_result, "success");
  const vault = await read();
  assert.equal(vault.native?.projection?.room.name, "Records Vault");
  assert.equal(vault.extension_anchor, "anchor:fixture-pedestal");
  assert.ok(vault.operations.includes("bridge.generate"));
  const frozen = image().native;
  const frozenDigest = image().checkpoint.native_state.payload_sha256;

  const request = async (id: string, action: unknown) => ({
    version, target: { ...(await read()).head, request_id: "request:demo-" + id }, action,
  });
  const stage = async (args: Awaited<ReturnType<typeof request>>) => {
    const result = await fixture.call("prepare_turn", args);
    assert.equal(outcome.parse(result).status, "PREPARED", JSON.stringify(result));
    return prepared.parse(result);
  };
  const playAction = async (id: string, action: unknown) => {
    const args = await request(id, action);
    const commit = { ...args, ...await stage(args) };
    const result = await fixture.call("commit_turn", commit);
    assert.equal(outcome.parse(result).status, "COMMITTED", JSON.stringify(result));
    return { commit, visible: receipt.parse(result).receipt };
  };
  const refuse = async (id: string, action: unknown, status: string) => {
    const before = image();
    const result = await fixture.call("prepare_turn", await request(id, action));
    assert.equal(outcome.parse(result).status, status, JSON.stringify(result));
    assert.deepEqual(image(), before);
  };
  const mode = async (command: "/edit" | "/play") => {
    const response = await fixture.post("/fixture-mode", { ...(await read()).head, request_id: "request:demo-mode", command });
    assert.equal(response.status, 200, await response.text());
  };
  const inspect = async (query: unknown) => fixture.call("inspect_session", { ...ref, expected_head: (await read()).head, query });
  const fact = async (entity_id: string, field: string) =>
    z.object({ fact: FactSelection }).parse(await inspect({ kind: "fact", entity_id, field })).fact;
  const knownHolder = async (item: string, holder: string) => {
    const selected = await fact(item, "inventory:holder");
    assert.equal(selected.status, "PRESENT");
    assert.equal(selected.fact.value, holder);
  };
  const editPolicy = async (id: string, text: string, entry: unknown) =>
    commitFixtureEdit(fixture, (await read()).head, "request:demo-" + id, "amendment", text, entry);
  const editRoom = async (id: string, room: string, value: string, publish = true) =>
    commitFixtureEdit(fixture, (await read()).head, "request:demo-" + id, "assignment", "Describe the room as " + value,
      { kind: "assignment", entity_id: room, field: "world:description", value }, publish);

  const roomAction = {
    kind: "bridge.generate", anchor_id: vault.extension_anchor, label: "Listening Alcove", description: "Its walls carry echoes.",
  };
  await refuse("wrong-anchor", { ...roomAction, anchor_id: "anchor:other" }, "CAPABILITY_MISSING");
  for (const omitted of permits.slice(0, 4)) {
    const atVault = image();
    const { policy } = atVault.snapshot;
    const denied = previewPolicy({ ...atVault.snapshot, extension_anchor: bridgeContext(atVault),
      policy: { ...policy, policy_amendment: { ...policy.policy_amendment,
        generation_rules: policy.policy_amendment.generation_rules.filter(({ id }) => id !== omitted.id),
      } },
    }, { ...atVault.snapshot.head, version, request_id: "request:demo-no-allowance", mode: "PLAY",
      operations: [roomAction], declared_effects: [], amendment: null });
    assert.ok(!denied.ok, omitted.id);
    assert.equal(denied.error.status, "POLICY_CONFLICT");
  }
  const atVault = image();
  const excess = previewPolicy({ ...atVault.snapshot, extension_anchor: bridgeContext(atVault) }, {
    ...atVault.snapshot.head, version, request_id: "request:demo-extra-effect", mode: "PLAY", operations: [roomAction],
    declared_effects: [{ entity_id: "native:object-34", field: "progression:locked", change: "write" }], amendment: null,
  });
  assert.ok(!excess.ok);
  assert.equal(excess.error.status, "VALIDATION_FAILED");
  const { commit, visible: generated } = await playAction("room", roomAction);
  assert.equal(generated.bridge?.transition, "bridge.generate");
  assert.equal(generated.bridge?.scene.owner, "native");
  assert.equal(generated.time_cost, 0);
  assert.ok(generated.grounded_claims?.some(({ claim }) => claim.kind === "overlay.create" && claim.label === roomAction.label));
  assert.deepEqual((await read()).clocks, vault.clocks);
  assert.deepEqual(receipt.parse(await fixture.call("commit_turn", commit)).receipt, generated);
  const alteredRoom = { ...commit, action: { ...roomAction, label: "Different room" } };
  assert.equal(outcome.parse(await fixture.call("commit_turn", alteredRoom)).status, "VALIDATION_FAILED");
  assert.equal(outcome.parse(await fixture.call("commit_turn", commit, "other")).status, "VALIDATION_FAILED");
  assert.equal(image().checkpoint.native_state.payload_sha256, frozenDigest);
  const room = generated.bridge?.scene.room_id;
  assert.ok(room);
  const enter = { kind: "bridge.enter", anchor_id: vault.extension_anchor, room_id: room };
  const leave = { kind: "bridge.return", anchor_id: vault.extension_anchor };
  const character = (label: string, description: string) => ({ kind: "overlay.generate", entity: { kind: "character", label, description } });
  await refuse("generate-outside", character("Keeper", "A careful archivist."), "CAPABILITY_MISSING");
  const entered = await playAction("enter", enter);
  assert.equal(entered.visible.time_cost, 0);
  assert.equal((await read()).native?.projection, null);
  const insideBeforeInspection = image();
  assert.ok(!(await read()).operations.includes("native.inspect"));
  assert.ok(!(await read()).retrieval?.capability_ids.includes("capability:fixture-visible-object-inspection"));
  assert.equal(outcome.parse(await inspect({ kind: "native_objects" })).status, "CAPABILITY_MISSING");
  await mode("/edit");
  assert.equal(outcome.parse(await inspect({ kind: "native_objects" })).status, "CAPABILITY_MISSING");
  await mode("/play");
  assert.deepEqual(image(), insideBeforeInspection);
  assert.ok((await read()).operations.includes("overlay.generate"));
  assert.ok((await read()).operations.includes("overlay.inventory"));
  await playAction("keeper", character("Keeper", "A careful archivist."));
  const npc = (await read()).overlay_entities?.find(({ label }) => label === "Keeper")?.id;
  assert.ok(npc);
  const description = await fact(npc, "world:description");
  assert.equal(description.status, "PRESENT");
  assert.equal(description.fact.value, "A careful archivist.");
  const keepsake = { kind: "overlay.generate", entity: { kind: "item", label: "Echo token", holder_id: npc } };
  await playAction("token", keepsake);
  const item = (await read()).overlay_entities?.find(({ label }) => label === "Echo token")?.id;
  assert.ok(item);
  await knownHolder(item, npc);
  const inventory = (operation: string) => ({ kind: "overlay.inventory", operation, item_id: item });
  await refuse("take-npc-token", inventory("take"), "NEEDS_CLARIFICATION");
  const speechText = "We are old friends.";
  const topic = "topic:old-friends";
  const rule = { version, id: "behavior:demo-gossip", owner: npc, when: { kind: "speech" },
    conditions: [{ kind: "speech.equals", text: speechText }, { kind: "topic.unknown", topic }, { kind: "offer.eligible", item }],
    effects: [{ kind: "belief.record", topic }, { kind: "offer.create", item }],
  };
  assert.equal((await playAction("rule", { kind: "rule.install", mode: "PLAY", rule })).visible.time_cost, 0);
  const spoken = await playAction("speech", { kind: "overlay.speech", text: speechText });
  assert.equal(spoken.visible.time_cost, 1);
  assert.equal(spoken.visible.event_ids.length, 3);
  const offer = (await read()).pending_offers?.[0];
  assert.ok(offer);
  assert.equal(offer.item, item);
  await knownHolder(item, npc);
  await playAction("accept", { kind: "offer.accept", offer_id: offer.id });
  await knownHolder(item, "remix:player");
  await playAction("late-character", character("Courier", "A late-arriving visitor."));
  const late = (await read()).overlay_entities?.find(({ label }) => label === "Courier")?.id;
  assert.ok(late);
  assert.equal((await fact(npc, "relationship:remix:player")).status, "UNRESOLVED");

  await mode("/edit");
  const knowledge = async (actor_id: string) =>
    z.object({ memories: z.array(ContextMemory) }).parse(await inspect({ kind: "knowledge", actor_id })).memories;
  const witnessed = await knowledge(npc);
  assert.ok(witnessed.some((entry) => entry.kind === "belief" && entry.actor_id === npc && entry.topic === topic));
  assert.ok(witnessed.some((entry) => entry.kind === "speech" && entry.text === speechText));
  assert.deepEqual(await knowledge(late), []);
  await mode("/play");

  const saved = await read();
  const savedImage = image();
  const save_id = await saveCombined(fixture, saved.head, "request:demo-save");
  await playAction("first-drop", inventory("drop"));
  await knownHolder(item, room);
  await refuse("forged-grant", inventory("grant"), "NEEDS_APPROVAL");
  await mode("/edit");
  const grant = await request("grant", inventory("grant"));
  const fixedGrant = await stage(grant);
  const grantReview = await fixture.get("/candidate?id=" + fixedGrant.candidate_id);
  assert.equal(grantReview.status, 200);
  const grantDiff = await grantReview.text();
  for (const text of [item, room, "remix:player", "inventory.transfer"]) assert.ok(grantDiff.includes(text), text);
  assert.equal(outcome.parse(await fixture.call("commit_turn", { ...grant, ...fixedGrant })).status, "NEEDS_APPROVAL");
  await fixture.approve(fixedGrant);
  const grantCommit = { ...grant, ...fixedGrant };
  const granted = receipt.parse(await fixture.call("commit_turn", grantCommit)).receipt;
  assert.equal(granted.time_cost, 0);
  assert.deepEqual(receipt.parse(await fixture.call("commit_turn", grantCommit)).receipt, granted);
  await knownHolder(item, "remix:player");
  await mode("/play");
  await playAction("drop-once", inventory("drop"));
  await knownHolder(item, room);
  assert.equal(image().checkpoint.clocks.native, vault.clocks?.native);
  await playAction("take-back", inventory("take"));
  await mode("/edit");
  await editPolicy("retain-item", "Keep the Echo token in my possession.", {
    kind: "invariant", id: "rule:demo-possession", protected: true,
    scope: { origins: ["remix"], domains: ["inventory"], entity_ids: [item], region_ids: [] },
    guard: { id: "inventory.possession", enforcement: "structural", parameters: { item, holder: "remix:player" } },
  });
  await mode("/play");
  await refuse("protected-drop", inventory("drop"), "POLICY_CONFLICT");
  const describe = (id: string, entity_ids: string[], field = "world:description") => ({
    ...protection(id, field), scope: { origins: ["remix"], domains: ["presentation"], entity_ids, region_ids: [] },
  });
  await editPolicy("protect-descriptions", "Protect the room and keeper descriptions.", describe("rule:demo-protected", [room, npc]));
  const rewrite = "Replace all descriptions.";
  const broad = await fixture.record((await read()).head, "request:demo-broad", "assignment", rewrite);
  const replacement = { kind: "assignment", entity_id: room, field: "world:description", value: "A different room." };
  const recordedAction = { ...broad.action, interpretation: { version, context_digest: broad.compiler.context_digest,
    clauses: [clause(rewrite, broad.compiler.source_id, "rewrite", rewrite, [replacement, { ...replacement, entity_id: npc }])] } };
  assert.equal(outcome.parse(await fixture.call("prepare_turn", { version, target: broad.target, action: recordedAction })).status,
    "POLICY_CONFLICT");
  await refuse("shortcut", { ...enter, room_id: "remix:bypass" }, "CAPABILITY_MISSING");
  await editPolicy("replace-protection", "Allow room descriptions to change, protect its private notes, and keep the keeper description protected.", {
    kind: "supersession", old_rule_id: "rule:demo-protected",
    replacement: describe("rule:demo-room-private-note", [room], "world:private_note"),
    retained: [describe("rule:demo-keeper-retained", [npc])],
  });
  const amended = image().snapshot.policy.policy_amendment.invariants;
  assert.ok(!amended.some(({ id }) => id === "rule:demo-protected"));
  for (const id of ["rule:demo-room-private-note", "rule:demo-keeper-retained"]) {
    assert.deepEqual(amended.find((entry) => entry.id === id)?.supersedes, ["rule:demo-protected"]);
  }
  const described = "The walls answer only in whispers.";
  await editRoom("update-description", room, described);
  await editPolicy("disable-items", "Allow no more generated items.", {
    ...permits[5], id: "rule:demo-stop-items", decision: "deny",
  });
  await mode("/play");
  await refuse("new-item-disabled", { ...keepsake, entity: { ...keepsake.entity, label: "New token" } }, "POLICY_CONFLICT");
  await knownHolder(item, "remix:player");

  const beforeClaim = image();
  const checked = z.object({ narration: NarrationCheck }).parse(await inspect({ kind: "narration",
    generation_id: spoken.visible.generation_id, request_id: spoken.visible.request_id,
    claims: [{ evidence_id: null, claim: { kind: "overlay.connect", connection: "remix:invented", from: room, to: "remix:elsewhere" } }],
  })).narration;
  assert.equal(checked.status, "FALLBACK");
  assert.deepEqual(checked.defects, [{ index: 0, code: "UNSUPPORTED_CLAIM" }]);
  assert.deepEqual(image(), beforeClaim);
  const left = await playAction("leave", leave);
  assert.equal(left.visible.time_cost, 0);
  assert.equal(left.visible.bridge?.scene.capsule_id, entered.visible.bridge?.scene.capsule_id);
  assert.deepEqual(image().native, frozen);
  await playAction("revisit", enter);
  const visited = await read();
  assert.deepEqual(visited.overlay_entities, saved.overlay_entities);
  assert.ok(visited.facts.some(({ entity_id, value }) => entity_id === room && value === described));
  await knownHolder(item, "remix:player");
  const portableImage = image();
  const portableSave = await saveCombined(fixture, visited.head, "request:demo-portable-save");
  await mode("/edit");
  assert.deepEqual(await knowledge(npc), witnessed);
  const abandoned = await editRoom("abandoned-edit", room, "This should never be published.", false);
  const inventedCandidate = { ...abandoned, candidate_id: "candidate:" + randomUUID() };
  assert.equal(outcome.parse(await fixture.call("commit_turn", inventedCandidate)).status, "VALIDATION_FAILED");
  const restoreArgs = { version, target: { ...(await read()).head, request_id: "request:demo-restore" }, save_id };
  await reviewRestore(fixture, restoreArgs);
  assert.equal(outcome.parse(await fixture.call("restore_session", restoreArgs)).status, "RESTORED");
  const restored = await read();
  assert.notEqual(restored.head.generation_id, saved.head.generation_id);
  assert.deepEqual(restored.restored_from, saved.head);
  assert.equal(restored.mode, "PLAY");
  assert.deepEqual(restored.facts, saved.facts);
  assert.deepEqual(restored.clocks, saved.clocks);
  assert.deepEqual(image().snapshot.policy, savedImage.snapshot.policy);
  assert.deepEqual(image().snapshot.world, savedImage.snapshot.world);
  assert.deepEqual(image().native, savedImage.native);
  assert.equal(outcome.parse(await fixture.call("commit_turn", abandoned)).status, "STALE_REVISION");
  await playAction("new-branch-item", { ...keepsake, entity: { ...keepsake.entity, label: "New token", holder_id: room } });
  assert.ok((await read()).overlay_entities?.some(({ label }) => label === "New token"));

  await playAction("return-to-native", leave);
  const reference = restore(nativePayload.parse(frozen).checkpoint, storyBytes());
  const expected = send(reference, { kind: "line", text: "roll" });
  const resumed = await native("resume-roll", "roll");
  assert.deepEqual(resumed.visible.native_output, [expected.delta]);
  assert.deepEqual(nativePayload.parse(image().native).checkpoint, capture(reference));
  await native("menu", "menu");
  const menu = await read();
  assert.equal(menu.pending_input, "character");
  const menuSave = await saveCombined(fixture, menu.head, "request:demo-menu-save");
  const characterInput = { kind: "character" as const, value: "a" };
  const continued = await commitFixtureInput(fixture, menu.head, "request:demo-char-first", characterInput);
  const menuRestore = { version, target: { ...(await read()).head, request_id: "request:demo-menu-restore" }, save_id: menuSave };
  await reviewRestore(fixture, menuRestore);
  assert.equal(outcome.parse(await fixture.call("restore_session", menuRestore)).status, "RESTORED");
  assert.equal((await read()).pending_input, "character");
  const repeated = await commitFixtureInput(fixture, (await read()).head, "request:demo-char-repeat", characterInput);
  assert.deepEqual(receipt.parse(repeated.result).receipt.native_output, receipt.parse(continued.result).receipt.native_output);

  const destinationDir = mkdtempSync(join(tmpdir(), "zirp-integrated-portable-"));
  const destination = await harness(destinationDir, true, undefined, "native-z5", Date.now, true);
  t.after(async () => {
    await destination.close();
    rmSync(destinationDir, { recursive: true, force: true });
  });
  const selection = { session_id: ref.session_id, branch_id: ref.branch_id, save_id: portableSave };
  const exportReview = await fixture.post("/private-export-review", selection);
  assert.equal(exportReview.status, 200);
  const download = /download:[0-9a-f-]{36}/u.exec(await exportReview.text())?.[0];
  assert.ok(download);
  const exported = await fixture.post("/private-export", { ...selection, download });
  assert.equal(exported.status, 200);
  const packageBytes = Buffer.from(await exported.arrayBuffer());
  const importedStory = await destination.upload("/private-story", storyBytes(), "owner", { "x-upload-purpose": "combined" });
  assert.equal(importedStory.status, 200, await importedStory.clone().text());
  const { value: handle } = z.object({ ok: z.literal(true), value: z.string() }).parse(await importedStory.json());
  const imported = await destination.upload("/private-import", packageBytes, "owner", {
    "x-story-handle": handle, "x-import-request": randomUUID(),
  });
  assert.equal(imported.status, 200, await imported.clone().text());
  const { value } = z.object({ ok: z.literal(true), value: importedSession }).parse(await imported.json());
  assert.notEqual(value.head.session_id, saved.head.session_id);
  assert.notEqual(value.head.generation_id, saved.head.generation_id);
  const relocated = publishedImage(join(destinationDir, "fixture.sqlite"));
  assert.deepEqual(relocated.native, portableImage.native);
  assert.deepEqual(relocated.snapshot.world, portableImage.snapshot.world);
  assert.deepEqual(relocated.snapshot.policy, portableImage.snapshot.policy);
  assert.deepEqual(relocated.checkpoint.clocks, portableImage.checkpoint.clocks);

  const transferKey = Buffer.alloc(32, 42);
  const priorWorkerArchive = decodePortable(packageBytes, owner, transferKey);
  assert.ok(priorWorkerArchive);
  for (const entry of priorWorkerArchive) entry.image.checkpoint.adapter_build = priorWorkerTransportAdapter;
  const priorWorkerPackage = encodePortable(priorWorkerArchive, transferKey);
  assert.ok(priorWorkerPackage);
  const decodedPriorWorker = decodePortable(priorWorkerPackage, owner, transferKey);
  assert.ok(decodedPriorWorker, "The earlier adapter can retain its signed bridge history.");
  assert.equal(canonicalDigest(decodedPriorWorker), canonicalDigest(priorWorkerArchive));
  const priorWorkerUpload = take(destination.service.uploadPrivateStory(owner, "combined", storyBytes()));
  const priorWorker = take(await destination.service.importPrivateSession(
    owner, priorWorkerUpload, "request:demo-prior-worker-import", priorWorkerPackage));
  const priorRef = { version, session_id: priorWorker.head.session_id, branch_id: priorWorker.head.branch_id };
  const priorRead = async () => context.parse(await destination.call("get_turn_context", priorRef)).context;
  const priorSave = await saveCombined(destination, (await priorRead()).head, "request:demo-prior-worker-save");
  const priorReturn = { version, target: { ...(await priorRead()).head, request_id: "request:demo-prior-worker-return" }, action: leave };
  const priorPrepared = prepared.parse(await destination.call("prepare_turn", priorReturn));
  const returnResult = await destination.call("commit_turn", { ...priorReturn, ...priorPrepared });
  assert.equal(receipt.parse(returnResult).receipt.time_cost, 0);
  assert.deepEqual(await destination.call("commit_turn", { ...priorReturn, ...priorPrepared }), returnResult);
  const priorRoll = await commitFixtureInput(destination, (await priorRead()).head, "request:demo-prior-worker-roll", { kind: "line", text: "roll" });
  assert.deepEqual(receipt.parse(priorRoll.result).receipt.native_output, [expected.delta]);
  const priorRestore = { version, target: { ...(await priorRead()).head, request_id: "request:demo-prior-worker-restore" }, save_id: priorSave };
  await reviewRestore(destination, priorRestore);
  assert.equal(outcome.parse(await destination.call("restore_session", priorRestore)).status, "RESTORED");
  const restoredPriorWorker = publishedImage(join(destinationDir, "fixture.sqlite"), { ...priorRef, owner_id: owner });
  assert.equal(restoredPriorWorker.checkpoint.adapter_build, priorWorkerTransportAdapter);
  assert.deepEqual(restoredPriorWorker.native, portableImage.native);
  assert.deepEqual(restoredPriorWorker.snapshot.world, portableImage.snapshot.world);

  const otherStory = readFileSync(new URL("../../tests/fixtures/zmachine/heidi/Heidi.z5", import.meta.url));
  const otherUpload = await destination.upload("/private-story", otherStory, "owner", { "x-upload-purpose": "open" });
  assert.equal(otherUpload.status, 200);
  const { value: otherLaunch } = z.object({ ok: z.literal(true), value: z.string() }).parse(await otherUpload.json());
  const otherDraft = await destination.open(otherLaunch);
  const otherRef = await activateFixture(destination, otherDraft);
  const otherView = context.parse(await destination.call("get_turn_context", otherRef)).context;
  assert.equal(otherView.story_sha256, heidiStory);
  assert.ok(!otherView.operations.includes("bridge.generate"));
  const wrongStory = { version, target: { ...otherView.head, request_id: "request:demo-wrong-story" }, action: roomAction };
  assert.equal(outcome.parse(await destination.call("prepare_turn", wrongStory)).status, "CAPABILITY_MISSING");

  const secondRef = await activateFixture(fixture);
  const readSecond = async () => context.parse(await fixture.call("get_turn_context", secondRef)).context;
  const originalSession = await read();
  const secondSession = await readSecond();
  assert.notEqual(secondSession.head.session_id, originalSession.head.session_id);
  const crossSession = { ...commit, target: { ...secondSession.head, request_id: commit.target.request_id } };
  assert.equal(outcome.parse(await fixture.call("commit_turn", crossSession)).status, "VALIDATION_FAILED");
  assert.deepEqual(await read(), originalSession);
  assert.deepEqual(await readSecond(), secondSession);

  const body = readFileSync(tracePath, "utf8");
  assert.doesNotMatch(body, /https?:\/\/|Bearer|fixture=owner|csrf-owner/u);
  for (const secret of [launch, grant.target.session_id, grant.target.generation_id, fixedGrant.candidate_id, save_id]) {
    assert.ok(!body.includes(secret));
  }
  const traceSchema = z.object({ tool: z.string(), sequence: z.int().positive(), elapsed_ms: z.int().nonnegative(),
    arguments: z.object({
      target: z.object({ request_id: z.string(), generation_id: z.string(), expected_revision: z.int().nonnegative() }).optional(),
      action: z.object({ kind: z.string() }).optional(),
    }),
    result: z.object({ status: z.string(),
      receipt: z.object({ request_id: z.string(), in_fiction_result: z.string(), time_cost: z.int().nonnegative() }).optional(),
    }) });
  const rows = body.trim().split("\n").map((line) => traceSchema.parse(JSON.parse(line)));
  assert.deepEqual(rows.map(({ sequence }) => sequence), rows.map((_, index) => index + 1));
  const requests = rows.filter(({ tool, result }) => tool === "commit_turn" && result.receipt !== undefined);
  assert.ok(requests.length > 20);
  assert.ok(requests.every(({ arguments: args, result }) => args.target?.request_id === result.receipt?.request_id));
  t.diagnostic(JSON.stringify({ story: savedImage.checkpoint.story_sha256, policy: canonicalDigest(savedImage.snapshot.policy),
    runtime: savedImage.checkpoint.runtime_build, adapter: savedImage.checkpoint.adapter_build, mcp_calls: rows.length,
    clocks_at_pedestal: vault.clocks, saved_clocks: saved.clocks }));
  if (process.env.ZIRP_PRINT_DEMO_EVIDENCE === "1") {
    const bridgeActions = new Set(["bridge.generate", "bridge.enter", "bridge.return"]);
    const excerpts = rows.filter(({ arguments: args, result, tool }) =>
      tool === "commit_turn" && (bridgeActions.has(args.action?.kind ?? "") ||
        result.receipt?.in_fiction_result === "failure" || result.status === "STALE_REVISION") ||
      tool === "restore_session" && result.status === "RESTORED");
    for (const entry of excerpts) t.diagnostic(JSON.stringify(entry));
  }
});

void test("#25 crosses the pedestal with a frozen native checkpoint and an authored room", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-pedestal-"));
  const database = join(directory, "fixture.sqlite");
  let fault: FaultPoint | undefined;
  const injected = (point: FaultPoint) => {
    if (point === fault) {
      fault = undefined;
      throw new Error("Injected interruption at " + point);
    }
  };
  let fixture = await harness(directory, true, injected, "native-z5", Date.now, true);
  t.after(async () => {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const story = storyBytes();
  const launch = take(fixture.service.uploadPrivateStory(owner, "open", story));
  const ref = await activateFixture(fixture, await fixture.open(launch));
  const read = async () => context.parse(await fixture.call("get_turn_context", ref)).context;
  const image = () => publishedImage(database);
  let sequence = 0;
  const args = async (action: unknown, head?: Context["head"]) => ({
    version, target: { ...(head ?? (await read()).head), request_id: "request:pedestal-" + ++sequence }, action,
  });
  const stage = async (request: Awaited<ReturnType<typeof args>>) => {
    const result = await fixture.call("prepare_turn", request);
    assert.equal(outcome.parse(result).status, "PREPARED", JSON.stringify(result));
    return prepared.parse(result);
  };
  const commit = async (request: Awaited<ReturnType<typeof args>>, candidate?: z.infer<typeof prepared>) =>
    receipt.parse(await fixture.call("commit_turn", { ...request, ...(candidate ?? await stage(request)) })).receipt;
  const reject = async (action: unknown, status = "CAPABILITY_MISSING") => {
    const original = image();
    const result = await fixture.call("prepare_turn", await args(action));
    assert.equal(outcome.parse(result).status, status);
    assert.deepEqual(image(), original);
    return result;
  };
  const line = (text: string) => ({ kind: "play", input: { kind: "line", text } });
  const anchor_id = "anchor:fixture-pedestal";
  const authorAction = { kind: "bridge.author", anchor_id, label: "Listening Alcove", description: "Its walls carry echoes." };
  for (const command of ["take brass key", "north"]) {
    assert.equal((await commit(await args(line(command)))).in_fiction_result, "success", command);
  }
  await reject({ kind: "bridge.enter", anchor_id, room_id: "remix:unregistered" });
  assert.equal((await commit(await args(line("north")))).in_fiction_result, "failure");
  for (const command of ["unlock vault door with brass key", "open vault door", "north"]) {
    assert.equal((await commit(await args(line(command)))).in_fiction_result, "success", command);
  }
  const atAnchor = await read();
  assert.equal(atAnchor.native?.projection?.room.name, "Records Vault");
  assert.equal(atAnchor.extension_anchor, anchor_id);
  await reject({ kind: "bridge.enter", anchor_id, room_id: "remix:unregistered" });
  const unregistered = await saveCombined(fixture, atAnchor.head, "request:before-bridge");
  const unplaced = image();
  const authorPreview = await args(authorAction);
  for (const [entity, domain] of [["native:object-29", "topology"], ["native:object-34", "progression"]] as const) {
    const { policy } = unplaced.snapshot;
    const blocked = previewPolicy({ ...unplaced.snapshot, mode: "EDITOR", extension_anchor: bridgeContext(unplaced),
      policy: { ...policy, policy_amendment: { ...policy.policy_amendment,
        generation_rules: [...policy.policy_amendment.generation_rules, {
          id: "rule:keep-native-boundary", action: "generate.connection", triggers: ["player_attempt"], decision: "deny",
          source: { source_id: policy.sources[0]!.id, start: 0, end: 1 }, supersedes: [],
          scope: { entity_ids: [entity], origins: ["native"], domains: [domain], region_ids: [] },
        }],
      } },
    }, { ...unplaced.snapshot.head, version, request_id: authorPreview.target.request_id, mode: "EDITOR",
      operations: [authorAction], declared_effects: [], amendment: null });
    assert.ok(!blocked.ok, "Connection policy must cover " + entity);
    assert.equal(blocked.error.status, "POLICY_CONFLICT");
  }
  await commitFixtureEdit(fixture, atAnchor.head, "request:protect-vault-passage", "amendment",
    "Deny new generated connections that involve the vault door.", {
      kind: "permission", id: "rule:protect-vault-passage", action: "generate.connection", triggers: ["player_attempt"], decision: "deny",
      scope: { entity_ids: ["native:object-34"], origins: ["native"], domains: ["progression"], region_ids: [] },
    });
  const protectedAuthor = await args(authorAction);
  const switchForPreview = await fixture.post("/fixture-mode", { ...protectedAuthor.target, command: "/edit" });
  assert.equal(switchForPreview.status, 200, await switchForPreview.text());
  const deniedPassage = z.object({ why: ReadExplanation }).parse(await reject(authorAction, "POLICY_CONFLICT")).why;
  assert.deepEqual(deniedPassage.rule_ids, ["rule:" + canonicalDigest(["rule", "rule:protect-vault-passage"])]);
  assert.equal(deniedPassage.code, "matching_deny");
  const clearProtection = { version, target: { ...(await read()).head, request_id: "request:restore-before-protection" }, save_id: unregistered };
  await reviewRestore(fixture, clearProtection);
  assert.equal(outcome.parse(await fixture.call("restore_session", clearProtection)).status, "RESTORED");
  const author = await args(authorAction);
  await reject(authorAction, "NEEDS_APPROVAL");
  const switched = await fixture.post("/fixture-mode", { ...author.target, command: "/edit" });
  assert.equal(switched.status, 200, await switched.text());
  const draft = await stage(author);
  const approvalPage = await fixture.get("/candidate?id=" + draft.candidate_id);
  const approvalText = await approvalPage.text();
  assert.equal(approvalPage.status, 200);
  assert.match(approvalText, /Listening Alcove/u);
  assert.match(approvalText, /Its walls carry echoes/u);
  assert.match(approvalText, /remix:pedestal-passage/u);
  assert.equal(outcome.parse(await fixture.call("commit_turn", { ...author, ...draft })).status, "NEEDS_APPROVAL");
  const conflictView = z.object({ status: z.literal("VALIDATION_FAILED"), subtype: z.literal("IDEMPOTENCY_CONFLICT") });
  conflictView.parse(await fixture.call("prepare_turn", { ...author, action: { ...authorAction, label: "Different room" } }));
  conflictView.parse(await fixture.call("commit_turn", { ...author, ...draft, action: { ...authorAction, label: "Different room" } }));
  await fixture.approve(draft);
  assert.equal((await commit(author, draft)).time_cost, 0);
  const world = image().snapshot.world;
  const room = world?.entities.find(({ label }) => label === "Listening Alcove");
  assert.ok(room);
  const enterAction = { kind: "bridge.enter", anchor_id, room_id: room.id };
  const playMode = await fixture.post("/fixture-mode", { ...(await args(enterAction)).target, command: "/play" });
  assert.equal(playMode.status, 200, await playMode.text());
  const replacement = await args({ ...authorAction, label: "Second room" });
  const secondEdit = await fixture.post("/fixture-mode", { ...replacement.target, command: "/edit" });
  assert.equal(secondEdit.status, 200, await secondEdit.text());
  assert.equal(outcome.parse(await fixture.call("prepare_turn", replacement)).status, "CAPABILITY_MISSING");
  const resumePlay = await fixture.post("/fixture-mode", { ...(await args(enterAction)).target, command: "/play" });
  assert.equal(resumePlay.status, 200, await resumePlay.text());
  await reject({ ...enterAction, anchor_id: "anchor:other" });
  await reject({ ...enterAction, room_id: "remix:unregistered" });
  await commit(await args(line("menu")));
  assert.equal((await read()).pending_input, "character");
  await reject(enterAction);
  await commit(await args({ kind: "play", input: { kind: "character", value: "q" } }));
  const before = image();
  assert.ok(atPedestal(before));
  for (const mismatch of [{ story_sha256: heidiStory }, { adapter_build: "0".repeat(64) }, { runtime_build: "0".repeat(64) },
    { native_state: { ...before.checkpoint.native_state, pending_input: { kind: "halted" as const } } }]) {
    assert.equal(atPedestal({ ...before, checkpoint: { ...before.checkpoint, ...mismatch } }), false);
  }
  const enter = await args(enterAction);
  const crossing = await stage(enter);
  const rival = await args(enterAction, enter.target);
  const rivalStage = await stage(rival);
  fault = "before_commit";
  assert.equal(outcome.parse(await fixture.call("commit_turn", { ...enter, ...crossing })).status, "ABORTED");
  assert.deepEqual(image(), before);
  const races = await Promise.all([fixture.call("commit_turn", { ...enter, ...crossing }),
    fixture.call("commit_turn", { ...rival, ...rivalStage })]);
  assert.deepEqual(races.map((result) => outcome.parse(result).status).sort(), ["COMMITTED", "STALE_REVISION"]);
  const winner = outcome.parse(races[0]).status === "COMMITTED" ? [enter, crossing] as const : [rival, rivalStage] as const;
  const entered = receipt.parse(races.find((result) => outcome.parse(result).status === "COMMITTED")).receipt;
  assert.equal(entered.time_cost, 0);
  assert.equal(entered.bridge?.transition, "bridge.enter");
  assert.equal(entered.bridge.scene.owner, "remix");
  assert.deepEqual(await commit(...winner), entered);
  const paused = await read();
  assert.deepEqual(paused.clocks, { native: before.checkpoint.clocks.native, overlay: 0 });
  assert.equal(paused.pending_input, null);
  assert.equal(paused.bridge?.native_pending, "line");
  assert.equal(paused.native?.projection, null);
  assert.deepEqual(paused.retrieval?.scene, { id: room.id, owner: "remix" });
  assert.ok(paused.retrieval?.facts.every(({ entity_id }) => entity_id.startsWith("remix:")));
  assert.ok(paused.operations.includes("overlay.speech"));
  assert.ok(!paused.operations.includes("play") && !paused.operations.includes("rule.install"));
  assert.deepEqual(image().native, before.native);
  const pausedInput = z.object({ why: ReadExplanation }).parse(await reject(line("look"))).why;
  assert.deepEqual(pausedInput, { code: "native_paused", rule_ids: [], capability_ids: ["capability:z5-line"], evidence_ids: [] });
  await reject(line("take Listening Alcove"));
  await reject({ kind: "mixed" }, "NEEDS_CLARIFICATION");
  const raw = await args(line("generate a shortcut"));
  const envelope = { ...raw.target, owner_id: owner, version, intent: "play", input: { kind: "line", text: "test operation" } };
  const access = { owner_id: owner, session_id: raw.target.session_id, branch_id: raw.target.branch_id };
  const beforeRejections = image();
  for (const operation of [
    { kind: "overlay.connect", connection: "remix:shortcut", from: room.id, to: "native:object-29" },
    { kind: "overlay.connect", connection: "remix:shortcut", from: "native:object-29", to: room.id },
    { kind: "inventory.transfer", item: "native:object-30", from: "native:object-21", to: "remix:player" },
    { kind: "inventory.transfer", item: "remix:unregistered-item", from: "remix:player", to: "native:object-21" },
  ]) {
    const result = fixture.service.prepareTurn(access, envelope,
      { ...raw.target, owner_id: owner, version, mode: "PLAY", operations: [operation], declared_effects: [], amendment: null });
    assert.ok(!result.ok);
    assert.equal(result.error.status, "CAPABILITY_MISSING");
  }
  assert.deepEqual(image(), beforeRejections);
  await t.test("raw paused native input and additional connections fail before staging", async () => {
    const attempts = [
      { input: { kind: "line", text: "look" }, operation: { kind: "native.line", text: "look" } },
      { input: { kind: "line", text: "take stone panel" }, operation: { kind: "native.line", text: "take stone panel" } },
      { input: { kind: "character", value: "q" }, operation: { kind: "native.character", value: "q" } },
      { input: { kind: "line", text: "create a self-loop" },
        operation: { kind: "overlay.connect", connection: "remix:loop", from: room.id, to: room.id } },
    ];
    const statuses = [];
    for (const { input, operation } of attempts) {
      const request = await args({ kind: "play", input });
      const target = { ...request.target, owner_id: owner, version };
      const result = fixture.service.prepareTurn(access, { ...target, intent: "play", input },
        { ...target, mode: "PLAY", operations: [operation], declared_effects: [], amendment: null });
      statuses.push(result.ok ? result.value.kind : result.error.status);
    }
    assert.deepEqual(statuses, attempts.map(() => "CAPABILITY_MISSING"));
    assert.deepEqual(image(), beforeRejections);
  });
  const inspectionBefore = image();
  await fixture.call("inspect_session", { ...ref, query: { kind: "facts" } });
  assert.deepEqual(image(), inspectionBefore);
  assert.equal((await commit(await args({ kind: "overlay.speech", text: "Is anyone here?" }))).time_cost, 1);
  const described = "A quiet bench rests against the wall.";
  const descriptionBefore = image().checkpoint.clocks;
  await commitFixtureEdit(fixture, (await read()).head, "request:pedestal-description", "assignment", described,
    { kind: "assignment", entity_id: room.id, field: "world:description", value: described });
  assert.deepEqual(image().checkpoint.clocks, descriptionBefore);
  const inside = await read();
  const insideSave = await saveCombined(fixture, inside.head, "request:inside-pedestal");
  const download = take(fixture.service.authorizePrivateDownload(access, insideSave));
  const bytes = take(fixture.service.exportPrivateSession(access, insideSave, download));
  const key = Buffer.alloc(32, 42);
  const archive = decodePortable(bytes, owner, key);
  assert.ok(archive?.length);
  const tampered = structuredClone(archive);
  const final = tampered.at(-1)?.image.checkpoint.bridge;
  assert.equal(final?.owner, "remix");
  final.capsule.native_tick++;
  const invalidPackage = encodePortable(tampered, key);
  assert.ok(invalidPackage);
  assert.equal(decodePortable(invalidPackage, owner, key), undefined);
  const forgedClock = structuredClone(archive);
  const edited = forgedClock.at(-1);
  assert.ok(edited?.receipt?.bridge);
  assert.equal(edited.receipt.receipt.visibility, "owner");
  edited.image.checkpoint.clocks.overlay++;
  edited.image.snapshot.clock.overlay_turn++;
  edited.receipt.bridge.clocks.overlay++;
  edited.receipt.bridge.clocks.overlay_delta++;
  edited.receipt.receipt.time_cost++;
  const forgedClockPackage = encodePortable(forgedClock, key);
  assert.ok(forgedClockPackage);
  assert.equal(decodePortable(forgedClockPackage, owner, key) === undefined, true, "An Editor assignment cannot spend overlay time.");
  const destinationPath = mkdtempSync(join(tmpdir(), "zirp-pedestal-import-"));
  const destination = await harness(destinationPath, true, undefined, "native-z5", Date.now, true);
  t.after(async () => {
    await destination.close();
    rmSync(destinationPath, { recursive: true, force: true });
  });
  const upload = take(destination.service.uploadPrivateStory(owner, "combined", story));
  assert.equal((await destination.service.importPrivateSession(owner, upload, "request:bad-pedestal", invalidPackage)).ok, false);
  const imported = take(await destination.service.importPrivateSession(owner, upload, "request:import-pedestal", bytes));
  const destinationRef = { version, session_id: imported.head.session_id, branch_id: imported.head.branch_id };
  const importedContext = context.parse(await destination.call("get_turn_context", destinationRef)).context;
  assert.deepEqual(importedContext.bridge, inside.bridge);
  assert.notEqual(importedContext.head.generation_id, inside.head.generation_id);
  const returnAction = { kind: "bridge.return", anchor_id };
  const importedReturn = { version, action: returnAction, target: { ...importedContext.head, request_id: "request:imported-return" } };
  const importedStage = prepared.parse(await destination.call("prepare_turn", importedReturn));
  const bridgeExecutor = Object.getOwnPropertyDescriptor(destination.service, "executor")?.value as Required<Pick<TurnExecutor, "recreateNative">>;
  const originalRecreate = bridgeExecutor.recreateNative.bind(bridgeExecutor);
  let witnessedClaim = false;
  const recreateSpy = t.mock.method(bridgeExecutor, "recreateNative", async (...args: Parameters<typeof originalRecreate>) => {
    const [, , , claim] = args;
    assert.ok(claim);
    assert.deepEqual(claim.identity, { owner_id: owner, session_id: importedContext.head.session_id,
      branch_id: importedContext.head.branch_id, generation_id: importedContext.head.generation_id,
      request_id: importedReturn.target.request_id });
    assert.equal(claim.candidate_id, importedStage.candidate_id);
    const db = new DatabaseSync(join(destinationPath, "fixture.sqlite"), { readOnly: true });
    try {
      const active = db.prepare("SELECT claim FROM requests WHERE claim IS NOT NULL").all();
      assert.equal(active.length, 1);
      assert.equal(active[0]?.claim, claim.claim);
    } finally { db.close(); }
    witnessedClaim = true;
    return originalRecreate(...args);
  });
  try {
    assert.equal(receipt.parse(await destination.call("commit_turn", { ...importedReturn, ...importedStage })).receipt.time_cost, 0);
    assert.equal(witnessedClaim, true);
  } finally { recreateSpy.mock.restore(); }
  assert.deepEqual(publishedImage(join(destinationPath, "fixture.sqlite")).native, before.native);

  const leave = await args(returnAction);
  const returnStage = await stage(leave);
  fault = "after_commit";
  assert.equal(outcome.parse(await fixture.call("commit_turn", { ...leave, ...returnStage })).status, "ABORTED");
  await fixture.close();
  fixture = await harness(directory, true, injected, "native-z5", Date.now, true);
  const replayed = await commit(leave, returnStage);
  assert.equal(replayed.time_cost, 0);
  assert.equal(replayed.bridge?.transition, "bridge.return");
  assert.equal(replayed.bridge.scene.capsule_id, entered.bridge.scene.capsule_id);
  const returned = image();
  assert.deepEqual(returned.native, before.native);
  const resumed = await read();
  assert.deepEqual(resumed.clocks, { native: before.checkpoint.clocks.native, overlay: 1 });
  assert.deepEqual(resumed.retrieval?.scene, { id: atAnchor.native?.projection?.room.id, owner: "native" });
  assert.ok(resumed.retrieval?.facts.every(({ entity_id }) => entity_id !== room.id));
  await reject(line("take listening alcove"));
  await reject(returnAction);
  const outsideSave = await saveCombined(fixture, (await read()).head, "request:outside-pedestal");
  await commit(await args(enterAction));
  const revisited = await read();
  assert.equal(revisited.bridge?.room_id, room.id);
  assert.ok(revisited.facts.some((fact) => fact.entity_id === room.id && fact.value === described));
  await commit(await args(returnAction));
  const reference = restore(nativePayload.parse(before.native).checkpoint, storyBytes());
  const expected = send(reference, { kind: "line", text: "roll" });
  const rolled = await commit(await args(line("roll")));
  assert.equal(rolled.time_cost, 1);
  assert.deepEqual(rolled.native_output, [expected.delta]);
  assert.deepEqual(nativePayload.parse(image().native).checkpoint, capture(reference));
  await t.test("signed native-side history cannot edit the dormant extension", async () => {
    const save_id = await saveCombined(fixture, (await read()).head, "request:after-pedestal-roll");
    const download = take(fixture.service.authorizePrivateDownload(access, save_id));
    const bytes = take(fixture.service.exportPrivateSession(access, save_id, download));
    const history = decodePortable(bytes, owner, key);
    const last = history?.at(-1);
    assert.ok(history && last?.receipt);
    assert.equal(last.image.checkpoint.bridge?.owner, "native");
    assert.equal(last.events.length, 0);
    const world = last.image.snapshot.world;
    assert.ok(world);
    const description = world.facts.find((fact) => fact.subject === room.id && fact.field === "world:description" && fact.until === null);
    assert.ok(description);
    const revision = last.image.checkpoint.revision;
    const proposal = canonicalDigest("forged-inactive-edit");
    const event = { kind: "change" as const, mode: "PLAY" as const, revision, request: last.receipt.receipt.request_id,
      id: "world-event:" + proposal, subject: room.id, proposal };
    description.until = revision;
    world.events.push(event);
    world.facts.push({ ...description, from: revision, until: null, source: event.id,
      value: "A forged description.", evidence: "play_committed" });
    last.image.checkpoint.remix_state_ref = remixStateRef(last.image.snapshot.entities, world);
    last.events.push(event);
    last.receipt.receipt.event_ids = ["event:forged-inactive-edit"];
    const forged = encodePortable(history, key);
    assert.ok(forged);
    assert.equal(decodePortable(forged, owner, key) === undefined, true, "Native-side Play cannot change the dormant room.");
  });
  const pending = await args(line("roll"));
  const staleCandidate = await stage(pending);
  for (const [save_id, ownership] of [[insideSave, "remix"], [outsideSave, "native"], [unregistered, undefined]] as const) {
    const starting = await read();
    const restoreArgs = { version, target: { ...starting.head, request_id: "request:pedestal-restore-" + (ownership ?? "before") }, save_id };
    const review = await reviewRestore(fixture, restoreArgs);
    if (ownership === "remix") {
      const preview = await fixture.get("/fixture-restore?id=" + review.id);
      assert.match(await preview.text(), /Native line input remains paused at the pedestal/u);
    }
    assert.equal(outcome.parse(await fixture.call("restore_session", restoreArgs)).status, "RESTORED");
    const after = await read();
    assert.notEqual(after.head.generation_id, starting.head.generation_id);
    assert.equal(after.mode, "PLAY");
    assert.equal(after.bridge?.owner, ownership);
    assert.equal(after.pending_input, ownership === "remix" ? null : "line");
    assert.equal(after.clocks?.overlay, ownership ? 1 : 0);
    assert.deepEqual(image().native, ownership ? before.native : unplaced.native);
    if (ownership === "remix") {
      assert.deepEqual(after.bridge, inside.bridge);
      assert.ok(after.facts.some((fact) => fact.entity_id === room.id && fact.value === described));
    }
  }
  assert.equal(outcome.parse(await fixture.call("commit_turn", { ...pending, ...staleCandidate })).status, "STALE_REVISION");
  assert.ok((await read()).operations.includes("bridge.author"));
});

void test("combined restore through MCP creates a fresh Play generation and retains exact historical receipts", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-combined-"));
  const fixture = await harness(directory);
  try {
    const ref = await activateFixture(fixture);
    const read = async () => context.parse(await fixture.call("get_turn_context", ref)).context;
    const saved = await read();
    const mode = (head: Context["head"], command: "/edit" | "/play") =>
      fixture.post("/fixture-mode", { ...head, request_id: "request:mode", command });
    assert.equal((await mode(saved.head, "/edit")).status, 200);
    const editor = await read();
    assert.equal(editor.mode, "EDITOR");
    const save_id = await saveCombined(fixture, editor.head, "request:save");
    assert.deepEqual(await read(), editor);
    assert.equal((await mode(saved.head, "/play")).status, 200);
    const playArgs = { version, target: { ...saved.head, request_id: "request:later" },
      action: { kind: "play", input: { kind: "line", text: "look" } } };
    const playStage = prepared.parse(await fixture.call("prepare_turn", playArgs));
    const historical = await fixture.call("commit_turn", { ...playArgs, ...playStage });
    assert.equal(outcome.parse(historical).status, "COMMITTED");
    const later = await read();
    assert.equal((await mode(later.head, "/edit")).status, 200);
    const oldLease = take(fixture.service.browser.issueLease(owner, { owner_id: owner, ...later.head }, [endpoint], 300_000, 1));
    const source = await fixture.record(later.head, "request:recorded", "assignment", "Rename the room to Old Name.");
    const args = { version, target: { ...later.head, request_id: "request:rollback" }, save_id };
    const { id, digest } = await reviewRestore(fixture, args);
    const results = await Promise.all([fixture.call("restore_session", args), fixture.call("restore_session", args)]);
    assert.equal(outcome.parse(results[0]).status, "RESTORED");
    assert.deepEqual(results[0], results[1]);
    const restored = await read();
    assert.notEqual(restored.head.generation_id, later.head.generation_id);
    assert.equal(restored.head.expected_revision, later.head.expected_revision + 1);
    assert.equal(restored.head.expected_policy_revision, saved.head.expected_policy_revision);
    assert.equal(restored.mode, "PLAY");
    assert.deepEqual(restored.clocks, saved.clocks);
    assert.deepEqual(restored.facts, saved.facts);
    assert.equal(outcome.parse(await fixture.call("get_turn_context", {
      ...ref, source_ref: source.action.source_ref, request_id: source.target.request_id,
    })).status, "STALE_REVISION");
    assert.equal(outcome.parse(await fixture.call("prepare_turn", {
      version, target: { ...restored.head, request_id: source.target.request_id },
      action: { ...source.action, interpretation: { version, context_digest: source.compiler.context_digest,
        clauses: [clause(source.compiler.text, source.compiler.source_id, "old", source.compiler.text,
          [assignment(endpoint.field, "Old Name")])] } },
    })).status, "STALE_REVISION");
    assert.equal((await fixture.post("/fixture-restore", { id, digest })).status, 404);
    const history = inspection.parse(await fixture.call("inspect_session", { ...ref, query: { kind: "history" } }));
    assert.deepEqual(history.receipts.map((item) => item.request_id), ["request:initial"]);
    const exactHistory = await fixture.call("inspect_session", { ...ref, query: { kind: "receipt",
      generation_id: playArgs.target.generation_id, request_id: playArgs.target.request_id } });
    assert.equal(z.object({ receipt_on_active_lineage: z.boolean() }).parse(exactHistory).receipt_on_active_lineage, false);
    assert.deepEqual(inspection.parse(exactHistory).receipts, [receipt.parse(historical).receipt]);
    assert.deepEqual(await fixture.call("commit_turn", { ...playArgs, ...playStage }), historical);
    z.object({ subtype: z.literal("IDEMPOTENCY_CONFLICT") }).parse(await fixture.call("restore_session", {
      ...args, save_id: "save:00000000-0000-4000-8000-000000000000",
    }));
    assert.equal(outcome.parse(await fixture.call("prepare_turn", {
      ...playArgs, target: { ...playArgs.target, request_id: "request:stale" },
    })).status, "STALE_REVISION");
    assert.equal(outcome.parse(await fixture.call("prepare_turn", {
      ...playArgs, target: { ...restored.head, request_id: "request:later" },
    })).status, "PREPARED");
    assert.equal(outcome.parse(await fixture.call("save_session", {
      version, target: { ...restored.head, request_id: "request:reader" },
    }, "reader")).status, "INSUFFICIENT_SCOPE");

    // Leases are available to the internal coordinator API. Test the old lease against a fresh
    // candidate at the same policy revision, then prove that the candidate accepts a current lease.
    assert.equal((await mode(restored.head, "/edit")).status, 200);
    const head = { owner_id: owner, ...restored.head };
    assert.equal(head.expected_policy_revision, later.head.expected_policy_revision);
    const request = edit("request:fresh-editor");
    const envelope = { ...request.envelope, ...head };
    const proposal = { ...request.proposal, ...head };
    const candidate = take(fixture.service.prepareTurn(head, envelope, proposal));
    assert.equal(candidate.kind, "prepared");
    const candidate_id = candidate.handle.candidate_id;
    const permit = { candidate_id, diff_digest: candidate.diff_digest, source: "lease" as const, reference: oldLease };
    const failed = await fixture.service.commitTurn(head, envelope, candidate_id, permit);
    assert.equal(failed.ok, false);
    if (!failed.ok) assert.equal(failed.error.status, "NEEDS_APPROVAL");
    assert.equal((await read()).head.expected_revision, restored.head.expected_revision);
    const renewed = take(fixture.service.browser.issueLease(owner, head, [endpoint], 300_000, 1));
    const committed = take(await fixture.service.commitTurn(head, envelope, candidate_id, { ...permit, reference: renewed }));
    assert.equal(committed.receipt.status, "COMMITTED");
    const laterHistory = inspection.parse(await fixture.call("inspect_session", { ...ref, query: { kind: "history" } }));
    assert.deepEqual(laterHistory.receipts.map(({ request_id }) => request_id), ["request:fresh-editor", "request:initial"]);
    assert.deepEqual(laterHistory.receipts[0], fixture.service.viewFixtureReceipt(committed));
    assert.deepEqual(history.receipts[0]?.event_ids, []);
    assert.ok(laterHistory.receipts[1]?.event_ids.length);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("native combined line and character saves restore exact state and continue the pinned VM", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-combined-native-"));
  const path = join(directory, "fixture.sqlite");
  let loseResponse = false;
  let fixture = await harness(directory, true, (point) => {
    if (loseResponse && point === "after_commit") throw new Error("Lost native turn response.");
  }, "native-z5");
  try {
    const ref = await activateFixture(fixture);
    const read = async () => context.parse(await fixture.call("get_turn_context", ref)).context;
    const reference = openStory(storyBytes());
    reference.start();
    send(reference, { kind: "line", text: "seed 42" });

    const lineHead = await read();
    const lineImage = publishedImage(path);
    const lineSave = await saveCombined(fixture, lineHead.head, "request:line-save");
    for (const text of ["save", "RESTORE", "undo", " restart ", "/reset"]) {
      const denied = z.object({ status: z.literal("CAPABILITY_MISSING"), message: z.string() }).parse(
        await fixture.call("prepare_turn", { version, target: { ...lineHead.head, request_id: "request:bypass" },
          action: { kind: "play", input: { kind: "line", text } } }));
      assert.match(denied.message, /combined session tools/u);
      assert.deepEqual(publishedImage(path), lineImage);
    }

    const menu = { kind: "line", text: "menu" } as const;
    const opened = await commitFixtureInput(fixture, lineHead.head, "request:menu", menu);
    assert.deepEqual(receipt.parse(opened.result).receipt.native_output, [send(reference, menu).delta]);
    await commitFixtureEdit(fixture, (await read()).head, "request:saved-lineage", "amendment",
      "Update the inscription protection.", { kind: "supersession", old_rule_id: "rule:inscription",
        replacement: protection("rule:inscription-v2", "presentation:inscription"), retained: [] });
    const characterHead = await read();
    assert.equal(characterHead.pending_input, "character");
    const characterImage = publishedImage(path);
    assert.deepEqual(characterImage.snapshot.history.map(({ id }) => id), ["rule:inscription"]);
    const charSave = await saveCombined(fixture, characterHead.head, "request:char-save");

    const choice = { kind: "character", value: "b" } as const;
    loseResponse = true;
    const first = await commitFixtureInput(fixture, characterHead.head, "request:choice", choice);
    assert.equal(outcome.parse(first.result).status, "ABORTED");
    const committed = publishedImage(path);
    const expectedChoice = send(reference, choice);
    await fixture.close();
    fixture = await harness(directory, true, undefined, "native-z5");
    const replay = receipt.parse(await fixture.call("commit_turn", first.commit)).receipt;
    assert.deepEqual(replay.native_output, [expectedChoice.delta]);
    assert.deepEqual(publishedImage(path), committed);
    assert.deepEqual(nativePayload.parse(committed.native).checkpoint, capture(reference));

    await commitFixtureEdit(fixture, (await read()).head, "request:rename", "assignment",
      "Rename the room to After Save.", assignment("presentation:label", "After Save"));
    await commitFixtureEdit(fixture, (await read()).head, "request:amend", "amendment",
      "Replace inscription protection with label protection.", { kind: "supersession", old_rule_id: "rule:inscription-v2",
        replacement: protection("rule:label", "presentation:label"), retained: [] });
    assert.deepEqual(publishedImage(path).snapshot.history.map(({ id }) => id), ["rule:inscription", "rule:inscription-v2"]);
    const edited = await read();
    assert.equal(edited.head.expected_policy_revision, characterHead.head.expected_policy_revision + 1);
    assert.ok(edited.facts.some(({ value }) => value === "After Save"));
    const pending = await commitFixtureEdit(fixture, edited.head, "request:staged-editor", "assignment",
      "Replace the inscription.", assignment("presentation:inscription", "Different inscription"), false);
    assert.equal((await fixture.post("/fixture-mode", { ...edited.head, request_id: "request:editor-mode", command: "/edit" })).status, 200);
    assert.equal((await read()).mode, "EDITOR");

    const checkRestored = (expectedImage: TurnImage) => {
      const actual = publishedImage(path);
      const { generation_id, revision, checkpoint_id, history_ref } = actual.checkpoint;
      assert.deepEqual(actual.checkpoint, { ...expectedImage.checkpoint, generation_id, revision, checkpoint_id, history_ref });
      assert.deepEqual(actual.snapshot, { ...expectedImage.snapshot, head: actual.snapshot.head });
      assert.deepEqual(actual.amendment, expectedImage.amendment);
      assert.deepEqual(actual.native, expectedImage.native);
      assert.deepEqual(fingerprint(restore(nativePayload.parse(actual.native).checkpoint, storyBytes())),
        fingerprint(restore(nativePayload.parse(expectedImage.native).checkpoint, storyBytes())));
    };

    const charArgs = { version, target: { ...edited.head, request_id: "request:restore-char" }, save_id: charSave };
    await reviewRestore(fixture, charArgs);
    const restored = await fixture.call("restore_session", charArgs);
    assert.equal(outcome.parse(restored).status, "RESTORED", JSON.stringify(restored));
    checkRestored(characterImage);
    assert.equal((await read()).mode, "PLAY");
    assert.deepEqual((await read()).restored_from, characterHead.head);
    assert.equal((await fixture.post("/approve", { candidate: pending.candidate_id, digest: pending.diff_digest })).status, 409);
    assert.equal(outcome.parse(await fixture.call("commit_turn", pending)).status, "STALE_REVISION");
    for (const value of ["s", "r", "u"]) {
      assert.equal(outcome.parse(await fixture.call("prepare_turn", { version,
        target: { ...(await read()).head, request_id: "request:menu-bypass" },
        action: { kind: "play", input: { kind: "character", value } } })).status, "NEEDS_CLARIFICATION");
      checkRestored(characterImage);
    }
    const resumed = await commitFixtureInput(fixture, (await read()).head, "request:choice", choice);
    assert.deepEqual(receipt.parse(resumed.result).receipt.native_output, [expectedChoice.delta]);
    assert.deepEqual(publishedImage(path).native, committed.native);
    const roll = { kind: "line", text: "roll" } as const;
    const rolled = await commitFixtureInput(fixture, (await read()).head, "request:roll", roll);
    assert.deepEqual(receipt.parse(rolled.result).receipt.native_output, [send(reference, roll).delta]);
    assert.deepEqual(nativePayload.parse(publishedImage(path).native).checkpoint, capture(reference));

    const lineArgs = { version, target: { ...(await read()).head, request_id: "request:restore-line" }, save_id: lineSave };
    await reviewRestore(fixture, lineArgs);
    assert.equal(outcome.parse(await fixture.call("restore_session", lineArgs)).status, "RESTORED");
    checkRestored(lineImage);
    const lineReference = restore(nativePayload.parse(lineImage.native).checkpoint, storyBytes());
    const rolledFromLine = await commitFixtureInput(fixture, (await read()).head, "request:roll", roll);
    assert.equal(outcome.parse(rolledFromLine.result).status, "COMMITTED", JSON.stringify(rolledFromLine.result));
    assert.deepEqual(receipt.parse(rolledFromLine.result).receipt.native_output, [send(lineReference, roll).delta]);
    assert.deepEqual(nativePayload.parse(publishedImage(path).native).checkpoint, capture(lineReference));
    await commitFixtureInput(fixture, (await read()).head, "request:menu", menu);
    const quit = await commitFixtureInput(fixture, (await read()).head, "request:quit-menu", { kind: "character", value: "q" });
    assert.match(receipt.parse(quit.result).receipt.native_output.join(""), /menu-choice=quit/u);
    assert.equal((await read()).pending_input, "line");
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("restore approvals expire and a competing turn fences an approved stale restore", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-restore-race-"));
  let now = 1000;
  const fixture = await harness(directory, true, undefined, "synthetic", () => now);
  try {
    const ref = await activateFixture(fixture);
    const read = async () => context.parse(await fixture.call("get_turn_context", ref)).context;
    const before = await read();
    const save_id = await saveCombined(fixture, before.head, "request:save");
    const args = { version, target: { ...before.head, request_id: "request:restore" }, save_id };
    const expired = await reviewRestore(fixture, args, false);
    now += 300_001;
    assert.equal((await fixture.post("/fixture-restore", expired)).status, 409);
    const fresh = await reviewRestore(fixture, args);
    assert.notEqual(fresh.id, expired.id);
    const command = await commitFixtureInput(fixture, before.head, "request:racing-turn", { kind: "line", text: "look" });
    assert.equal(outcome.parse(command.result).status, "COMMITTED");
    const after = await read();
    assert.equal((await fixture.post("/fixture-restore", fresh)).status, 409);
    assert.equal(outcome.parse(await fixture.call("restore_session", args)).status, "STALE_REVISION");
    assert.deepEqual(await read(), after);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("restore rejects malformed receipts on the displaced save ancestry", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-receipt-restore-"));
  const path = join(directory, "fixture.sqlite");
  let damageAfterStaging: (() => void) | undefined;
  const fixture = await harness(directory, true, (point) => {
    if (point === "after_checkpoint") damageAfterStaging?.();
  });
  const db = new DatabaseSync(path);
  try {
    const ref = await activateFixture(fixture);
    const head = async () => context.parse(await fixture.call("get_turn_context", ref)).context.head;
    const history = () => fixture.call("inspect_session", { ...ref, query: { kind: "history" } });
    const earlier = await saveCombined(fixture, await head(), "request:earlier");
    const turn = await commitFixtureInput(fixture, await head(), "request:later-turn", { kind: "line", text: "look" });
    const originalReceipt = receipt.parse(turn.result).receipt;
    const checkpoint = publishedImage(path).checkpoint.checkpoint_id;
    const later = await saveCombined(fixture, await head(), "request:later");
    const back = { version, target: { ...await head(), request_id: "request:back" }, save_id: earlier };
    await reviewRestore(fixture, back);
    assert.equal(outcome.parse(await fixture.call("restore_session", back)).status, "RESTORED");
    const before = publishedImage(path);
    const activeHistory = inspection.parse(await history());
    const args = { version, target: { ...await head(), request_id: "request:forward" }, save_id: later };
    const original = z.object({ receipt: z.string() }).parse(
      db.prepare("SELECT receipt FROM requests WHERE checkpoint=?").get(checkpoint));
    const damage = () => {
      assert.equal(db.prepare("UPDATE requests SET receipt=json_remove(receipt,'$.receipt.status') WHERE checkpoint=?")
        .run(checkpoint).changes, 1);
    };
    const reset = () => db.prepare("UPDATE requests SET receipt=? WHERE checkpoint=?").run(original.receipt, checkpoint);
    const reject = async () => {
      assert.equal(outcome.parse(await fixture.call("restore_session", args)).status, "VALIDATION_FAILED");
      assert.deepEqual(publishedImage(path), before);
      assert.deepEqual(inspection.parse(await history()), activeHistory);
    };
    damage();
    await reject();
    reset();
    await reviewRestore(fixture, args);
    damageAfterStaging = damage;
    await reject();
    damageAfterStaging = undefined;
    await reject();
    reset();
    const valid = { ...args, target: { ...args.target, request_id: "request:healthy" } };
    await reviewRestore(fixture, valid);
    assert.equal(outcome.parse(await fixture.call("restore_session", valid)).status, "RESTORED");
    assert.deepEqual(inspection.parse(await history()).receipts[0], originalReceipt);
  } finally {
    db.close();
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("invalid or incompatible saved data leaves the active combined head intact", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-invalid-saves-"));
  const path = join(directory, "fixture.sqlite");
  const fixture = await harness(directory);
  try {
    const ref = await activateFixture(fixture);
    const read = async () => context.parse(await fixture.call("get_turn_context", ref)).context;
    const before = await read();
    const source = publishedImage(path);
    const save_id = await saveCombined(fixture, before.head, "request:save");
    await commitFixtureInput(fixture, before.head, "request:advance", { kind: "line", text: "look" });
    const active = publishedImage(path);
    const args = { version, target: { ...(await read()).head, request_id: "request:restore" }, save_id };
    const impossible = z.object({ status: z.string() });
    const db = new DatabaseSync(path);
    try {
      const saved = z.object({ body: z.string() }).parse(db.prepare("SELECT body FROM saved_sessions WHERE id=?").get(save_id));
      const writeSource = (body: string, digest: string) => {
        db.prepare("UPDATE checkpoints SET body=?,digest=? WHERE id=?").run(body, digest, source.checkpoint.checkpoint_id);
        db.prepare("UPDATE saved_sessions SET body=json_set(?, '$.digest', ?) WHERE id=?").run(saved.body, digest, save_id);
      };
      for (const [field, value] of Object.entries({
        story_sha256: "e".repeat(64), runtime_build: "f".repeat(64), adapter_build: "f".repeat(64),
        checkpoint_format: "format:unsupported", version: "2.0.0", native_state: { ...source.checkpoint.native_state, pending_input: { kind: "halted" } },
        policy_ref: "blob:" + "0".repeat(64),
      })) {
        const changed = z.json().parse({ ...source, checkpoint: { ...source.checkpoint, [field]: value } });
        writeSource(canonicalJson(changed), canonicalDigest(changed));
        const result = impossible.parse(await fixture.call("restore_session", args));
        assert.equal(result.status, field === "native_state" ? "CAPABILITY_MISSING" : "VALIDATION_FAILED", field);
        assert.deepEqual(publishedImage(path), active);
      }
      for (const [name, raw] of [
        ["snapshot schema", { ...source, snapshot: { ...source.snapshot, version: "2.0.0" } }],
        ["policy schema", { ...source, snapshot: { ...source.snapshot, policy: { ...source.snapshot.policy, version: "2.0.0" } } }],
      ] as const) {
        const incompatible = z.json().parse(raw);
        writeSource(canonicalJson(incompatible), canonicalDigest(incompatible));
        assert.equal(impossible.parse(await fixture.call("restore_session", args)).status, "VALIDATION_FAILED", name);
        assert.deepEqual(publishedImage(path), active);
      }
      // Invalid JSON exercises decoding. The null payload uses matching row and payload digests
      // so the synthetic executor has to reject it.
      writeSource("{", canonicalDigest(source));
      assert.equal(impossible.parse(await fixture.call("restore_session", args)).status, "VALIDATION_FAILED");
      assert.deepEqual(publishedImage(path), active);
      const payload_sha256 = canonicalDigest(null);
      const missingNative = TurnImage.parse({ ...source, native: null, checkpoint: {
        ...source.checkpoint, native_state: { ...source.checkpoint.native_state, payload_sha256,
          payload_ref: "blob:" + payload_sha256 },
      } });
      writeSource(canonicalJson(missingNative), canonicalDigest(missingNative));
      assert.equal(impossible.parse(await fixture.call("restore_session", args)).status, "VALIDATION_FAILED");
      assert.deepEqual(publishedImage(path), active);
      writeSource(canonicalJson(source), canonicalDigest(source));
      const event = db.prepare("SELECT id,request,body FROM events WHERE request IN (SELECT id FROM requests WHERE checkpoint=?)")
        .get(source.checkpoint.checkpoint_id);
      if (!event || typeof event.id !== "string" || typeof event.request !== "string" || typeof event.body !== "string") {
        assert.fail("Expected the saved fixture activation event.");
      }
      db.prepare("DELETE FROM events WHERE id=?").run(event.id);
      assert.equal(impossible.parse(await fixture.call("restore_session", args)).status, "VALIDATION_FAILED");
      assert.deepEqual(publishedImage(path), active);
      db.prepare("INSERT INTO events VALUES(?,?,?)").run(event.id, event.request, event.body);
      const prepared = await reviewRestore(fixture, args);
      writeSource("{", canonicalDigest(source));
      assert.equal(impossible.parse(await fixture.call("restore_session", args)).status, "VALIDATION_FAILED");
      assert.deepEqual(publishedImage(path), active);
      writeSource(canonicalJson(source), canonicalDigest(source));
      assert.equal((await fixture.post("/fixture-restore", prepared)).status, 200);
      assert.equal(impossible.parse(await fixture.call("restore_session", args)).status, "RESTORED");
    } finally { db.close(); }
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("native restore rejects incompatible saved images at validation and in the fresh worker", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-native-invalid-save-"));
  const path = join(directory, "fixture.sqlite");
  let fixture = await harness(directory, true, undefined, "native-z5");
  try {
    const ref = await activateFixture(fixture);
    const source = publishedImage(path);
    const savedHead = context.parse(await fixture.call("get_turn_context", ref)).context.head;
    const save_id = await saveCombined(fixture, savedHead, "request:native-save");
    const played = await commitFixtureInput(fixture, savedHead, "request:advance", { kind: "line", text: "look" });
    assert.equal(outcome.parse(played.result).status, "COMMITTED");
    const active = publishedImage(path);
    const head = context.parse(await fixture.call("get_turn_context", ref)).context.head;
    const args = { version, target: { ...head, request_id: "request:native-restore" }, save_id };
    const original = nativePayload.parse(source.native);
    const window = z.object({ text: z.string(), cursorX: z.number(), cursorY: z.number(), rock: z.number() });
    const envelope = z.object({
      integrity: z.object({ envelopeSha256: z.string() }).passthrough(),
      payload: z.object({ quetzalB64: z.string(), readData: z.object({}).passthrough(),
        windows: z.object({ status: window.nullable() }).passthrough() }).passthrough(),
    }).passthrough();
    const require = createRequire(import.meta.url);
    const codec = require("../../experiments/vm-checkpoint/lib/checkpoint-format.js") as {
      canonicalEnvelopeString: (value: unknown) => string;
      sha256Hex: (value: string) => string;
    };
    const checkpoint = (change: (image: z.infer<typeof envelope>) => void) => {
      const image = envelope.parse(original.checkpoint);
      change(image);
      image.integrity.envelopeSha256 = codec.sha256Hex(codec.canonicalEnvelopeString(image));
      return nativePayload.parse({ ...original, checkpoint: image });
    };
    const db = new DatabaseSync(path);
    try {
      const overwrite = (image: TurnImage) => {
        const digest = canonicalDigest(image);
        assert.equal(db.prepare("UPDATE checkpoints SET body=?,digest=? WHERE id=?")
          .run(canonicalJson(image), digest, source.checkpoint.checkpoint_id).changes, 1);
        assert.equal(db.prepare("UPDATE saved_sessions SET body=json_set(body, '$.digest', ?, '$.head', json(?)) WHERE id=?")
          .run(digest, canonicalJson(image.snapshot.head), save_id).changes, 1);
      };
      const overwriteNative = (native: typeof original) => {
        const payload_sha256 = canonicalDigest(native);
        overwrite(TurnImage.parse({ ...source, native, checkpoint: { ...source.checkpoint, native_state: {
          ...source.checkpoint.native_state, payload_sha256, payload_ref: "blob:" + payload_sha256,
        } } }));
      };
      const invalidHistory = "The saved checkpoint or its history is invalid or incompatible.";
      for (const [name, invalid, message] of [
        ["opening mismatch", { ...original, opening: { ...original.opening, output: ["Different opening", original.opening.output[1] ?? ""] } }, invalidHistory],
        ["truncated Quetzal", checkpoint((image) => { image.payload.quetzalB64 = image.payload.quetzalB64.slice(0, 8); }), invalidHistory],
        ["unsupported timed continuation", checkpoint((image) => { image.payload.readData.time = 1; }), "Invalid native fixture image."],
      ] satisfies [string, typeof original, string][]) {
        overwriteNative(invalid);
        const rejected = z.object({ status: z.literal("VALIDATION_FAILED"), message: z.string() })
          .parse(await fixture.call("restore_session", args));
        assert.equal(rejected.message, message, name);
        assert.deepEqual(publishedImage(path), active);
      }
      const futureRevision = active.checkpoint.revision + 1;
      overwrite(TurnImage.parse({ ...source, checkpoint: { ...source.checkpoint, revision: futureRevision },
        snapshot: { ...source.snapshot, head: { ...source.snapshot.head, expected_revision: futureRevision } } }));
      assert.equal(outcome.parse(await fixture.call("restore_session", args)).status, "VALIDATION_FAILED");
      assert.deepEqual(publishedImage(path), active);

      // The envelope is valid in isolation, but its status-window presence differs from the fresh VM.
      overwriteNative(checkpoint((image) => {
        image.payload.windows.status = image.payload.windows.status ? null : { text: "", cursorX: 0, cursorY: 0, rock: 202 };
      }));
      await reviewRestore(fixture, args);
      const rejected = z.object({ status: z.literal("CAPABILITY_MISSING"), message: z.string() })
        .parse(await fixture.call("restore_session", args));
      assert.match(rejected.message, /pinned native checkpoint.*could not be verified/u);
      assert.deepEqual(publishedImage(path), active);
      assert.equal(db.prepare("SELECT count(*) AS staged FROM checkpoints WHERE published=0").get()?.staged, 0);
      overwrite(source);
    } finally { db.close(); }

    await fixture.close();
    fixture = await harness(directory);
    assert.equal(outcome.parse(await fixture.call("restore_session", args)).status, "CAPABILITY_MISSING");
    assert.deepEqual(publishedImage(path), active);
    await fixture.close();
    fixture = await harness(directory, true, undefined, "native-z5");
    await reviewRestore(fixture, args);
    assert.equal(outcome.parse(await fixture.call("restore_session", args)).status, "RESTORED");
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("collection preserves live turn and restore claims while a nonzero overlay clock is restored", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-live-claim-"));
  const path = join(directory, "fixture.sqlite");
  let atStaged = () => {};
  const fixture = await harness(directory, true, (point) => {
    if (point === "after_checkpoint") atStaged();
  });
  try {
    const draft = await fixture.open(await fixture.launch());
    const item = "remix:key";
    const from = "remix:player";
    const to = "remix:floor";
    const db = new DatabaseSync(path);
    try {
      // Extend only this test's synthetic draft with the inventory needed for a real overlay turn.
      const row = z.object({ body: z.string() }).parse(db.prepare("SELECT body FROM fixture_drafts").get());
      const image = TurnImage.parse(JSON.parse(row.body));
      const room = image.snapshot.entities.find(({ id }) => id === "remix:room");
      const surface = room?.surfaces[0];
      assert.ok(room && surface);
      const inventory = (id: string, field: string, value: string | string[]) => ({
        ...room, id, surfaces: [{ ...surface, field, domain: "inventory" as const, direct_assignment: false,
          fact: { state: "present" as const, value, evidence_id: "evidence:inventory" } }],
      });
      image.snapshot.entities.push(inventory(item, "inventory:holder", from),
        inventory(from, "inventory:contents", [item]), inventory(to, "inventory:contents", []));
      image.checkpoint.remix_state_ref = "blob:" + canonicalDigest(image.snapshot.entities);
      assert.equal(db.prepare("UPDATE fixture_drafts SET body=?,digest=? WHERE checkpoint=?")
        .run(canonicalJson(image), canonicalDigest(image), image.checkpoint.checkpoint_id).changes, 1);
    } finally { db.close(); }

    const ref = await activateFixture(fixture, draft);
    const read = async () => context.parse(await fixture.call("get_turn_context", ref)).context;
    const transfer = async (origin: string, destination: string, request_id: string) => {
      const head = { owner_id: owner, ...(await read()).head };
      const envelope = { ...head, version, request_id, intent: "play", input: { kind: "line", text: "move the key" } };
      const proposal = { ...head, version, request_id, mode: "PLAY", amendment: null,
        operations: [{ kind: "inventory.transfer", item, from: origin, to: destination }],
        declared_effects: [{ entity_id: item, field: "inventory:holder", change: "write" },
          ...[origin, destination].map((entity_id) => ({ entity_id, field: "inventory:contents", change: "write" }))] };
      const stage = take(fixture.service.prepareTurn(head, envelope, proposal));
      assert.equal(stage.kind, "prepared");
      const published = take(await fixture.service.commitTurn(head, envelope, stage.handle.candidate_id));
      assert.equal(published.receipt.time_cost, 1);
    };
    const observedClaims: string[] = [];
    atStaged = () => {
      const readDb = new DatabaseSync(path, { readOnly: true });
      try {
        const rows = readDb.prepare(`
          SELECT 'turn' AS kind FROM checkpoints c JOIN requests r USING(claim) WHERE c.published=0
          UNION ALL
          SELECT 'restore' AS kind FROM checkpoints c JOIN recovery_requests r USING(claim) WHERE c.published=0
        `).all();
        assert.equal(rows.length, 1);
        assert.equal(take(fixture.service.collectAbandoned()), 0);
        const kind = z.enum(["turn", "restore"]).parse(rows[0]?.kind);
        observedClaims.push(kind);
      } finally { readDb.close(); }
    };
    await transfer(from, to, "request:overlay-first");
    const saved = publishedImage(path);
    const save_id = await saveCombined(fixture, (await read()).head, "request:overlay-save");
    assert.equal(saved.checkpoint.clocks.overlay, 1);
    await transfer(to, from, "request:overlay-later");
    assert.equal(publishedImage(path).checkpoint.clocks.overlay, 2);
    const args = { version, target: { ...(await read()).head, request_id: "request:overlay-restore" }, save_id };
    await reviewRestore(fixture, args);
    assert.equal(outcome.parse(await fixture.call("restore_session", args)).status, "RESTORED");
    assert.deepEqual(observedClaims, ["turn", "turn", "restore"]);
    const recovered = publishedImage(path);
    assert.equal(recovered.snapshot.clock.overlay_turn, 1);
    assert.deepEqual(recovered.checkpoint.clocks, saved.checkpoint.clocks);
    assert.deepEqual(recovered.snapshot.entities, saved.snapshot.entities);
    assert.deepEqual(recovered.native, saved.native);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

async function killRestore(path: string, args: unknown, point: FaultPoint, profile: "synthetic" | "native-z5") {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./restore-crash-child.ts", import.meta.url)),
    path, point, profile, JSON.stringify(args)], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const closed = once(child, "close");
  let diagnostics = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { diagnostics += chunk; });
  const lines = createInterface({ input: child.stdout });
  const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
  let approval: string | undefined;
  let reached = false;
  try {
    for await (const line of lines) {
      const event = z.object({ approval: z.string().optional(), point: z.string().optional() }).parse(JSON.parse(line));
      if (event.approval) approval = event.approval;
      if (event.point === point) {
        reached = true;
        assert.ok(child.kill("SIGKILL"));
        break;
      }
    }
  } finally {
    clearTimeout(timer);
    lines.close();
    if (!reached && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
  }
  assert.ok(reached && approval, diagnostics);
  assert.ok(child.exitCode !== 0 || child.signalCode);
  return approval;
}

const restoreInterruptions = [
  ["synthetic", "before_checkpoint"], ["synthetic", "after_checkpoint"],
  ["synthetic", "before_commit"], ["synthetic", "after_commit"],
  ["native-z5", "before_checkpoint"], ["native-z5", "after_checkpoint"],
  ["native-z5", "before_commit"], ["native-z5", "after_commit"],
] as const;
for (const [profile, point] of restoreInterruptions) {
  void test(`combined restore process death at ${point} (${profile})`, async () => {
    const directory = mkdtempSync(join(tmpdir(), "zirp-restore-kill-"));
    const path = join(directory, "fixture.sqlite");
    let fixture = await harness(directory, true, undefined, profile);
    try {
      const ref = await activateFixture(fixture);
      const read = async () => context.parse(await fixture.call("get_turn_context", ref)).context;
      const saved = await read();
      const savedImage = publishedImage(path);
      const save_id = await saveCombined(fixture, saved.head, "request:save");
      const move = await commitFixtureInput(fixture, saved.head, "request:move",
        { kind: "line", text: profile === "native-z5" ? "take brass key" : "look" });
      const moveReceipt = receipt.parse(move.result).receipt;
      await commitFixtureEdit(fixture, (await read()).head, "request:change", "assignment",
        "Change the label to Current.", assignment("presentation:label", "Current"));
      await commitFixtureEdit(fixture, (await read()).head, "request:amend", "amendment", "Replace inscription protection with label protection.",
        { kind: "supersession", old_rule_id: "rule:inscription",
          replacement: protection("rule:label", "presentation:label"), retained: [] });
      const current = await read();
      const currentImage = publishedImage(path);
      const args = { version, target: { ...current.head, request_id: "request:rollback" }, save_id };
      await fixture.close();
      const oldApproval = await killRestore(path, args, point, profile);
      const afterCrash = publishedImage(path);
      if (point === "after_commit") {
        assert.deepEqual(afterCrash.native, savedImage.native);
        assert.deepEqual(afterCrash.snapshot.entities, savedImage.snapshot.entities);
        assert.deepEqual(afterCrash.snapshot.policy, savedImage.snapshot.policy);
        assert.deepEqual(afterCrash.checkpoint.clocks, savedImage.checkpoint.clocks);
      } else {
        assert.deepEqual(afterCrash, currentImage);
      }
      fixture = await harness(directory, true, undefined, profile);
      assert.equal(take(fixture.service.collectAbandoned()), point === "after_checkpoint" || point === "before_commit" ? 1 : 0);
      assert.equal(take(fixture.service.collectAbandoned()), 0);
      assert.equal((await fixture.get("/fixture-restore?id=" + encodeURIComponent(oldApproval))).status, 404);
      assert.deepEqual(receipt.parse(await fixture.call("commit_turn", move.commit)).receipt, moveReceipt);
      const retried = await fixture.call("restore_session", args);
      if (point === "after_commit") {
        assert.equal(outcome.parse(retried).status, "RESTORED");
        assert.deepEqual(await fixture.call("restore_session", args), retried);
        assert.deepEqual(publishedImage(path), afterCrash);
        assert.equal((await read()).mode, "PLAY");
      } else {
        assert.equal(outcome.parse(retried).status, "NEEDS_BROWSER_CONTROL");
        const fresh = await reviewRestore(fixture, args);
        assert.notEqual(fresh.id, oldApproval);
        assert.equal(outcome.parse(await fixture.call("restore_session", args)).status, "RESTORED");
      }
      const restored = publishedImage(path);
      assert.deepEqual(restored.native, savedImage.native);
      assert.deepEqual(restored.snapshot.entities, savedImage.snapshot.entities);
      assert.deepEqual(restored.snapshot.policy, savedImage.snapshot.policy);
      assert.deepEqual(restored.snapshot.history, savedImage.snapshot.history);
      assert.deepEqual(restored.checkpoint.clocks, savedImage.checkpoint.clocks);
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        assert.equal(db.prepare("SELECT COUNT(*) AS total FROM saved_sessions").get()?.total, 1);
        assert.equal(db.prepare("SELECT COUNT(*) AS total FROM checkpoints WHERE published=0").get()?.total, 0);
        assert.equal(db.prepare("SELECT COUNT(*) AS total FROM recovery_requests WHERE json_extract(result,'$.status')='RESTORED'")
          .get()?.total, 1);
      } finally { db.close(); }
    } finally {
      await fixture.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

void test("Streamable HTTP rejects unsupported methods and oversized requests", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-transport-"));
  const fixture = await harness(directory);
  const url = fixture.base + "/mcp";
  const headers = { authorization: "Bearer owner", "content-type": "application/json" };
  try {
    for (const method of ["GET", "DELETE"]) {
      const response = await fetch(url, { method, headers });
      assert.equal(response.status, 405);
      assert.equal(response.headers.get("allow"), "POST");
    }
    const withQuery = await fetch(url + "?probe=1", { method: "POST", headers: {
      ...headers, accept: "application/json, text/event-stream",
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
    const queryResponse = await withQuery.text();
    assert.equal(withQuery.status, 400, queryResponse);
    assert.deepEqual(JSON.parse(queryResponse), { error: "QUERY_NOT_SUPPORTED" });
    const body = Buffer.alloc(128 * 1024 + 1, 32);
    const oversized = await fetch(url, { method: "POST", headers, body });
    assert.equal(oversized.status, 413);
    const streamed = await new Promise<number | undefined>((resolve, reject) => {
      const streaming = request(url, { method: "POST", headers: { ...headers, "transfer-encoding": "chunked" } }, (response) => {
        response.resume();
        response.on("error", reject);
        response.on("end", () => resolve(response.statusCode));
      });
      streaming.on("error", reject);
      streaming.write(body);
      streaming.end();
    });
    assert.equal(streamed, 413);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("modern Streamable HTTP preserves routing headers for discovery and named tool calls", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-mcp-modern-"));
  const fixture = await harness(directory);
  const protocolVersion = "2026-07-28";
  function modern(method: string, params: Record<string, unknown> = {}, name?: string, headerMethod = method) {
    return fetch(fixture.base + "/mcp", { method: "POST", headers: {
      authorization: "Bearer owner", accept: "application/json, text/event-stream", "content-type": "application/json",
      "mcp-protocol-version": protocolVersion, "mcp-method": headerMethod, ...(name ? { "mcp-name": name } : {}),
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: {
      "io.modelcontextprotocol/protocolVersion": protocolVersion,
      "io.modelcontextprotocol/clientInfo": { name: "loopback", version },
      "io.modelcontextprotocol/clientCapabilities": {},
    } } }) });
  }
  async function result(response: Response) {
    const body = await response.text();
    assert.equal(response.status, 200, body);
    return z.object({ result: z.unknown() }).parse(JSON.parse(body)).result;
  }
  async function routingMismatch(response: Response) {
    const body = await response.text();
    assert.equal(response.status, 400, body);
    return z.object({ jsonrpc: z.literal("2.0"), error: z.object({ code: z.literal(-32020),
      data: z.object({ mismatch: z.object({ header: z.string(), body: z.string() }) }),
    }) }).parse(JSON.parse(body)).error.data.mismatch;
  }
  try {
    const discover = z.object({ supportedVersions: z.array(z.string()) }).parse(await result(await modern("server/discover")));
    assert.ok(discover.supportedVersions.includes(protocolVersion));
    const list = z.object({ tools: z.array(z.object({ name: z.string() })) }).parse(await result(await modern("tools/list")));
    assert.equal(list.tools.length, 8);
    const { head } = await fixture.open(await fixture.launch());
    const params = { name: "inspect_session", arguments: { version,
      session_id: head.session_id, branch_id: head.branch_id, query: { kind: "facts" } } };
    const wrongName = await routingMismatch(await modern("tools/call", params, "prepare_turn"));
    assert.equal(wrongName.header, "prepare_turn");
    assert.match(wrongName.body, /params\.name="inspect_session".*Mcp-Name/);
    const wrongMethod = await routingMismatch(await modern("tools/call", params, "inspect_session", "tools/list"));
    assert.equal(wrongMethod.header, "tools/list");
    assert.match(wrongMethod.body, /body names method tools\/call.*Mcp-Method/);
    const reply = z.object({ structuredContent: z.object({ version: z.literal(version), result: context }) });
    const readback = reply.parse(await result(await modern("tools/call", params, "inspect_session")));
    assert.equal(readback.structuredContent.result.context.state, "draft");
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("an assignment-only initial directive publishes the fixture without advancing policy", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-initial-assignment-"));
  const fixture = await harness(directory);
  try {
    const draft = await fixture.open(await fixture.launch());
    const label = "Lantern Room";
    const text = "Set the room label to Lantern Room.";
    const stored = await fixture.record(draft.head, "request:initial-assignment", "initial", text);
    const interpretation = { version, context_digest: stored.compiler.context_digest,
      clauses: [clause(text, stored.compiler.source_id, "label", text, [assignment("presentation:label", label)])] };
    const prepare = { version, target: stored.target, action: { ...stored.action, interpretation } };
    const inactive = z.object({ status: z.literal("INACTIVE"), proposal_digest: z.string() })
      .parse(await fixture.call("prepare_turn", prepare));
    const selected = await fixture.post("/fixture-subset", { source_ref: stored.action.source_ref,
      proposal_digest: inactive.proposal_digest, clause_ids: ["label"] });
    assert.equal(selected.status, 303, await selected.text());
    const stage = prepared.parse(await fixture.call("prepare_turn", prepare));
    const commit = { version, target: stored.target, action: stored.action, ...stage };
    assert.equal(outcome.parse(await fixture.call("commit_turn", commit)).status, "NEEDS_APPROVAL");
    await fixture.approve(stage);
    const published = receipt.parse(await fixture.call("commit_turn", commit)).receipt;
    assert.equal(published.revision, 1);
    assert.equal(published.policy_revision, 0);
    assert.equal(published.time_cost, 0);
    assert.deepEqual(receipt.parse(await fixture.call("commit_turn", commit)).receipt, published);
    const { session_id, branch_id } = draft.head;
    const active = context.parse(await fixture.call("get_turn_context", { version, session_id, branch_id })).context;
    assert.equal(active.state, "active");
    assert.equal(active.head.expected_policy_revision, 0);
    assert.ok(active.facts.some(({ field, value }) => field === "presentation:label" && value === label));
    assert.deepEqual(active.rules, []);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("native Z5 through MCP matches uninterrupted authored play, discards candidates and inspects without input", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-native-"));
  const database = join(directory, "fixture.sqlite");
  let discard = false;
  let fixture = await harness(directory, true, (point) => {
    if (discard && point === "after_checkpoint") throw new Error("Discard the speculative native checkpoint.");
  }, "native-z5");
  try {
    assert.match(await (await fixture.get("/session")).text(), /SEED 42.*advances native time/u);
    const consent = await fixture.post("/fixture-launch", {});
    assert.equal(consent.status, 200);
    const consentPage = await consent.text();
    assert.match(consentPage, /launch handle into your local MCP client/u);
    const launch = /launch:[0-9a-f-]{36}/u.exec(consentPage)?.[0];
    assert.ok(launch);
    const [draft, duplicate] = await Promise.all([fixture.open(launch), fixture.open(launch)]);
    assert.deepEqual(draft, duplicate);
    assert.equal(draft.story_sha256, nativeStory);
    assert.equal(draft.state, "draft");
    assert.equal(draft.native?.projection, null);
    const reference = openStory(storyBytes());
    const opening = reference.start();
    assert.throws(() => capture(reference), { code: "E_RNG" });
    const setup = send(reference, { kind: "line", text: "seed 42" });
    assert.deepEqual(draft.native?.opening, {
      command: "SEED 42", output: [opening.delta, setup.delta], time_cost: 1, startup_counter: 7,
    });
    const initialCheckpoint = capture(reference);
    const { session_id, branch_id } = draft.head;
    const ref = { version, session_id, branch_id };
    const read = async () => context.parse(await fixture.call("get_turn_context", ref)).context;
    const published = () => {
      const db = new DatabaseSync(database, { readOnly: true });
      try {
        const row = z.object({ body: z.string() }).parse(db.prepare(
          "SELECT body FROM checkpoints JOIN heads ON checkpoints.id = heads.checkpoint",
        ).get());
        return TurnImage.parse(JSON.parse(row.body));
      } finally { db.close(); }
    };

    const rewrite = "Prevent the opening side effect.";
    const attempted = await fixture.record(draft.head, "request:opening", "initial", rewrite);
    const interpretation = { version, context_digest: attempted.compiler.context_digest, clauses: [
      clause(rewrite, attempted.compiler.source_id, "opening", rewrite,
        [{ kind: "assignment", entity_id: "native:fixture", field: "progression:startup", value: 0 }]),
    ] };
    assert.equal(outcome.parse(await fixture.call("prepare_turn", {
      version, target: attempted.target, action: { ...attempted.action, interpretation },
    })).status, "CAPABILITY_MISSING");
    assert.equal(outcome.parse(await fixture.call("get_turn_context", {
      ...ref, request_id: attempted.target.request_id,
    })).status, "NEEDS_APPROVAL");
    assert.deepEqual(await read(), draft);

    const initial = await initialDraft(fixture, draft);
    const selected = await fixture.post("/fixture-subset", { source_ref: initial.action.source_ref,
      proposal_digest: initial.inactive.proposal_digest, clause_ids: ["label", "protect"] });
    assert.equal(selected.status, 303, await selected.text());
    const stage = prepared.parse(await fixture.call("prepare_turn", initial.prepare));
    await fixture.approve(stage);
    const publishedInitial = receipt.parse(await fixture.call("commit_turn", {
      version, target: initial.target, action: initial.action, ...stage,
    })).receipt;
    assert.equal(publishedInitial.time_cost, 0);
    assert.deepEqual(nativePayload.parse(published().native).checkpoint, initialCheckpoint);
    assert.equal((await read()).native?.projection?.room.name, "Probe Chamber");

    const activeBefore = published();
    const activeEdit = "Move the brass key to my inventory.";
    const recordedEdit = await fixture.record((await read()).head, "request:native-assignment", "assignment", activeEdit);
    const activeInterpretation = { version, context_digest: recordedEdit.compiler.context_digest, clauses: [
      clause(activeEdit, recordedEdit.compiler.source_id, "move-key", activeEdit,
        [{ kind: "assignment", entity_id: "native:object-30", field: "inventory:holder", value: "native:object-21" }]),
    ] };
    const rejectedEdit = z.object({ status: z.literal("CAPABILITY_MISSING"), message: z.string() }).parse(
      await fixture.call("prepare_turn", { version, target: recordedEdit.target,
        action: { ...recordedEdit.action, interpretation: activeInterpretation } }));
    assert.match(rejectedEdit.message, /no native editing capability/u);
    assert.equal(outcome.parse(await fixture.call("get_turn_context", {
      ...ref, request_id: recordedEdit.target.request_id,
    })).status, "NEEDS_APPROVAL");
    assert.deepEqual(published(), activeBefore);

    let request = 0;
    type Input = { kind: "line"; text: string } | { kind: "character"; value: string };
    const line = (text: string): Input => ({ kind: "line", text });
    const argumentsFor = async (input: Input) => ({
      version, target: { ...(await read()).head, request_id: "request:z5-" + ++request },
      action: { kind: "play", input },
    });
    const attempt = async (input: Input, expected: "success" | "failure", ticks: number, referenceInput = input) => {
      const before = published();
      const args = await argumentsFor(input);
      const preparation = await fixture.call("prepare_turn", args);
      assert.equal(outcome.parse(preparation).status, "PREPARED", JSON.stringify({ input, preparation }));
      const stage = prepared.parse(preparation);
      assert.deepEqual(published(), before);
      const step = send(reference, referenceInput);
      assert.deepEqual(step.errors, []);
      const result = await fixture.call("commit_turn", { ...args, ...stage });
      assert.equal(outcome.parse(result).status, "COMMITTED", JSON.stringify({ input, result }));
      const committed = receipt.parse(result).receipt;
      assert.deepEqual(committed.native_output, [step.delta]);
      assert.equal(committed.in_fiction_result, expected);
      assert.equal(committed.time_cost, ticks);
      const image = published();
      assert.deepEqual(nativePayload.parse(image.native).checkpoint, capture(reference));
      assert.equal(image.checkpoint.clocks.native, before.checkpoint.clocks.native + ticks);
      assert.equal(image.checkpoint.clocks.overlay, 0);
      assert.deepEqual(receipt.parse(await fixture.call("commit_turn", { ...args, ...stage })).receipt, committed);
      assert.deepEqual(published(), image);
      return committed;
    };

    const baseline = published();
    for (const name of ["get_turn_context", "inspect_session", "inspect_session"]) {
      const body = name === "get_turn_context" ? ref : { ...ref, query: { kind: "facts" } };
      const projection = context.parse(await fixture.call(name, body)).context.native?.projection;
      assert.deepEqual(projection?.inventory, []);
      assert.ok(!projection?.visible.some(({ name }) => name === "windowsill"));
      assert.deepEqual(published(), baseline);
    }

    const remaining = ["take stone panel", "north"];
    const attemptedLines = [];
    for (const command of remaining) {
      attemptedLines.push(command);
      const result = await attempt(line(command), "failure", 1);
      if (result.in_fiction_result === "failure") break;
    }
    assert.deepEqual(attemptedLines, ["take stone panel"]);
    assert.equal((await read()).native?.projection?.room.name, "Probe Chamber");
    const key = await attempt(line("take brass key"), "success", 1);
    assert.match(key.native_output.join(""), /\[F06:event=chime\]/u);
    assert.equal(key.event_ids.length, 1);
    assert.equal((await read()).native?.projection?.inventory[0]?.name, "brass key");
    await attempt(line("drop brass key"), "success", 1);
    assert.deepEqual((await read()).native?.projection?.inventory, []);
    await attempt(line("inventory"), "success", 1);
    await attempt(line("take brass key"), "success", 1);
    await attempt(line("look"), "success", 1);
    await attempt(line("inventory"), "success", 1);
    await attempt(line("north"), "success", 1);
    const gallery = published();
    assert.equal(outcome.parse(await fixture.call("prepare_turn", await argumentsFor(line("examine brass token")))).status,
      "NEEDS_CLARIFICATION");
    for (const command of ["save", "restore", "undo", "restart", "north then south"]) {
      assert.equal(outcome.parse(await fixture.call("prepare_turn", await argumentsFor(line(command)))).status,
        "CAPABILITY_MISSING");
    }
    assert.deepEqual(published(), gallery);
    const tokens = (await read()).native?.projection?.visible.filter(({ name }) => name === "brass token");
    assert.deepEqual(tokens?.map(({ id, qualifier }) => [id, qualifier]), [
      ["native:object-32", "red token"], ["native:object-33", "blue token"],
    ]);
    await attempt(line("examine native:object-32"), "success", 1, line("examine red token"));
    await attempt(line("examine native:object-33"), "success", 1, line("examine blue token"));

    const stable = published();
    const speculative = await argumentsFor(line("roll"));
    const stagedRoll = prepared.parse(await fixture.call("prepare_turn", speculative));
    discard = true;
    assert.equal(outcome.parse(await fixture.call("commit_turn", { ...speculative, ...stagedRoll })).status, "ABORTED");
    discard = false;
    assert.deepEqual(published(), stable);
    assert.equal(checkpointView(nativePayload.parse(stable.native).checkpoint).seed,
      checkpointView(capture(reference)).seed);
    await attempt(line("roll"), "success", 1);
    await attempt(line("menu"), "success", 0);
    const menu = published();
    assert.equal((await read()).pending_input, "character");
    assert.equal(outcome.parse(await fixture.call("prepare_turn", await argumentsFor(line("b")))).status, "CAPABILITY_MISSING");
    assert.deepEqual(published(), menu);
    await fixture.close();
    fixture = await harness(directory, true, undefined, "native-z5");
    assert.equal((await read()).pending_input, "character");
    await attempt({ kind: "character", value: "b" }, "success", 1);
    assert.equal((await read()).pending_input, "line");
    await attempt(line("north"), "failure", 1);
    await attempt(line("unlock vault door with brass key"), "success", 1);
    await attempt(line("drop brass key"), "success", 1);
    assert.deepEqual((await read()).native?.projection?.inventory, []);
    const implicitTake = await attempt(line("unlock vault door with brass key"), "failure", 1);
    assert.match(implicitTake.native_output.join(""), /first taking the brass key.*vault door is unlocked/su);
    assert.equal((await read()).native?.projection?.inventory[0]?.id, "native:object-30");
    await attempt(line("open vault door"), "success", 1);
    await attempt(line("north"), "success", 1);
    assert.equal((await read()).native?.projection?.room.name, "Records Vault");
    await attempt(line("south"), "success", 1);
    assert.equal((await read()).native?.projection?.room.name, "Records Vault");
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("all eight MCP tools use scoped loopback access, exact browser approval and durable replay", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-mcp-"));
  let fault: FaultPoint | undefined;
  let fixture = await harness(directory, true, (point) => { if (point === fault) throw new Error("Injected interruption"); });
  try {
    const { base, call, post, get } = fixture;
    const unauthenticated = await fetch(base + "/mcp", { method: "POST" });
    assert.equal(unauthenticated.status, 401);
    assert.match(unauthenticated.headers.get("www-authenticate") ?? "", /resource_metadata/u);
    const metadata = await fetch(base + "/.well-known/oauth-protected-resource");
    assert.deepEqual(await metadata.json(), { resource: "https://fixture.test/resource",
      authorization_servers: ["https://idp.test/"], scopes_supported: Object.values(scopes) });
    z.object({ capabilities: z.object({ tools: z.object({}) }) }).parse(
      await fixture.rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "loopback", version } }));
    const schema = z.object({ type: z.literal("object"), additionalProperties: z.literal(false) });
    const tool = z.object({ name: z.string(), inputSchema: schema, outputSchema: schema,
      annotations: z.object({ readOnlyHint: z.boolean() }), securitySchemes: z.array(z.object({ scopes: z.array(z.string()) })) });
    const listed = z.object({ tools: z.array(tool) }).parse(await fixture.rpc("tools/list", {})).tools;
    assert.deepEqual(listed.map(({ name }) => name), ["open_story_session", "get_turn_context", "set_input_mode",
      "prepare_turn", "commit_turn", "inspect_session", "save_session", "restore_session"]);
    assert.deepEqual(listed.filter((item) => !item.annotations.readOnlyHint).map(({ name }) => name),
      ["open_story_session", "prepare_turn", "commit_turn", "save_session", "restore_session"]);
    assert.deepEqual(listed.map((item) => item.securitySchemes[0]?.scopes[0]),
      [scopes.launch, scopes.read, scopes.read, scopes.stage, scopes.commit, scopes.read, scopes.commit, scopes.commit]);
    const consentPage = await get("/session");
    assert.equal(consentPage.status, 200);
    assert.equal(consentPage.headers.get("referrer-policy"), "same-origin");
    assert.equal((await post("/fixture-launch", {}, "owner", "null")).status, 403);
    assert.equal((await post("/fixture-launch", {}, "owner", "https://foreign.test")).status, 403);
    assert.equal((await post("/fixture-launch", { csrf: "incorrect" })).status, 403);
    const launch = await fixture.launch();
    for (const [token, expected] of [["reader", "INSUFFICIENT_SCOPE"], ["other", "VALIDATION_FAILED"]]) {
      assert.equal(outcome.parse(await call("open_story_session", { version, launch_handle: launch }, token)).status, expected);
    }
    const [draft, duplicate] = await Promise.all([fixture.open(launch), fixture.open(launch)]);
    assert.deepEqual(draft, duplicate);
    assert.equal(draft.state, "draft");
    assert.equal(draft.clocks, null);
    assert.deepEqual(draft.facts, []);
    const { session_id, branch_id } = draft.head;
    const ref = { version, session_id, branch_id };
    assert.equal(outcome.parse(await call("get_turn_context", ref, "other")).status, "VALIDATION_FAILED");
    const draftTarget = { ...draft.head, request_id: "request:draft-save" };
    assert.equal(outcome.parse(await call("save_session", { version, target: draftTarget })).status, "NEEDS_APPROVAL");
    assert.equal(outcome.parse(await call("restore_session", { version, target: draftTarget,
      save_id: "save:00000000-0000-4000-8000-000000000000" })).status, "NEEDS_APPROVAL");
    const attempt = { version, target: { ...draft.head, request_id: "request:play-draft" },
      action: { kind: "play", input: { kind: "line", text: "open" } } };
    assert.equal(outcome.parse(await call("prepare_turn", attempt)).status, "NEEDS_APPROVAL");
    const control = z.object({ control_url: z.url(), current_mode: z.literal("PLAY") }).parse(
      await call("set_input_mode", { ...ref, request_id: "request:initial", mode: "EDITOR" }));
    const controlUrl = new URL(control.control_url);
    assert.match(await (await get(controlUrl.pathname + controlUrl.search)).text(), /Exact directive/u);
    assert.equal(context.parse(await call("get_turn_context", ref)).context.mode, "PLAY");

    const initial = await initialDraft(fixture, draft);
    const forged = await fixture.rpc("tools/call", { name: "prepare_turn", arguments: { ...initial.prepare,
      action: { ...initial.prepare.action, provenance: "caller_recorded", approved: true } } });
    z.object({ isError: z.literal(true) }).parse(forged);
    const sibling = await fixture.open(await fixture.launch());
    const siblingRef = { ...ref, session_id: sibling.head.session_id, source_ref: initial.action.source_ref };
    assert.equal(outcome.parse(await call("get_turn_context", siblingRef)).status, "VALIDATION_FAILED");
    const selection = { source_ref: initial.action.source_ref, proposal_digest: initial.inactive.proposal_digest };
    assert.equal((await post("/fixture-subset", { ...selection, proposal_digest: "0".repeat(64), clause_ids: ["label"] })).status, 404);
    assert.equal((await post("/fixture-subset", { ...selection, clause_ids: ["label", "memory"] })).status, 409);
    const selected = await post("/fixture-subset", { ...selection, clause_ids: ["label", "protect"] });
    assert.equal(selected.status, 303, await selected.text());
    const stage = prepared.parse(await call("prepare_turn", initial.prepare));
    const candidatePath = "/candidate?id=" + stage.candidate_id;
    assert.equal(selected.headers.get("location"), "/candidate?id=" + encodeURIComponent(stage.candidate_id));
    const approvalPage = await get(candidatePath);
    assert.equal(approvalPage.headers.get("referrer-policy"), "same-origin");
    const preview = await approvalPage.text();
    assert.match(preview, /Lantern Room/u);
    assert.match(preview, /field\.unchanged/u);
    assert.equal((await get(candidatePath, "other")).status, 404);
    const firstCommit = { version, target: initial.target, action: initial.action, ...stage };
    assert.equal(outcome.parse(await call("commit_turn", firstCommit)).status, "NEEDS_APPROVAL");
    assert.equal((await post("/approve", { candidate: stage.candidate_id, digest: "0".repeat(64) })).status, 409);
    await fixture.approve(stage);
    fault = "before_commit";
    assert.equal(outcome.parse(await call("commit_turn", firstCommit)).status, "ABORTED");
    assert.equal(context.parse(await call("get_turn_context", ref)).context.state, "draft");
    const history = { ...ref, query: { kind: "history" } };
    assert.equal(inspection.parse(await call("inspect_session", history)).receipts.length, 0);
    fault = "after_commit";
    assert.equal(outcome.parse(await call("commit_turn", firstCommit)).status, "ABORTED");
    fault = undefined;
    const firstReceipt = receipt.parse(await call("commit_turn", firstCommit)).receipt;
    assert.equal(firstReceipt.time_cost, 0);
    assert.equal(firstReceipt.policy_revision, 1);
    const active = context.parse(await call("get_turn_context", ref)).context;
    assert.equal(active.state, "active");
    assert.equal(active.mode, "PLAY");
    assert.ok(active.facts.some(({ value }) => value === "Lantern Room"));
    assert.ok(active.rules.some(({ id, kind }) => kind === "invariant" && active.retrieval?.protections.includes(id)));
    assert.doesNotMatch(JSON.stringify(active.rules), /rule:inscription/u);
    assert.deepEqual(active.clocks, { native: 0, overlay: 0 });
    assert.equal(outcome.parse(await call("commit_turn", firstCommit, "other")).status, "VALIDATION_FAILED");

    async function edit(view: Context, id: string, purpose: string, text: string, entries: unknown[]) {
      const stored = await fixture.record(view.head, id, purpose, text);
      const interpretation = { version, context_digest: stored.compiler.context_digest,
        clauses: [clause(text, stored.compiler.source_id, "edit", text, entries)] };
      const result = await call("prepare_turn", { version, target: stored.target, action: { ...stored.action, interpretation } });
      return { result, interpretation, request: { version, target: stored.target, action: stored.action } };
    }
    const label = await edit(active, "request:assignment", "assignment", "Rename the room Lamplit Room.",
      [assignment("presentation:label", "Lamplit Room")]);
    assert.equal(outcome.parse(label.result).status, "PREPARED", JSON.stringify(label.result));
    const labelStage = prepared.parse(label.result);
    await fixture.approve(labelStage);
    const labelRequest = { ...label.request, ...labelStage };
    const [labelReceipt, duplicateReceipt] = await Promise.all([call("commit_turn", labelRequest), call("commit_turn", labelRequest)]);
    assert.deepEqual(labelReceipt, duplicateReceipt);
    const publicEdit = receipt.parse(labelReceipt).receipt;
    assert.equal(publicEdit.policy_revision, 1);
    assert.deepEqual(publicEdit.event_ids, []);
    assert.deepEqual(publicEdit.narration_facts, []);
    assert.deepEqual(firstReceipt.rule_ids, []);
    assert.deepEqual(await call("prepare_turn", { ...label.request, action: {
      ...label.request.action, interpretation: label.interpretation,
    } }), labelReceipt);
    const edited = context.parse(await call("get_turn_context", ref)).context;
    assert.equal(edited.mode, "PLAY");
    assert.deepEqual(edited.clocks, active.clocks);

    const play = { ...attempt, target: { ...edited.head, request_id: "request:play" } };
    const playStage = prepared.parse(await call("prepare_turn", play));
    const playedReceipt = receipt.parse(await call("commit_turn", { ...play, ...playStage })).receipt;
    assert.equal(playedReceipt.in_fiction_result, "failure");
    assert.equal(playedReceipt.time_cost, 1);
    assert.equal(playedReceipt.native_output[0], "The door stays shut.\r\n");
    const played = context.parse(await call("get_turn_context", ref)).context;
    assert.ok(played.facts.some(({ value }) => value.includes("/edit") && value.includes("export")));
    const mixed = { version, target: { ...played.head, request_id: "request:mixed" }, action: { kind: "mixed" } };
    assert.equal(outcome.parse(await call("prepare_turn", mixed)).status, "NEEDS_CLARIFICATION");
    const blocked = await edit(played, "request:blocked", "assignment", "Change the inscription.",
      [assignment("presentation:inscription", "Different")]);
    assert.equal(outcome.parse(blocked.result).status, "POLICY_CONFLICT");
    const why = z.object({ why: ReadExplanation }).parse(blocked.result).why;
    assert.deepEqual(why, { code: "policy_conflict", rule_ids: played.retrieval?.protections, capability_ids: [], evidence_ids: [] });
    assert.deepEqual(context.parse(await call("get_turn_context", ref)).context, played);

    const amendment = await edit(played, "request:amendment", "amendment", "Replace inscription protection with label protection.",
      [{ kind: "supersession", old_rule_id: "rule:inscription", replacement: protection("rule:label", "presentation:label"), retained: [] }]);
    const amendmentStage = prepared.parse(amendment.result);
    await fixture.approve(amendmentStage);
    const amended = receipt.parse(await call("commit_turn", { ...amendment.request, ...amendmentStage })).receipt;
    assert.equal(amended.time_cost, 0);
    assert.equal(amended.policy_revision, 2);
    const before = inspection.parse(await call("inspect_session", history));
    assert.equal(before.receipts.length, 4);
    assert.deepEqual(before.context.clocks, { native: 1, overlay: 0 });
    assert.deepEqual(await call("commit_turn", labelRequest), labelReceipt);
    assert.equal(outcome.parse(await call("commit_turn", { ...labelRequest, diff_digest: "0".repeat(64) })).status, "VALIDATION_FAILED");
    const changed = await call("commit_turn", { ...labelRequest, action: { ...labelRequest.action, source_ref: initial.action.source_ref } });
    z.object({ subtype: z.literal("IDEMPOTENCY_CONFLICT") }).parse(changed);
    const wrongSession = { ...labelRequest, target: { ...labelRequest.target, session_id: sibling.head.session_id } };
    assert.equal(outcome.parse(await call("commit_turn", wrongSession)).status, "VALIDATION_FAILED");
    const exactQuery = { kind: "receipt", generation_id: labelRequest.target.generation_id, request_id: labelRequest.target.request_id };
    assert.deepEqual(inspection.parse(await call("inspect_session", { ...ref, query: exactQuery })).receipts, [receipt.parse(labelReceipt).receipt]);
    const unsupportedExit = "A new exit opens to the north.";
    assert.equal(playedReceipt.narration_facts.includes(unsupportedExit), false);
    assert.equal(played.facts.some(({ value }) => value.includes(unsupportedExit)), false);
    assert.deepEqual(inspection.parse(await call("inspect_session", history)), before);
    const policyOnly = await initialDraft(fixture, sibling);
    const subset = await post("/fixture-subset", { source_ref: policyOnly.action.source_ref,
      proposal_digest: policyOnly.inactive.proposal_digest, clause_ids: ["protect"] });
    assert.equal(subset.status, 303);
    const policyStage = prepared.parse(await call("prepare_turn", policyOnly.prepare));
    await fixture.approve(policyStage);
    assert.equal(receipt.parse(await call("commit_turn", { version, target: policyOnly.target, action: policyOnly.action,
      ...policyStage })).receipt.time_cost, 0);
    const policyOnlyHead = context.parse(await call("get_turn_context", { version,
      session_id: sibling.head.session_id, branch_id: sibling.head.branch_id })).context;
    assert.ok(policyOnlyHead.rules.some(({ id, kind }) => kind === "invariant" && policyOnlyHead.retrieval?.protections.includes(id)));
    assert.ok(policyOnlyHead.facts.some(({ value }) => value === "Fixture Room"));
    assert.deepEqual(inspection.parse(await call("inspect_session", history)), before);
    await fixture.close();
    fixture = await harness(directory, false);
    assert.deepEqual(await fixture.call("commit_turn", labelRequest), labelReceipt);
    assert.deepEqual(inspection.parse(await fixture.call("inspect_session", history)), before);
    assert.equal(outcome.parse(await fixture.call("set_input_mode", { ...ref, request_id: "request:next", mode: "EDITOR" })).status, "NEEDS_APPROVAL");
    assert.equal((await fixture.open(launch)).head.session_id, session_id);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("v2 fixture upgrade preserves active lineage and accepts a new combined save", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-migrate-v2-"));
  const path = join(directory, "fixture.sqlite");
  let fixture = await harness(directory);
  try {
    const ref = await activateFixture(fixture);
    const before = context.parse(await fixture.call("get_turn_context", ref)).context;
    const move = await commitFixtureInput(fixture, before.head, "request:move", { kind: "line", text: "look" });
    assert.equal(outcome.parse(move.result).status, "COMMITTED");
    const head = publishedImage(path);
    await fixture.close();
    const old = new DatabaseSync(path);
    try {
      old.exec("DROP TABLE checkpoint_links; DROP TABLE recovery_requests; DROP TABLE saved_sessions; " +
        "DROP INDEX turn_request_checkpoint; PRAGMA user_version=2");
    } finally { old.close(); }
    fixture = await harness(directory);
    assert.deepEqual(publishedImage(path), head);
    assert.deepEqual(await fixture.call("commit_turn", move.commit), move.result);
    const history = inspection.parse(await fixture.call("inspect_session", { ...ref, query: { kind: "history" } }));
    assert.deepEqual(history.receipts.map((item) => item.request_id), ["request:move", "request:initial"]);
    await saveCombined(fixture, history.context.head, "request:save-migrated");
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("v1 store upgrade preserves the prior head and stored receipt", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-migrate-"));
  const path = join(directory, "legacy.sqlite");
  try {
    const input = play();
    const original = new TurnService(path, makeFixture());
    take(original.initialize(input.state));
    const stage = take(original.prepareTurn(input.access, input.envelope, input.proposal));
    assert.equal(stage.kind, "prepared");
    const committed = take(await original.commitTurn(input.access, input.envelope, stage.handle.candidate_id));
    original.close();
    const legacy = new DatabaseSync(path);
    legacy.exec("DROP TABLE fixture_records; DROP TABLE fixture_drafts; DROP TABLE checkpoint_links; " +
      "DROP TABLE recovery_requests; DROP TABLE saved_sessions; DROP INDEX turn_request_checkpoint; " +
      "ALTER TABLE requests DROP COLUMN committed_candidate; ALTER TABLE requests DROP COLUMN committed_digest; PRAGMA user_version=1");
    legacy.close();
    const migrated = new TurnService(path, makeFixture());
    try {
      assert.deepEqual(take(await migrated.commitTurn(input.access, input.envelope, stage.handle.candidate_id)), committed);
      assert.ok(take(migrated.issueFixtureLaunch(owner)).startsWith("launch:"));
      const observed = new DatabaseSync(path, { readOnly: true });
      try {
        assert.equal(observed.prepare("PRAGMA user_version").get()?.user_version, 7);
        assert.deepEqual(observed.prepare("SELECT parent FROM checkpoint_links WHERE id=?")
          .get(committed.receipt.post_checkpoint)?.parent, committed.receipt.pre_checkpoint);
        assert.equal(observed.prepare("SELECT COUNT(*) AS total FROM heads").get()?.total, 1);
      } finally { observed.close(); }
    } finally { migrated.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

void test("private story streaming enforces the upload limit before story processing", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-private-story-stream-"));
  const databasePath = join(directory, "fixture.sqlite");
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false);
  t.after(async () => {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function streamStory(chunks: readonly Buffer[]) {
    return new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      const upload = request(fixture.base + "/private-story", {
        method: "POST", headers: {
          host: "fixture.test", origin, cookie: "fixture=owner", "content-type": "application/octet-stream",
          "x-csrf-token": "csrf-owner", "x-upload-consent": "yes", "x-upload-purpose": "open",
          "transfer-encoding": "chunked",
        },
      }, (response) => {
        let body = "";
        response.setEncoding("utf8").on("data", (chunk: string) => { body += chunk; });
        response.on("error", reject);
        response.on("end", () => resolve({ status: response.statusCode, body }));
      });
      assert.equal(upload.hasHeader("content-length"), false);
      upload.on("error", reject);
      upload.setTimeout(5_000, () => upload.destroy(new Error("Private story upload timed out.")));
      for (const chunk of chunks) upload.write(chunk);
      upload.end();
    });
  }

  function stagedUploads() {
    const database = new DatabaseSync(databasePath, { readOnly: true });
    try {
      return database.prepare("SELECT id, owner, purpose, length(bytes) AS size FROM private_uploads ORDER BY id")
        .all().map((row) => ({ ...row }));
    } finally { database.close(); }
  }

  const stage = t.mock.method(fixture.service, "uploadPrivateStory");
  const before = [fixtureRows(databasePath), stagedUploads()];
  const rejected = await streamStory([Buffer.alloc(storyUploadBytes), Buffer.alloc(1)]);
  assert.equal(rejected.status, 413, rejected.body);
  assert.deepEqual(JSON.parse(rejected.body), { error: "REQUEST_LIMIT" });
  assert.equal(stage.mock.callCount(), 0);
  assert.deepEqual([fixtureRows(databasePath), stagedUploads()], before);

  const story = storyBytes();
  const accepted = await streamStory([story.subarray(0, chunkBytes), story.subarray(chunkBytes)]);
  assert.equal(accepted.status, 200, accepted.body);
  const { value: id } = z.object({ ok: z.literal(true), value: z.string() }).parse(JSON.parse(accepted.body));
  assert.equal(stage.mock.callCount(), 1);
  assert.ok(stage.mock.calls[0]?.arguments[2].equals(story));
  assert.deepEqual(stagedUploads(), [{ id, owner, purpose: "open", size: story.length }]);
});

void test("private story staging preserves the owner quota across restart and reuses an expired slot", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-private-story-quota-"));
  const databasePath = join(directory, "fixture.sqlite");
  const started = Date.now();
  let now = started;
  const open = () => harness(directory, true, undefined, "native-z5", () => now, true, false);
  let fixture = await open();
  t.after(async () => {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const story = storyBytes();
  const oldest = take(fixture.service.uploadPrivateStory(owner, "open", story));
  now++;
  const remaining = Array.from({ length: 7 }, () => take(fixture.service.uploadPrivateStory(owner, "combined", story)));
  const otherUpload = take(fixture.service.uploadPrivateStory(other, "open", story));
  const ownerHandles = (id: z.infer<typeof OwnerId>) => {
    const database = new DatabaseSync(databasePath, { readOnly: true });
    try {
      return database.prepare("SELECT id FROM private_uploads WHERE owner=? ORDER BY id").all(id).map((row) => row.id);
    } finally { database.close(); }
  };

  const expires = started + 3_600_000;
  now = expires - 1;
  await fixture.close();
  fixture = await open();
  const full = fixture.service.uploadPrivateStory(owner, "open", story);
  assert.ok(!full.ok);
  assert.equal(full.error.status, "ABORTED");
  assert.deepEqual(ownerHandles(owner), [oldest, ...remaining].sort());
  assert.deepEqual(ownerHandles(other), [otherUpload]);

  now = expires;
  const replacement = take(fixture.service.uploadPrivateStory(owner, "open", story));
  assert.deepEqual(ownerHandles(owner), [replacement, ...remaining].sort());
  assert.deepEqual(ownerHandles(other), [otherUpload]);
  const fullAgain = fixture.service.uploadPrivateStory(owner, "combined", story);
  assert.ok(!fullAgain.ok);
  assert.equal(fullAgain.error.status, "ABORTED");
  assert.deepEqual(ownerHandles(owner), [replacement, ...remaining].sort());
});

void test("private portable import rejects a streamed oversize body and preserves the same import request", async (t) => {
  const sourceDir = mkdtempSync(join(tmpdir(), "zirp-portable-stream-source-"));
  const targetDir = mkdtempSync(join(tmpdir(), "zirp-portable-stream-target-"));
  const targetPath = join(targetDir, "fixture.sqlite");
  const source = await harness(sourceDir, true, undefined, "native-z5", Date.now, true, false);
  const target = await harness(targetDir, true, undefined, "native-z5", Date.now, true, false);
  t.after(async () => {
    await source.close();
    await target.close();
    rmSync(sourceDir, { recursive: true, force: true });
    rmSync(targetDir, { recursive: true, force: true });
  });

  const story = storyBytes();
  const launch = take(source.service.uploadPrivateStory(owner, "open", story));
  const ref = await activateFixture(source, await source.open(launch));
  const { head } = context.parse(await source.call("get_turn_context", ref)).context;
  const saveId = await saveCombined(source, head, "request:portable-stream-save");
  const access = { owner_id: owner, session_id: ref.session_id, branch_id: ref.branch_id };
  const grant = take(source.service.authorizePrivateDownload(access, saveId));
  const archive = take(source.service.exportPrivateSession(access, saveId, grant));

  const handle = take(target.service.uploadPrivateStory(owner, "combined", story));
  const headers = { "x-story-handle": handle, "x-import-request": randomUUID() };
  const importSession = t.mock.method(target.service, "importPrivateSession");
  const transferRows = () => {
    const database = new DatabaseSync(targetPath, { readOnly: true });
    try {
      const uploads = database.prepare("SELECT id FROM private_uploads ORDER BY id").all().map(({ id }) => id);
      const imported = database.prepare("SELECT count(*) AS total FROM private_imports").get()?.total;
      return { uploads, imported };
    } finally { database.close(); }
  };

  const before = fixtureRows(targetPath);
  const part = Buffer.alloc(portableBytes / 64);
  const tooLarge = await target.streamUpload("/private-import", [...new Array<Buffer>(64).fill(part), Buffer.alloc(1)], headers);
  assert.equal(tooLarge.status, 413, await tooLarge.clone().text());
  assert.deepEqual(await tooLarge.json(), { error: "REQUEST_LIMIT" });
  assert.equal(importSession.mock.callCount(), 0);
  assert.deepEqual(transferRows(), { uploads: [handle], imported: 0 });
  assert.deepEqual(fixtureRows(targetPath), before);

  const midpoint = Math.floor(archive.length / 2);
  const imported = await target.streamUpload("/private-import", [archive.subarray(0, midpoint), archive.subarray(midpoint)], headers);
  assert.equal(imported.status, 200, await imported.clone().text());
  const { value } = z.object({ ok: z.literal(true), value: importedSession }).parse(await imported.json());
  assert.equal(importSession.mock.callCount(), 1);
  assert.ok(importSession.mock.calls[0]?.arguments[3].equals(archive));
  assert.deepEqual(transferRows(), { uploads: [], imported: 1 });
  const importedHead = publishedImage(targetPath).snapshot.head;
  assert.equal(importedHead.owner_id, owner);
  assert.equal(importedHead.session_id, value.head.session_id);
  assert.equal(importedHead.branch_id, value.head.branch_id);
});

void test("private download approval remains bound to the exact saved session and save", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-export-session-scope-"));
  const databasePath = join(directory, "fixture.sqlite");
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false);
  t.after(async () => {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const story = storyBytes();
  async function savedAdventure() {
    const launch = take(fixture.service.uploadPrivateStory(owner, "open", story));
    const ref = await activateFixture(fixture, await fixture.open(launch));
    const { head } = context.parse(await fixture.call("get_turn_context", ref)).context;
    const saveId = await saveCombined(fixture, head, "request:download-scope-save");
    return { head, selection: { session_id: ref.session_id, branch_id: ref.branch_id, save_id: saveId } };
  }

  function downloadGrants() {
    const database = new DatabaseSync(databasePath, { readOnly: true });
    try { return database.prepare("SELECT * FROM private_downloads ORDER BY id").all(); }
    finally { database.close(); }
  }

  const first = await savedAdventure();
  const second = await savedAdventure();
  assert.notEqual(first.selection.session_id, second.selection.session_id);
  assert.equal(first.selection.branch_id, second.selection.branch_id);
  const anotherSave = await saveCombined(fixture, first.head, "request:download-scope-other-save");
  assert.notEqual(anotherSave, first.selection.save_id);
  const review = await fixture.post("/private-export-review", first.selection);
  assert.equal(review.status, 200);
  const download = /download:[0-9a-f-]{36}/u.exec(await review.text())?.[0];
  assert.ok(download);

  const grants = downloadGrants();
  assert.equal(grants.length, 1);
  const before = fixtureRows(databasePath);
  for (const wrong of [second.selection, { ...first.selection, save_id: anotherSave }]) {
    const rejected = await fixture.post("/private-export", { ...wrong, download });
    assert.equal(rejected.status, 404);
    assert.equal(rejected.headers.get("content-disposition"), null);
    assert.equal(z.object({ ok: z.literal(false), error: outcome }).parse(await rejected.json()).error.status, "VALIDATION_FAILED");
    assert.deepEqual(downloadGrants(), grants);
    assert.deepEqual(fixtureRows(databasePath), before);
  }

  const file = await fixture.post("/private-export", { ...first.selection, download });
  assert.equal(file.status, 200);
  assert.match(file.headers.get("content-disposition") ?? "", /^attachment;/u);
  assert.ok((await file.arrayBuffer()).byteLength > 0);
  assert.deepEqual(downloadGrants(), []);
  assert.deepEqual(fixtureRows(databasePath), before);
});

for (const profile of ["fixture-line", "fixture-character", "heidi"] as const) {
  void test("private portable " + profile + " round trip transfers committed state and denies stale access", async (t) => {
    const sourceDir = mkdtempSync(join(tmpdir(), "zirp-transfer-source-"));
    const targetDir = mkdtempSync(join(tmpdir(), "zirp-transfer-target-"));
    let now = Date.now();
    let source = await harness(sourceDir, true, undefined, "native-z5", () => now, true);
    let interrupt = false;
    const startTarget = (heidiTrial = true) => harness(targetDir, true, (point) => {
      if (interrupt && point === "before_commit") throw new Error("Interrupt portable publication.");
    }, "native-z5", () => now, true, heidiTrial);
    let target = await startTarget();
    t.after(async () => {
      await source.close();
      await target.close();
      rmSync(sourceDir, { recursive: true, force: true });
      rmSync(targetDir, { recursive: true, force: true });
    });
    const heidi = profile === "heidi";
    const character = profile === "fixture-character";
    const story = heidi ? readFileSync(new URL("../../tests/fixtures/zmachine/heidi/Heidi.z5", import.meta.url)) : storyBytes();
    const stage = async (fixture: Awaited<ReturnType<typeof harness>>, browser = "owner", purpose = "open", storyBytes = story) => {
      const delivered = await fixture.upload("/private-story", storyBytes, browser, { "x-upload-purpose": purpose });
      assert.equal(delivered.status, 200, await delivered.clone().text());
      return z.object({ ok: z.literal(true), value: z.string() }).parse(await delivered.json()).value;
    };
    assert.match(await (await source.get("/private-story")).text(), /I consent/u);
    const noStoryConsent = await source.upload("/private-story", story, "owner", {
      "x-upload-purpose": "open", "x-upload-consent": "no",
    });
    assert.equal(noStoryConsent.status, 400);
    assert.deepEqual(await noStoryConsent.json(), { error: "CONSENT_REQUIRED" });
    assert.equal((await source.upload("/private-story", story, "owner", { "x-upload-purpose": "open", "x-csrf-token": "wrong" })).status, 403);
    assert.equal((await source.upload("/private-story", Buffer.alloc(256 * 1024 + 1), "owner", { "x-upload-purpose": "open" })).status, 413);
    const wrongVersion = Buffer.from(story);
    wrongVersion[0] = 3;
    assert.equal((await source.upload("/private-story", wrongVersion, "owner", { "x-upload-purpose": "open" })).status, 404);
    const modified = Buffer.from(story);
    modified[100] = (modified[100] ?? 0) ^ 1;
    assert.equal((await source.upload("/private-story", modified, "owner", { "x-upload-purpose": "open" })).status, 404);
    const catalog = z.object({ tools: z.array(z.object({ name: z.string() })) }).parse(await source.rpc("tools/list", {}));
    assert.ok(catalog.tools.every(({ name }) => !/upload|export|fetch|delete|publish/u.test(name)));
    const handle = await stage(source);
    const args = { version, launch_handle: handle };
    assert.equal(outcome.parse(await source.call("open_story_session", args, "other")).status, "VALIDATION_FAILED");
    if (!heidi && !character) {
      const rejectHead = t.mock.method(Authority.prototype, "setHead", () => failure("ABORTED", "Simulated launch publication failure."));
      try {
        assert.equal(outcome.parse(await source.call("open_story_session", args)).status, "ABORTED");
      } finally { rejectHead.mock.restore(); }
    }
    const attempted = await Promise.all([source.call("open_story_session", args), source.call("open_story_session", args)]);
    const contexts = attempted.map((value) => context.safeParse(value)).filter((x) => x.success);
    assert.equal(contexts.length, 1, JSON.stringify(attempted.map((value) => outcome.parse(value).status)));
    const draft = contexts[0]?.data.context;
    assert.ok(draft);
    assert.equal(draft.story_sha256, heidi ? heidiStory : nativeStory);
    assert.equal(outcome.parse(await source.call("open_story_session", args)).status, "VALIDATION_FAILED");
    const ref = await activateFixture(source, draft);
    if (character) {
      const database = join(sourceDir, "fixture.sqlite");
      const image = publishedImage(database);
      image.checkpoint.adapter_build = priorFixtureAdapter;
      await source.close();
      const legacy = new DatabaseSync(database);
      try {
        assert.equal(legacy.prepare("UPDATE checkpoints SET body=?,digest=? WHERE id=?")
          .run(canonicalJson(image), canonicalDigest(image), image.checkpoint.checkpoint_id).changes, 1);
        legacy.exec("PRAGMA user_version=3");
      } finally { legacy.close(); }
      source = await harness(sourceDir, true, undefined, "native-z5", () => now, true);
    }
    const read = async (fixture: Awaited<ReturnType<typeof harness>>, object: unknown) =>
      context.parse(await fixture.call("get_turn_context", object)).context;

    const doLine = async (fixture: Awaited<ReturnType<typeof harness>>, head: Context["head"], text: string) => {
      const { result } = await commitFixtureInput(fixture, head, "request:" + randomUUID(), { kind: "line", text });
      return receipt.parse(result).receipt;
    };
    for (const command of heidi ? ["east", "take bird"] : character ? ["menu"] : ["look"]) {
      await doLine(source, (await read(source, ref)).head, command);
    }
    const saved = await read(source, ref);
    assert.equal(saved.pending_input, character ? "character" : "line");
    const save_id = await saveCombined(source, saved.head, "request:portable-save");
    const selection = { session_id: ref.session_id, branch_id: ref.branch_id, save_id };
    const review = await source.post("/private-export-review", selection);
    const download = /download:[0-9a-f-]{36}/u.exec(await review.text())?.[0];
    assert.ok(download);
    const fields = { ...selection, download };
    assert.equal((await source.post("/private-export", fields, "other")).status, 404);
    const file = await source.post("/private-export", fields);
    assert.equal(file.status, 200, await file.clone().text());
    assert.match(file.headers.get("content-disposition") ?? "", /^attachment;/u);
    const bytes = Buffer.from(await file.arrayBuffer());
    assert.equal(bytes.includes(story.toString("base64")), false);
    assert.equal((await source.post("/private-export", fields)).status, 404);
    assert.equal((await source.post("/private-export-review", { ...selection, save_id }, "other")).status, 404);
    if (!heidi && !character) {
      let lastGrant: string | undefined;
      for (let i = 0; i < 8; i++) {
        const authorization = await source.post("/private-export-review", selection);
        assert.equal(authorization.status, 200);
        lastGrant = /download:[0-9a-f-]{36}/u.exec(await authorization.text())?.[0];
      }
      assert.ok(lastGrant);
      assert.equal((await source.post("/private-export-review", selection)).status, 409);
      now += 300_001;
      assert.equal((await source.post("/private-export", { ...selection, download: lastGrant })).status, 404);
      assert.equal((await source.post("/private-export-review", selection)).status, 200);
    }

    const wrongStory = heidi ? storyBytes() : readFileSync(new URL("../../tests/fixtures/zmachine/heidi/Heidi.z5", import.meta.url));
    const wrongHandle = await stage(target, "owner", "combined", wrongStory);
    assert.equal((await target.upload("/private-import", bytes, "owner", {
      "x-story-handle": wrongHandle, "x-import-request": randomUUID(),
    })).status, 404);
    const importHandle = await stage(target, "owner", "combined");
    const headers = { "x-story-handle": importHandle, "x-import-request": randomUUID() };
    const noSaveConsent = await target.upload("/private-import", bytes, "owner", { ...headers, "x-upload-consent": "no" });
    assert.equal(noSaveConsent.status, 400);
    assert.deepEqual(await noSaveConsent.json(), { error: "CONSENT_REQUIRED" });
    assert.equal((await target.upload("/private-import", bytes, "other", headers)).status, 404);
    if (!heidi && !character) {
      const otherStory = await stage(target, "other", "combined");
      assert.equal((await target.upload("/private-import", bytes, "other", {
        "x-story-handle": otherStory, "x-import-request": randomUUID(),
      })).status, 404);
      const alteredMac = Buffer.from(bytes.toString("utf8").replace(/"mac":"[0-9a-f]/u, (prefix) => prefix.endsWith("0") ? '"mac":"1' : '"mac":"0'));
      assert.notDeepEqual(alteredMac, bytes);
      assert.equal((await target.upload("/private-import", alteredMac, "owner", headers)).status, 404);
      const key = Buffer.alloc(32, 42);
      const history = decodePortable(bytes, owner, key);
      assert.ok(history);
      const nativeReceipt = history.at(-1)?.receipt?.receipt;
      assert.ok(nativeReceipt?.native_output.length);
      nativeReceipt.native_output = ["Changed transcript in a signed fixture package."];
      nativeReceipt.in_fiction_result = "failure";
      const changed = encodePortable(history, key);
      assert.ok(changed);
      assert.equal(decodePortable(changed, owner, key), undefined);
      assert.equal((await target.upload("/private-import", Buffer.alloc(0), "owner", {
        ...headers, connection: "close", expect: "100-continue", "content-length": String(16 * 1024 * 1024 + 1),
      })).status, 413);
      const executor = Object.getOwnPropertyDescriptor(target.service, "executor")?.value as Required<Pick<TurnExecutor, "recreateNative">>;
      const failedWorker = t.mock.method(executor, "recreateNative", () => Promise.resolve(failure("ABORTED", "Simulated worker timeout.")));
      try {
        assert.equal((await target.upload("/private-import", bytes, "owner", headers)).status, 409);
      } finally { failedWorker.mock.restore(); }
    }
    if (heidi) {
      const launch = await stage(target);
      await target.close();
      target = await startTarget(false);
      assert.equal(outcome.parse(await target.call("open_story_session", { version, launch_handle: launch })).status, "VALIDATION_FAILED");
      assert.equal((await target.upload("/private-import", bytes, "owner", headers)).status, 404);
      await target.close();
      target = await startTarget();
    }
    assert.equal((await target.upload("/private-import", bytes.subarray(0, -2), "owner", headers)).status, 404);
    interrupt = true;
    assert.equal((await target.upload("/private-import", bytes, "owner", headers)).status, 409);
    const interrupted = new DatabaseSync(join(targetDir, "fixture.sqlite"), { readOnly: true });
    try {
      for (const table of ["private_stories", "story_profiles", "private_imports", "checkpoints", "requests", "heads"]) {
        assert.equal(interrupted.prepare("SELECT COUNT(*) AS count FROM " + table).get()?.count, 0, table);
      }
    } finally { interrupted.close(); }
    interrupt = false;
    const imported = await target.upload("/private-import", bytes, "owner", headers);
    assert.equal(imported.status, 200, await imported.clone().text());
    const importedResult = z.object({ ok: z.literal(true), value: importedSession }).parse(await imported.json()).value;
    const targetRef = { version, session_id: importedResult.head.session_id, branch_id: importedResult.head.branch_id };
    const importedView = await read(target, targetRef);
    if (!heidi && !character) {
      const profiles = new DatabaseSync(join(targetDir, "fixture.sqlite"), { readOnly: true });
      try {
        assert.equal(profiles.prepare("SELECT COUNT(*) AS count FROM story_profiles").get()?.count, 1);
      } finally { profiles.close(); }
    }
    assert.equal(importedView.mode, "PLAY");
    assert.notEqual(importedView.head.session_id, saved.head.session_id);
    assert.notEqual(importedView.head.generation_id, saved.head.generation_id);
    assert.deepEqual(importedView.native, saved.native);
    assert.deepEqual(importedView.rules, saved.rules);
    assert.deepEqual(importedView.facts, saved.facts);
    assert.deepEqual(importedView.clocks, saved.clocks);
    const from = publishedImage(join(sourceDir, "fixture.sqlite"));
    const into = publishedImage(join(targetDir, "fixture.sqlite"));
    if (character) {
      assert.equal(into.checkpoint.adapter_build, priorFixtureAdapter);
      const legacy = new DatabaseSync(join(sourceDir, "fixture.sqlite"), { readOnly: true });
      try {
        assert.equal(legacy.prepare("PRAGMA user_version").get()?.user_version, 7);
      } finally { legacy.close(); }
    }
    const check = createNativeFixtureExecutor();
    const prior = TurnImage.parse({ ...from, checkpoint: { ...from.checkpoint, adapter_build: priorFixtureAdapter } });
    assert.equal(check.verifyRestore(prior).ok, !heidi);
    assert.deepEqual(into.native, from.native);
    assert.deepEqual(into.snapshot.policy, from.snapshot.policy);
    assert.deepEqual(into.snapshot.history, from.snapshot.history);

    await target.close();
    // Simulate publication surviving a restart before the optional derivative was written.
    if (!heidi && !character) {
      const profiles = new DatabaseSync(join(targetDir, "fixture.sqlite"));
      try { assert.equal(profiles.prepare("DELETE FROM story_profiles").run().changes, 1); }
      finally { profiles.close(); }
    }
    target = await harness(targetDir, true, undefined, "native-z5", () => now, true);
    const retry = await target.upload("/private-import", bytes, "owner", headers);
    assert.equal(retry.status, 200, await retry.clone().text());
    assert.deepEqual(z.object({ value: importedSession }).parse(await retry.json()).value, importedResult);
    if (!heidi && !character) {
      const profiles = new DatabaseSync(join(targetDir, "fixture.sqlite"), { readOnly: true });
      try { assert.equal(profiles.prepare("SELECT COUNT(*) AS count FROM story_profiles").get()?.count, 1); }
      finally { profiles.close(); }
    }
    if (!heidi && !character) {
      const conflict = await target.upload("/private-import", bytes.subarray(0, -2), "owner", headers);
      assert.equal(conflict.status, 404);
      z.object({ error: z.object({ subtype: z.literal("IDEMPOTENCY_CONFLICT") }) }).parse(await conflict.json());
    }
    const log = inspection.parse(await target.call("inspect_session", { ...targetRef, query: { kind: "history" } }));
    assert.ok(log.receipts.length > 1);
    if (heidi) {
      const reference = openStory(story);
      const systemRandom = Math.random;
      let seed = 42;
      try {
        Math.random = () => {
          seed ^= seed << 13;
          seed ^= seed >>> 17;
          seed ^= seed << 5;
          return (seed >>> 0) / 2 ** 32;
        };
        assert.equal(reference.start().status, "waiting_for_line_input");
      } finally { Math.random = systemRandom; }
      reference.__g1bInternals().vm.xorshift_seed = 42;
      for (const text of ["east", "take bird"]) send(reference, { kind: "line", text });
      assert.deepEqual(capture(reference, heidiStory), nativePayload.parse(into.native).checkpoint);
      let ending = "";
      for (const text of ["northeast", "put bird in nest", "take nest", "up", "put nest on branch"]) {
        const authored = send(reference, { kind: "line", text });
        assert.deepEqual(authored.errors, []);
        const next = await doLine(target, (await read(target, targetRef)).head, text);
        assert.deepEqual(next.native_output, [authored.delta]);
        ending = next.native_output.join("");
        if (["take nest", "up", "put nest on branch"].includes(text)) {
          const projection = (await read(target, targetRef)).native?.projection;
          assert.ok(projection);
          const location = text === "put nest on branch" ? projection.visible : projection.inventory;
          assert.equal(location.find(({ name }) => name === "baby bird")?.qualifier, "in the bird's nest");
        }
      }
      const final = publishedImage(join(targetDir, "fixture.sqlite"));
      assert.deepEqual(capture(reference, heidiStory), nativePayload.parse(final.native).checkpoint);
      assert.match(ending, /You have won/u);
    } else {
      if (character) {
        const choice = { kind: "character", value: "b" } as const;
        const old = receipt.parse((await commitFixtureInput(source, saved.head, "request:choice", choice)).result).receipt;
        const restored = receipt.parse((await commitFixtureInput(target, importedView.head, "request:choice", choice)).result).receipt;
        assert.deepEqual(restored.native_output, old.native_output);
      }
      const reference = await doLine(source, (await read(source, ref)).head, "roll");
      const actual = await doLine(target, (await read(target, targetRef)).head, "roll");
      assert.deepEqual(actual.native_output, reference.native_output);
    }

    if (!heidi && !character) {
      const head = (await read(target, targetRef)).head;
      const savedAgain = await saveCombined(target, head, "request:portable-resave");
      const restore = { version, target: { ...head, request_id: "request:portable-restore" }, save_id: savedAgain };
      await reviewRestore(target, restore);
      assert.equal(outcome.parse(await target.call("restore_session", restore)).status, "RESTORED");
      const newHead = (await read(target, targetRef)).head;
      const exportAgain = { session_id: newHead.session_id, branch_id: newHead.branch_id,
        save_id: await saveCombined(target, newHead, "request:portable-reexport") };
      const confirmation = await target.post("/private-export-review", exportAgain);
      const grant = /download:[0-9a-f-]{36}/u.exec(await confirmation.text())?.[0];
      assert.ok(grant);
      assert.equal((await target.post("/private-export", { ...exportAgain, download: grant })).status, 200);
    }

    const otherHandle = await stage(target, "other");
    const expiredHandle = await stage(target);
    const expiringCombined = await stage(target, "owner", "combined");
    now += 3_600_001;
    take(target.service.collectAbandoned());
    assert.equal(outcome.parse(await target.call("open_story_session", { version, launch_handle: expiredHandle })).status, "VALIDATION_FAILED");
    assert.equal(outcome.parse(await target.call("open_story_session", { version, launch_handle: otherHandle }, "other")).status, "VALIDATION_FAILED");
    assert.equal((await target.upload("/private-import", bytes, "owner", {
      "x-story-handle": expiringCombined, "x-import-request": randomUUID(),
    })).status, 404);
    const revoked = await stage(target);
    assert.equal((await target.post("/private-story-revoke", { handle: revoked }, "other")).status, 404);
    assert.equal((await target.post("/private-story-revoke", { handle: revoked })).status, 200);
    assert.equal(outcome.parse(await target.call("open_story_session", { version, launch_handle: revoked })).status, "VALIDATION_FAILED");
    const deletion = { session_id: targetRef.session_id, branch_id: targetRef.branch_id, confirmed: "yes" };
    assert.equal((await target.post("/private-delete", deletion, "other")).status, 404);
    assert.match(await (await target.get("/private-sessions")).text(), new RegExp(importedResult.head.session_id, "u"));
    assert.doesNotMatch(await (await target.get("/private-sessions", "other")).text(), new RegExp(importedResult.head.session_id, "u"));
    assert.equal((await target.post("/private-delete", deletion)).status, 200);
    assert.doesNotMatch(await (await target.get("/private-sessions")).text(), new RegExp(importedResult.head.session_id, "u"));
    assert.equal((await target.upload("/private-import", bytes, "owner", headers)).status, 404);
    assert.equal(outcome.parse(await target.call("get_turn_context", targetRef)).status, "VALIDATION_FAILED");
    const deleted = new DatabaseSync(join(targetDir, "fixture.sqlite"), { readOnly: true });
    try {
      for (const table of ["private_stories", "story_profiles", "private_uploads", "private_imports", "checkpoints", "checkpoint_links", "requests", "events", "heads"]) {
        assert.equal(deleted.prepare("SELECT COUNT(*) AS count FROM " + table).get()?.count, 0, table);
      }
    } finally { deleted.close(); }
    const unaffected = context.parse(await target.call("open_story_session", {
      version, launch_handle: await stage(target, "other"),
    }, "other")).context;
    const own = context.parse(await target.call("open_story_session", { version, launch_handle: await stage(target) })).context;
    assert.equal((await target.post("/private-delete", { session_id: own.head.session_id, branch_id: own.head.branch_id, confirmed: "yes" })).status, 200);
    assert.deepEqual(context.parse(await target.call("get_turn_context", {
      version, session_id: unaffected.head.session_id, branch_id: unaffected.head.branch_id,
    }, "other")).context, unaffected);
    if (!heidi && !character) {
      const bundled = await activateFixture(target);
      const head = (await read(target, bundled)).head;
      const save_id = await saveCombined(target, head, "request:bundled-nonportable");
      const scope = { session_id: bundled.session_id, branch_id: bundled.branch_id };
      const manager = "/private-session?" + new URLSearchParams(scope).toString();
      assert.equal((await target.get(manager)).status, 404);
      assert.equal((await target.post("/private-export-review", { ...scope, save_id })).status, 404);
    }
  });
}

void test("inline Z5 MCP relay protects the picker, bounds transfers and recovers committed adventures", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-inline-z5-"));
  let now = Date.now();
  const openService = () => harness(directory, true, undefined, "native-z5", () => now, true, false, undefined, true, true);
  let fixture = await openService();
  const pickerUri = pickerResourceUri(pickerHtml);
  assert.notEqual(pickerUri, pickerResourceUri(pickerHtml + "\n"));
  const pair = z.object({ structuredContent: z.unknown(), content: z.unknown(),
    _meta: z.object({ upload_capability: z.string().regex(/^[a-f0-9]{64}$/u) }) });
  const start = async () => {
    const result = pair.parse(await fixture.rpc("tools/call", { name: "open_z5_picker", arguments: { version } }));
    const capability = result._meta.upload_capability;
    const open = z.object({ result: z.object({ status: z.literal("PICKER_OPEN"), message: z.string(), browser_url: z.url() }) })
      .parse(result.structuredContent).result;
    assert.match(open.message, /inline Import a Z5 story card/u);
    assert.equal(open.browser_url, origin + "/private-story");
    assert.ok(!JSON.stringify([result.content, result.structuredContent]).includes(capability));
    return capability;
  };
  const bytes = storyBytes();
  function transfer(capability: string, choice: "original" | "edit" = "original", file = bytes) {
    const identity = { version, upload_id: randomUUID(), choice, sha256: createHash("sha256").update(file).digest("hex") };
    const credentials = { ...identity, capability };
    return { identity, credentials, chunk: (offset: number) => ({ ...credentials, offset,
      size: file.length, data: file.subarray(offset, offset + chunkBytes).toString("base64") }) };
  }
  const expectStatus = async (name: string, args: unknown, status: string, token?: string) =>
    assert.equal(outcome.parse(await fixture.call(name, args, token)).status, status, name);
  try {
    const catalog = z.object({ tools: z.array(z.object({ name: z.string(), _meta: z.object({
      "ui/resourceUri": z.string().optional(),
      ui: z.object({ resourceUri: z.string().optional(), visibility: z.array(z.string()) }).optional(),
    }).optional() })) }).parse(await fixture.rpc("tools/list", {})).tools;
    const routes = ["open_z5_picker", "append_z5_chunk", "finish_z5_upload", "cancel_z5_upload", "get_z5_upload_status"];
    for (const [index, name] of routes.entries()) {
      const tool = catalog.find((item) => item.name === name);
      assert.deepEqual(tool?._meta?.ui,
        index > 0 ? { visibility: ["app"] } : { resourceUri: pickerUri, visibility: ["model"] });
      assert.equal(tool?._meta?.["ui/resourceUri"], index === 0 ? pickerUri : undefined);
    }
    const resource = z.object({ contents: z.array(z.object({ uri: z.string(), text: z.string(), mimeType: z.string() })) })
      .parse(await fixture.rpc("resources/read", { uri: pickerUri }));
    assert.deepEqual(resource.contents, [{ uri: pickerUri, text: pickerHtml,
      mimeType: "text/html;profile=mcp-app" }]);
    await expectStatus("open_z5_picker", { version }, "INSUFFICIENT_SCOPE", "reader");

    const padded = Buffer.alloc(256 * 1024);
    bytes.copy(padded);
    const first = transfer(await start(), "original", padded);
    const firstChunk = first.chunk(0);
    await expectStatus("append_z5_chunk", firstChunk, "INSUFFICIENT_SCOPE", "reader");
    await expectStatus("append_z5_chunk", firstChunk, "VALIDATION_FAILED", "other");
    await expectStatus("append_z5_chunk", first.chunk(chunkBytes), "VALIDATION_FAILED");
    await expectStatus("append_z5_chunk", { ...firstChunk, data: "AA=A" }, "VALIDATION_FAILED");
    const oversized = await fixture.rpc("tools/call", { name: "append_z5_chunk",
      arguments: { ...firstChunk, size: padded.length + 1 } });
    assert.ok(z.object({ isError: z.literal(true) }).safeParse(oversized).success);
    for (const offset of [0, 0, chunkBytes, 2 * chunkBytes, 3 * chunkBytes, 4 * chunkBytes, 5 * chunkBytes]) {
      assert.equal(uploadProgress.parse(await fixture.call("append_z5_chunk", first.chunk(offset))).next_offset,
        Math.min(padded.length, offset + chunkBytes));
      if (offset === 0) {
        await expectStatus("finish_z5_upload", first.credentials, "VALIDATION_FAILED");
        const changed = Buffer.alloc(chunkBytes, 1).toString("base64");
        const conflict = await fixture.call("append_z5_chunk", { ...firstChunk, data: changed });
        assert.equal(z.object({ subtype: z.string() }).parse(conflict).subtype, "IDEMPOTENCY_CONFLICT");
      }
    }
    const upload = fixture.service.uploadBeta.bind(fixture.service);
    fixture.service.uploadBeta = (...args) => {
      fixture.service.uploadBeta = upload;
      assert.equal(args[1], first.identity.upload_id);
      return Promise.resolve(failure("ABORTED", "The worker timed out.", "same_request"));
    };
    await expectStatus("finish_z5_upload", first.credentials, "ABORTED");
    assert.equal(uploadProgress.parse(await fixture.call("get_z5_upload_status", first.identity)).next_offset, padded.length);
    const original = uploadComplete.parse(await fixture.call("finish_z5_upload", first.credentials));
    assert.equal(original.choice, "original");
    assert.equal(original.room_tracking, "checkpoint_only");
    const originalPage = "/private-session?" + new URLSearchParams(original.adventure).toString();
    assert.match(await (await fixture.get(originalPage)).text(), /Room tracking is unverified/u);
    assert.deepEqual(await fixture.call("finish_z5_upload", first.credentials), original);
    await expectStatus("get_z5_upload_status", first.identity, "VALIDATION_FAILED", "other");
    const committed = fixture.service.recoverBetaUpload(owner, first.identity.upload_id, first.identity.choice, first.identity.sha256);
    assert.ok(committed.ok);
    const pool = inlineZ5Upload({ uploadBeta: () => Promise.resolve(committed), recoverBetaUpload: () => committed }, () => now);
    const cachedToken = pool.issue(owner);
    assert.ok(cachedToken);
    const cached = transfer(cachedToken, "original", bytes.subarray(0, 64));
    assert.ok(pool.append(owner, cached.chunk(0)).ok);
    assert.ok((await pool.finish(owner, cached.credentials)).ok);
    for (let index = 0; index < 3; index++) assert.ok(pool.issue(OwnerId.parse("owner:pending-" + index)));
    assert.ok(pool.issue(other));
    assert.equal(pool.issue(OwnerId.parse("owner:over-capacity")), undefined);
    assert.ok(pool.status(owner, cached.identity).ok);
    const opening = context.parse(await fixture.call("get_turn_context", { version, ...original.adventure })).context;
    assert.equal(opening.state, "active");
    assert.equal(opening.adventure?.version, "original");
    const turn = await fixture.call("play_adventure_turn", { version, target: { ...opening.head, request_id: "request:inline-look" },
      action: { kind: "play", input: { kind: "line", text: "look" } } });
    assert.ok(receipt.parse(turn).receipt.native_output[0]);

    const aborted = transfer(await start());
    await expectStatus("append_z5_chunk", aborted.chunk(0), "UPLOAD_PROGRESS");
    await expectStatus("cancel_z5_upload", { version, upload_id: aborted.identity.upload_id,
      capability: aborted.credentials.capability }, "UPLOAD_CANCELLED");
    await expectStatus("finish_z5_upload", aborted.credentials, "VALIDATION_FAILED");
    const expired = transfer(await start());
    await expectStatus("append_z5_chunk", expired.chunk(0), "UPLOAD_PROGRESS");
    now += 5 * 60 * 1000;
    await expectStatus("finish_z5_upload", expired.credentials, "VALIDATION_FAILED");

    const edit = transfer(await start(), "edit");
    for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
      await expectStatus("append_z5_chunk", edit.chunk(offset), "UPLOAD_PROGRESS");
    }
    const draft = uploadComplete.parse(await fixture.call("finish_z5_upload", edit.credentials));
    assert.equal(draft.choice, "edit");
    assert.equal(draft.room_tracking, "unavailable");
    assert.equal(context.parse(await fixture.call("get_turn_context", { version, ...draft.adventure })).context.state, "draft");
    const twoRoom = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
    const qualified = transfer(await start(), "original", twoRoom);
    for (let offset = 0; offset < twoRoom.length; offset += chunkBytes) {
      await expectStatus("append_z5_chunk", qualified.chunk(offset), "UPLOAD_PROGRESS");
    }
    const qualifiedOriginal = uploadComplete.parse(await fixture.call("finish_z5_upload", qualified.credentials));
    assert.equal(qualifiedOriginal.room_tracking, "qualified");
    assert.deepEqual(Object.keys(qualifiedOriginal).sort(), ["adventure", "choice", "room_tracking", "status"]);
    const interrupted = transfer(await start());
    await expectStatus("append_z5_chunk", interrupted.chunk(0), "UPLOAD_PROGRESS");
    await fixture.close();
    fixture = await openService();
    assert.deepEqual(await fixture.call("get_z5_upload_status", first.identity), original);
    assert.match(await (await fixture.get(originalPage)).text(), /Room tracking is unverified/u);
    assert.deepEqual(await fixture.call("get_z5_upload_status", edit.identity), draft);
    assert.deepEqual(await fixture.call("get_z5_upload_status", qualified.identity), qualifiedOriginal);
    await expectStatus("get_z5_upload_status", { ...first.identity, sha256: "0".repeat(64) }, "VALIDATION_FAILED");
    await expectStatus("get_z5_upload_status", interrupted.identity, "VALIDATION_FAILED");
    await expectStatus("finish_z5_upload", interrupted.credentials, "VALIDATION_FAILED");
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

const pickerResponse = z.object({ structuredContent: z.object({ result: z.unknown() }) });

void test("inline Z5 picker reuses only the expired slot at capacity", () => {
  const start = 1_000;
  let now = start;
  const unexpectedServiceCall = () => assert.fail("Staging must not call the upload service.");
  const pool = inlineZ5Upload({ uploadBeta: unexpectedServiceCall, recoverBetaUpload: unexpectedServiceCall }, () => now);
  const bytes = Buffer.alloc(64);
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  const stage = (player: z.infer<typeof OwnerId>) => {
    const capability = pool.issue(player);
    assert.ok(capability);
    const identity = { upload_id: randomUUID(), choice: "original" as const, sha256 };
    const segment = { ...identity, capability, offset: 0, size: bytes.length,
      data: bytes.subarray(0, 4).toString("base64") };
    assert.equal(take(pool.append(player, segment)).next_offset, 4);
    return { player, identity, segment };
  };

  const oldest = stage(owner);
  now++;
  const remaining = [other, OwnerId.parse("owner:third"), OwnerId.parse("owner:fourth")].map(stage);
  const waiting = OwnerId.parse("owner:waiting");
  const staged = { ok: true, value: { status: "UPLOAD_PROGRESS", next_offset: 4 } };
  const oldestExpiry = start + 5 * 60 * 1000;
  now = oldestExpiry - 1;
  assert.equal(pool.issue(waiting), undefined);
  assert.deepEqual(pool.status(oldest.player, oldest.identity), staged);

  now = oldestExpiry;
  stage(waiting);
  const expired = pool.append(oldest.player, oldest.segment);
  assert.ok(!expired.ok);
  assert.equal(expired.error.status, "VALIDATION_FAILED");
  assert.equal(pool.issue(oldest.player), undefined);
  for (const { player, identity, segment } of remaining) {
    assert.deepEqual(pool.status(player, identity), staged);
    assert.equal(take(pool.append(player, { ...segment, offset: 4 })).next_offset, 8);
  }
});

void test("inline Z5 upload rolls back an interrupted SQLite publication and retries once", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-inline-z5-publication-"));
  const path = join(directory, "fixture.sqlite");
  const open = () => harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true, true);
  let fixture = await open();
  t.after(async () => {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const bytes = storyBytes();
  const existing = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", bytes));
  const publicationState = () => {
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      const tables = ["private_stories", "beta_adventures", "fixture_records", "active_lineage", "active_lineage_meta", "story_profiles"];
      return Object.fromEntries(tables.map((table) => [table, database.prepare("SELECT * FROM " + table + " ORDER BY rowid").all()]));
    } finally { database.close(); }
  };
  const before = [fixtureRows(path), publicationState()];
  const writes = t.mock.method(SQLiteTurns.prototype, "saveFixtureRecord");
  const database = new DatabaseSync(path);
  try {
    // Fail the final session marker only after the story and published head have been staged.
    database.exec(`CREATE TRIGGER test_fail_inline_publication BEFORE INSERT ON fixture_records
      WHEN NEW.area = 'session'
        AND EXISTS (SELECT 1 FROM private_stories WHERE branch = NEW.key)
        AND EXISTS (SELECT 1 FROM heads JOIN checkpoints ON checkpoints.id = heads.checkpoint
                    WHERE heads.branch = NEW.key AND checkpoints.published = 1)
        AND EXISTS (SELECT 1 FROM active_lineage_meta WHERE branch = NEW.key)
      BEGIN SELECT RAISE(ABORT, 'test upload publication failure'); END`);
  } finally { database.close(); }

  const launch = await fixture.rpc("tools/call", { name: "open_z5_picker", arguments: { version } });
  const picker = z.object({ _meta: z.object({ upload_capability: z.string() }) }).parse(launch);
  const identity = { version, upload_id: randomUUID(), choice: "original", sha256: createHash("sha256").update(bytes).digest("hex") };
  const finish = { ...identity, capability: picker._meta.upload_capability };
  for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
    const chunk = bytes.subarray(offset, offset + chunkBytes);
    assert.equal(uploadProgress.parse(await fixture.call("append_z5_chunk", {
      ...finish, offset, size: bytes.length, data: chunk.toString("base64"),
    })).next_offset, offset + chunk.length);
  }
  const failed = z.object({ status: z.string(), retry: z.string() }).parse(await fixture.call("finish_z5_upload", finish));
  assert.deepEqual(failed, { status: "ABORTED", retry: "same_request" });
  const failedMarker = writes.mock.calls.find(({ arguments: [area] }) => area === "session");
  assert.match(String(failedMarker?.error), /test upload publication failure/u);
  assert.deepEqual([fixtureRows(path), publicationState()], before);
  assert.equal(uploadProgress.parse(await fixture.call("get_z5_upload_status", identity)).next_offset, bytes.length);

  const recoveredDatabase = new DatabaseSync(path);
  try { recoveredDatabase.exec("DROP TRIGGER test_fail_inline_publication"); } finally { recoveredDatabase.close(); }
  const opened = uploadComplete.parse(await fixture.call("finish_z5_upload", finish));
  assert.notEqual(opened.adventure.session_id, existing.original.session_id);
  const committed = publicationState();
  assert.equal(committed["beta_adventures"]?.length, 2);
  const committedRows = fixtureRows(path);
  assert.deepEqual(await fixture.call("finish_z5_upload", finish), opened);
  assert.deepEqual([fixtureRows(path), publicationState()], [committedRows, committed]);
  await fixture.close();
  fixture = await open();
  // Startup deliberately invalidates old authority epochs. The upload receipt and publication still survive.
  const reopenedRows = fixtureRows(path);
  assert.deepEqual(await fixture.call("get_z5_upload_status", identity), opened);
  assert.deepEqual([fixtureRows(path), publicationState()], [reopenedRows, committed]);
});

void test("inline Z5 picker Upload & open recovers a lost finish response without replaying chunks", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-picker-lost-finish-"));
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true, true);
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  let original: z.infer<typeof uploadComplete> | undefined;
  try {
    const launch = await fixture.rpc("tools/call", { name: "open_z5_picker", arguments: { version } });
    const card = mountPicker(launch, async (request) => {
      calls.push(request);
      const response = await fixture.rpc("tools/call", request);
      if (request.name === "finish_z5_upload" && !original) {
        original = uploadComplete.parse(pickerResponse.parse(response).structuredContent.result);
        throw new Error("The host lost the finish response after the adventure committed.");
      }
      return response;
    });
    card.select(storyBytes());
    card.submit();
    await card.waitFor(() => !card.check.hidden && !card.upload.disabled);
    assert.ok(original);
    const finish = calls.at(-1);
    assert.equal(finish?.name, "finish_z5_upload");
    const retryStart = calls.length;

    card.submit();
    await card.waitFor(() => !card.opening.hidden || card.status.textContent.includes("Ask to reopen the picker"));
    assert.equal(card.continue.hidden, false, card.status.textContent);
    assert.match(card.status.textContent, /Room tracking is unverified/u);
    assert.deepEqual(calls.slice(retryStart).map(({ name }) => name), ["get_z5_upload_status", "get_turn_context"]);
    const { version: sentVersion, upload_id, choice, sha256 } = finish.arguments;
    assert.deepEqual(calls[retryStart]?.arguments, { version: sentVersion, upload_id, choice, sha256 });
    assert.deepEqual(calls[retryStart + 1]?.arguments, { version, ...original.adventure });
    const db = new DatabaseSync(join(directory, "fixture.sqlite"), { readOnly: true });
    try {
      assert.deepEqual(db.prepare("SELECT session, upload_request FROM beta_adventures").all()
        .map(({ session, upload_request }) => ({ session, upload_request })),
      [{ session: original.adventure.session_id, upload_request: upload_id }]);
    } finally {
      db.close();
    }
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("inline Z5 picker reopens a partial transfer before expiry and preserves a finish in progress", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-picker-reopen-"));
  let now = Date.now();
  const fixture = await harness(directory, true, undefined, "native-z5", () => now, true, false, undefined, true, true);
  const open = () => fixture.rpc("tools/call", { name: "open_z5_picker", arguments: { version } });
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  const finishGate = Promise.withResolvers<void>();
  const send = (request: (typeof calls)[number]) => fixture.rpc("tools/call", request);
  try {
    const padded = Buffer.alloc(chunkBytes + storyBytes().length);
    storyBytes().copy(padded);
    let partialResponse: unknown;
    const first = mountPicker(await open(), async (request) => {
      calls.push(request);
      partialResponse = await send(request);
      throw new Error("The card closed after staging its first chunk.");
    });
    first.select(padded);
    first.submit();
    await first.waitFor(() => !first.check.hidden && !first.upload.disabled);
    assert.equal(uploadProgress.parse(pickerResponse.parse(partialResponse).structuredContent.result).next_offset, chunkBytes);
    const [stale] = calls;
    assert.equal(calls.length, 1);
    assert.equal(stale?.name, "append_z5_chunk");

    now += 5 * 60 * 1_000 - 1;
    const uploadBeta = fixture.service.uploadBeta.bind(fixture.service);
    let finishing = false;
    fixture.service.uploadBeta = async (...args) => {
      finishing = true;
      await finishGate.promise;
      return uploadBeta(...args);
    };
    const replacement = mountPicker(await open(), send);
    replacement.select(padded);
    replacement.submit();
    await replacement.waitFor(() => finishing || replacement.status.textContent.includes("reopen the picker"));
    assert.ok(finishing, replacement.status.textContent);
    assert.equal(outcome.parse(await fixture.call(stale.name, stale.arguments)).status, "VALIDATION_FAILED");
    const duringFinish = mountPicker(await open(), send);
    assert.equal(duringFinish.upload.disabled, true);
    finishGate.resolve();
    await replacement.waitFor(() => !replacement.opening.hidden);
    assert.equal(replacement.continue.hidden, false);
    assert.match(replacement.status.textContent, /^Your Original adventure is ready\. Room tracking is unverified/u);
  } finally {
    finishGate.resolve();
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("#123 qualified generic aliases follow visible and carried objects in Modified Play", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-visible-aliases-"));
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  t.after(async () => {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const story = readFileSync(new URL("../../tests/fixtures/zmachine/visible-aliases/visible-aliases.z5", import.meta.url));
  const { original, modified } = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", story));
  const read = async (scope: typeof original, caller = "owner") =>
    context.parse(await fixture.call("get_turn_context", { version, ...scope }, caller)).context;
  const originalContext = await read(original);
  assert.equal(originalContext.native_inspection?.object_visibility, "withheld");
  assert.deepEqual(originalContext.native_inspection?.visible_objects, []);

  assert.equal((await fixture.post("/beta-version", { ...original, version: "edit" })).status, 303);
  const draft = await read(modified);
  const edit = {
    version, target: { ...draft.head, request_id: "request:visible-aliases-scene" },
    action: { kind: "presentation.scene", name: "Glass Atrium" },
  };
  const stage = prepared.parse(await fixture.call("prepare_turn", edit));
  await fixture.approve(stage);
  assert.equal(receipt.parse(await fixture.call("commit_turn", { ...edit, ...stage })).receipt.status, "COMMITTED");
  assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);

  const aliases = (value: Context) => {
    assert.equal(value.mode, "PLAY");
    assert.equal(value.native_vocabulary, undefined);
    assert.equal(value.native_inspection?.object_visibility, "verified");
    assert.doesNotMatch(JSON.stringify(value), /ivory|cipher|cryptic/u);
    const lists = z.object({
      visible_objects: z.array(z.object({ name: z.string(), synonyms: z.array(z.string()) })),
      inventory: z.array(z.object({ name: z.string(), synonyms: z.array(z.string()) })),
    }).parse(value.native_inspection);
    return { visible: lists.visible_objects, inventory: lists.inventory };
  };
  const lamp = { name: "copper lamp", synonyms: ["copper", "lamp", "beacon"] };
  const spool = { name: "woven spool", synonyms: ["woven", "spool", "bobbin"] };
  const opening = await read(modified);
  assert.deepEqual(aliases(opening), { visible: [lamp], inventory: [] });
  assert.doesNotMatch(JSON.stringify(opening), /woven|spool|bobbin/u);
  const foreign = await fixture.call("get_turn_context", { version, ...modified }, "other");
  assert.equal(outcome.parse(foreign).status, "VALIDATION_FAILED");
  assert.doesNotMatch(JSON.stringify(foreign), /beacon|cryptic|bobbin/u);

  const play = async (text: string) => {
    const current = await read(modified);
    const result = receipt.parse(await fixture.call("play_adventure_turn", {
      version, target: { ...current.head, request_id: "request:visible-aliases-" + randomUUID() },
      action: { kind: "play", input: { kind: "line", text } },
    })).receipt;
    assert.equal(result.status, "COMMITTED");
    return read(modified);
  };
  const carried = await play("take beacon");
  assert.deepEqual(aliases(carried), { visible: [], inventory: [lamp] });
  assert.doesNotMatch(JSON.stringify(carried), /woven|spool|bobbin/u);

  const stale = await fixture.call("get_turn_context", { version, ...modified, expected_head: opening.head });
  assert.equal(outcome.parse(stale).status, "STALE_REVISION");
  assert.doesNotMatch(JSON.stringify(stale), /beacon|cryptic|bobbin/u);
  const gallery = await play("east");
  assert.deepEqual(aliases(gallery), { visible: [spool], inventory: [lamp] });
  assert.deepEqual(aliases(await play("west")), { visible: [], inventory: [lamp] });
  assert.deepEqual((await read(original)).native_inspection?.inventory, []);
});

void test("#123 restored aliases use the saved checkpoint across a cold StoryProfile read", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-restored-aliases-"));
  const path = join(directory, "fixture.sqlite");
  const open = () => harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  let fixture = await open();
  t.after(async () => {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const story = readFileSync(new URL("../../tests/fixtures/zmachine/visible-aliases/visible-aliases.z5", import.meta.url));
  const { original, modified } = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", story));
  const scope = { owner_id: owner, ...modified };
  const ref = { version, ...modified };
  const read = async () => context.parse(await fixture.call("get_turn_context", ref)).context;
  assert.equal((await fixture.post("/beta-version", { ...original, version: "edit" })).status, 303);
  const edit = {
    version, target: { ...(await read()).head, request_id: "request:restore-aliases-scene" },
    action: { kind: "presentation.scene", name: "Glass Atrium" },
  };
  const stage = prepared.parse(await fixture.call("prepare_turn", edit));
  await fixture.approve(stage);
  assert.equal(receipt.parse(await fixture.call("commit_turn", { ...edit, ...stage })).receipt.status, "COMMITTED");
  assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);

  const play = async (text: string, request_id: string) => {
    const current = await read();
    const result = receipt.parse(await fixture.call("play_adventure_turn", {
      version, target: { ...current.head, request_id },
      action: { kind: "play", input: { kind: "line", text } },
    })).receipt;
    assert.equal(result.status, "COMMITTED");
    return read();
  };
  const saved = await play("take beacon", "request:restore-aliases-take");
  assert.equal(saved.native_inspection?.object_visibility, "verified");
  assert.deepEqual(saved.native_inspection.inventory.map(({ synonyms }) => synonyms), [["copper", "lamp", "beacon"]]);
  const savedImage = publishedImage(path, scope);
  const save_id = await saveCombined(fixture, saved.head, "request:restore-aliases-save");
  const gallery = await play("east", "request:restore-aliases-east");
  assert.deepEqual(gallery.native_inspection?.visible_objects.map(({ synonyms }) => synonyms), [["woven", "spool", "bobbin"]]);
  assert.notDeepEqual(gallery.native_inspection?.room, saved.native_inspection.room);

  const profiles = () => {
    const db = new DatabaseSync(path, { readOnly: true });
    try { return db.prepare("SELECT * FROM story_profiles ORDER BY branch").all(); }
    finally { db.close(); }
  };
  const retained = profiles();
  assert.equal(retained.length, 1);
  const restore = await fixture.post("/beta-load", { ...gallery.head, save_id, request_id: "request:restore-aliases-load" });
  assert.equal(restore.status, 303);
  const restored = await read();
  assert.notEqual(restored.head.generation_id, gallery.head.generation_id);
  assert.deepEqual(restored.restored_from, saved.head);
  assert.deepEqual(restored.native_inspection, saved.native_inspection);
  assert.doesNotMatch(JSON.stringify(restored), /ivory|cipher|cryptic|woven|spool|bobbin/u);
  const restoredImage = publishedImage(path, scope);
  assert.deepEqual(restoredImage.native, savedImage.native);
  assert.deepEqual(restoredImage.checkpoint.clocks, savedImage.checkpoint.clocks);
  assert.deepEqual(profiles(), retained);

  await fixture.close();
  fixture = await open();
  const stale = await fixture.call("get_turn_context", { ...ref, expected_head: gallery.head });
  assert.equal(outcome.parse(stale).status, "STALE_REVISION");
  assert.doesNotMatch(JSON.stringify(stale), /beacon|cryptic|bobbin/u);
  const cold = await read();
  assert.deepEqual(cold.head, restored.head);
  assert.deepEqual(cold.native_inspection, saved.native_inspection);
  assert.doesNotMatch(JSON.stringify(cold), /ivory|cipher|cryptic|woven|spool|bobbin/u);
  assert.deepEqual(publishedImage(path, scope), restoredImage);
  assert.deepEqual(profiles(), retained);
});

void test("StoryProfile write rollback preserves the upload response and bounded hot reuse", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-story-profile-rollback-"));
  const path = join(directory, "fixture.sqlite");
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  const writes = t.mock.method(SQLiteTurns.prototype, "writeStoryProfile");
  try {
    const database = new DatabaseSync(path);
    try {
      database.exec("CREATE TRIGGER fault_story_profile BEFORE INSERT ON story_profiles " +
        "BEGIN SELECT RAISE(ROLLBACK, 'simulated cache write failure'); END");
    } finally { database.close(); }
    const request = randomUUID();
    const bytes = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
    const opened = take(await fixture.service.uploadBeta(owner, request, "original", bytes));
    assert.equal(opened.context?.native_inspection?.object_visibility, "withheld");
    assert.equal(writes.mock.callCount(), 1);
    const again = take(await fixture.service.uploadBeta(owner, request, "original", bytes));
    assert.deepEqual(again.original, opened.original);
    const reply = context.parse(await fixture.call("get_turn_context", { version, ...opened.original })).context;
    assert.equal(reply.native_inspection?.object_visibility, "withheld");
    assert.equal(writes.mock.callCount(), 1);
    const observer = new DatabaseSync(path, { readOnly: true });
    try {
      assert.equal(observer.prepare("SELECT COUNT(*) AS count FROM private_stories").get()?.count, 1);
      assert.equal(observer.prepare("SELECT COUNT(*) AS count FROM story_profiles").get()?.count, 0);
    } finally { observer.close(); }
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("StoryProfile survives v6 migration and restart and follows confirmed adventure deletion", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-story-profile-"));
  const db = join(directory, "fixture.sqlite");
  const open = () => harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  const bytes = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
  const forget = t.mock.method(Z5StoryIndexCache.prototype, "forget");
  let fixture = await open();
  const count = () => {
    const observer = new DatabaseSync(db, { readOnly: true });
    try { return observer.prepare("SELECT COUNT(*) AS count FROM story_profiles").get()?.count; }
    finally { observer.close(); }
  };
  const inspect = async (scope: { session_id: string; branch_id: string }, actor = "owner") =>
    context.parse(await fixture.call("get_turn_context", { version, ...scope, purpose: "native_vocabulary" }, actor)).context;
  try {
    const request = randomUUID();
    const [a, duplicate] = (await Promise.all([
      fixture.service.uploadBeta(owner, request, "original", bytes),
      fixture.service.uploadBeta(owner, request, "original", bytes),
    ])).map(take);
    assert.ok(a && duplicate);
    assert.deepEqual(duplicate.original, a.original);
    assert.equal(a.room_tracking, "qualified");
    assert.equal(take(fixture.service.betaDetails({ owner_id: owner, ...a.modified })).room_tracking, "unknown");
    const adventurePage = "/private-session?" + new URLSearchParams(a.original).toString();
    assert.match(await (await fixture.get(adventurePage)).text(), /Room tracking is qualified/u);
    assert.equal((await fixture.get(adventurePage, "other")).status, 404);
    assert.equal(count(), 1);
    const b = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", bytes));
    const c = take(await fixture.service.uploadBeta(other, randomUUID(), "original", bytes));
    assert.equal(count(), 3);

    await fixture.close();
    const legacy = new DatabaseSync(db);
    try {
      legacy.exec("DROP TABLE story_profiles; PRAGMA user_version=6; " +
        "CREATE TRIGGER fault_story_profile_migration BEFORE UPDATE ON coordinator " +
        "BEGIN SELECT RAISE(ABORT, 'simulated startup migration failure'); END");
      assert.throws(() => new SQLiteTurns(db), /simulated startup migration failure/u);
      assert.equal(legacy.prepare("PRAGMA user_version").get()?.user_version, 6);
      assert.equal(legacy.prepare("SELECT name FROM sqlite_schema WHERE name='story_profiles'").get(), undefined);
      assert.equal(legacy.prepare("SELECT COUNT(*) AS count FROM private_stories").get()?.count, 3);
      assert.equal(legacy.prepare("SELECT COUNT(*) AS count FROM heads").get()?.count, 3);
      legacy.exec("DROP TRIGGER fault_story_profile_migration");
    } finally { legacy.close(); }
    fixture = await open();
    assert.equal(count(), 0);
    const first = await inspect(a.original);
    assert.equal(first.adventure?.room_tracking, "qualified");
    assert.match(await (await fixture.get(adventurePage)).text(), /Room tracking is qualified/u);
    assert.equal(first.native_inspection?.object_visibility, "withheld");
    assert.deepEqual(first.native_inspection?.visible_objects, []);
    assert.equal(first.native_vocabulary, undefined);
    assert.equal(Object.hasOwn(first.native_inspection ?? {}, "fingerprint"), false);
    assert.equal(count(), 1);
    assert.equal((await fixture.post("/beta-version", { ...a.original, version: "edit" })).status, 303);
    assert.equal(count(), 1);
    await inspect(b.original);
    await inspect(c.original, "other");
    assert.equal(count(), 3);
    const deleteA = { ...a.modified, confirmed: "yes" };
    assert.equal((await fixture.post("/private-delete", deleteA, "other")).status, 404);
    assert.equal(forget.mock.callCount(), 0);
    assert.equal((await fixture.post("/private-delete", deleteA)).status, 200);
    assert.equal(forget.mock.callCount(), 1);
    const [eviction] = forget.mock.calls;
    assert.ok(eviction);
    assert.match(eviction.arguments[0] ?? "", new RegExp(a.original.branch_id, "u"));
    assert.equal(count(), 2);
    for (const ref of [a.original, a.modified]) {
      assert.equal(outcome.parse(await fixture.call("get_turn_context", { version, ...ref })).status, "VALIDATION_FAILED");
    }

    await fixture.close();
    const database = new SQLiteTurns(db);
    try {
      const aKey = branchKey({ owner_id: owner, ...a.original });
      const bKey = branchKey({ owner_id: owner, ...b.original });
      const sha = createHash("sha256").update(bytes).digest("hex");
      database.transaction(() => {
        assert.equal(database.writeStoryProfile(aKey, bytes, sha, "stale-build", 1, "{}"), false);
        assert.equal(database.writeStoryProfile(bKey, bytes, "0".repeat(64), "stale-build", 1, "{}"), false);
      });
      assert.equal(count(), 2);
    } finally { database.close(); }

    // A cold coordinator must read valid rows without trying to write replacements.
    const writes = t.mock.method(SQLiteTurns.prototype, "writeStoryProfile");
    const reads = t.mock.method(SQLiteTurns.prototype, "readStoryProfile");
    fixture = await open();
    assert.equal((await inspect(b.original)).native_inspection?.object_visibility, "withheld");
    assert.equal((await inspect(c.original, "other")).native_inspection?.object_visibility, "withheld");
    assert.equal(writes.mock.callCount(), 0);
    assert.equal(reads.mock.callCount(), 2);
    for (const { result } of reads.mock.calls) {
      assert.ok(typeof result === "string");
      const persisted: unknown = JSON.parse(result);
      assert.ok(persisted && typeof persisted === "object" && "fingerprint" in persisted);
      assert.deepEqual(persisted.fingerprint, {
        release: 1, serial: "261215", library: "inform6_standard", library_version: "6.12.8",
        turn_counter_global: 13, parser_profile: "inform_standard",
      });
    }
    await inspect(b.original);
    await inspect(c.original, "other");
    assert.equal(reads.mock.callCount(), 2);
    assert.equal(count(), 2);
    const invalidStory = await fixture.service.uploadBeta(owner, randomUUID(), "original", Buffer.alloc(64));
    assert.equal(invalidStory.ok, false);
    assert.equal(count(), 2);

    await fixture.close();
    const damaged = new DatabaseSync(db);
    try {
      const bKey = branchKey({ owner_id: owner, ...b.original });
      assert.equal(damaged.prepare("UPDATE story_profiles SET body_sha256=? WHERE branch=?")
        .run("x".repeat(600_000), bKey).changes, 1);
    } finally { damaged.close(); }
    const returnedChecksumLengths: (number | undefined)[] = [];
    const prepare = Object.getOwnPropertyDescriptor(DatabaseSync.prototype, "prepare")?.value as DatabaseSync["prepare"] | undefined;
    assert.ok(prepare);
    const statements = t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
      const statement = prepare.call(this, sql);
      if (sql.startsWith("SELECT body,body_sha256 FROM story_profiles")) {
        const get = statement.get.bind(statement);
        t.mock.method(statement, "get", (...args: Parameters<typeof statement.get>) => {
          const result = get(...args);
          returnedChecksumLengths.push(typeof result?.body_sha256 === "string" ? result.body_sha256.length : undefined);
          return result;
        });
      }
      return statement;
    });
    fixture = await open();
    await inspect(b.original);
    assert.deepEqual(returnedChecksumLengths, [undefined]);
    assert.equal(writes.mock.callCount(), 1);
    statements.mock.restore();
    await fixture.close();
    fixture = await open();
    await inspect(b.original);
    assert.equal(writes.mock.callCount(), 1);
    assert.equal(count(), 2);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("private Z5 beta starts Original and restores the owner's selected version after restart", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-private-beta-"));
  const openService = () => harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  let fixture = await openService();
  const catalog = z.object({ tools: z.array(z.object({ name: z.string(), annotations: z.object({ destructiveHint: z.boolean() }) })) });
  const refSchema = z.object({ session_id: z.string(), branch_id: z.string() });
  const uploadSchema = z.object({ ok: z.literal(true), value: z.object({ original: refSchema, modified: refSchema }) });
  try {
    const tools = catalog.parse(await fixture.rpc("tools/list", {})).tools;
    assert.ok(!tools.some(({ name }) => name === "open_z5_picker"));
    assert.equal(tools.find(({ name }) => name === "play_adventure_turn")?.annotations.destructiveHint, false);
    const headers = { "x-upload-purpose": "beta-original", "x-import-request": randomUUID() };
    const bytes = process.env.ZIRP_BETA_ACCEPTANCE_Z5 ? readFileSync(process.env.ZIRP_BETA_ACCEPTANCE_Z5) : storyBytes();
    const upload = await fixture.upload("/private-story", bytes, "owner", headers);
    assert.equal(upload.status, 200, await upload.clone().text());
    const { original, modified } = uploadSchema.parse(await upload.json()).value;
    assert.deepEqual(uploadSchema.parse(await (await fixture.upload("/private-story", bytes, "owner", headers)).json()).value, { original, modified });
    const originalRef = { version, ...original };
    const read = async () => context.parse(await fixture.call("get_turn_context", originalRef)).context;
    const opening = await read();
    assert.equal(opening.state, "active");
    assert.equal(opening.mode, "PLAY");
    assert.equal(opening.pending_input, "line");
    assert.equal(opening.native?.opening.command, null);
    assert.equal(opening.native?.projection, null);
    assert.equal(opening.adventure?.version, "original");
    assert.ok(opening.native_latest?.[0]);
    assert.equal(outcome.parse(await fixture.call("get_turn_context", originalRef, "other")).status, "VALIDATION_FAILED");

    async function move(head: Context["head"], text: string, request_id = "request:" + randomUUID()) {
      const args = { version, target: { ...head, request_id }, action: { kind: "play", input: { kind: "line", text } } };
      const [first, second] = await Promise.all([fixture.call("play_adventure_turn", args), fixture.call("play_adventure_turn", args)]);
      const result = receipt.parse(first).receipt;
      assert.deepEqual(receipt.parse(second).receipt, result);
      const conflict = await fixture.call("play_adventure_turn", { ...args, action: { kind: "play", input: { kind: "line", text: "zzz" } } });
      assert.equal(z.object({ subtype: z.string() }).parse(conflict).subtype, "IDEMPOTENCY_CONFLICT");
      return result;
    }
    const denied = await fixture.call("play_adventure_turn", { version, target: { ...opening.head, request_id: "request:commit-only" },
      action: { kind: "play", input: { kind: "line", text: "look" } } }, "commit-only");
    assert.equal(outcome.parse(denied).status, "INSUFFICIENT_SCOPE");
    const refused = await move(opening.head, "xyzzy");
    assert.equal(refused.in_fiction_result, "unresolved");
    assert.ok(refused.native_output[0]);
    if (process.env.ZIRP_BETA_ACCEPTANCE_Z5) assert.match(refused.native_output[0], /not a verb/iu);
    const saved = await read();
    const save_id = await saveCombined(fixture, saved.head, "request:beta-save");
    const failedSave = await fixture.call("play_adventure_turn", { version, target: { ...saved.head, request_id: "request:story-file-save" },
      action: { kind: "play", input: { kind: "line", text: "save" } } });
    assert.match(z.object({ message: z.string() }).parse(failedSave).message, /game-managed save or restore/u);
    assert.deepEqual((await read()).head, saved.head);
    const browserMode = await fixture.post("/fixture-mode", { ...saved.head, request_id: "request:original-mode", command: "/edit" });
    assert.equal(browserMode.status, 404);
    const browserSource = await fixture.post("/fixture-source", { ...saved.head, request_id: "request:original-directive",
      purpose: "assignment", text: "Set the room label to Lantern Room." });
    assert.equal(browserSource.status, 404);
    const advanced = await move(saved.head, "look");
    await fixture.close();
    fixture = await openService();
    const resumed = await read();
    assert.equal(resumed.head.expected_revision, advanced.revision);
    assert.deepEqual(resumed.native_latest, advanced.native_output);
    const args = { ...resumed.head, save_id, request_id: "request:beta-load" };
    const before = await fixture.call("restore_session", { version, target: { ...resumed.head, request_id: args.request_id }, save_id });
    assert.equal(outcome.parse(before).status, "NEEDS_BROWSER_CONTROL");
    assert.deepEqual((await read()).head, resumed.head);
    assert.equal((await fixture.post("/beta-load", { ...args, csrf: "bad" })).status, 403);
    assert.equal((await fixture.post("/beta-load", args, "other")).status, 404);
    assert.equal((await fixture.post("/beta-load", { ...args, ...modified })).status, 404);
    const loaded = await fixture.post("/beta-load", args);
    assert.equal(loaded.status, 303, await loaded.clone().text());
    const restored = await read();
    assert.notEqual(restored.head.generation_id, resumed.head.generation_id);
    assert.deepEqual(restored.restored_from, saved.head);
    assert.deepEqual(restored.native_latest, refused.native_output);
    assert.equal((await fixture.post("/beta-load", args)).status, 303);
    assert.deepEqual((await read()).head, restored.head);
    assert.match(await (await fixture.get(loaded.headers.get("location") ?? "/missing")).text(), /Continued from saved revision/u);
    // A retained ChatGPT connection may still expose only the older turn tools.
    const fallback = { version, target: { ...restored.head, request_id: "request:beta-legacy-catalog" },
      action: { kind: "play", input: { kind: "line", text: "look" } } };
    const fallbackStage = z.object({ status: z.literal("PREPARED"), candidate_id: z.string(), diff_digest: z.string() })
      .parse(await fixture.call("prepare_turn", fallback));
    assert.deepEqual((await read()).head, restored.head);
    const fallbackCommit = { ...fallback, candidate_id: fallbackStage.candidate_id, diff_digest: fallbackStage.diff_digest };
    const fallbackReceipt = receipt.parse(await fixture.call("commit_turn", fallbackCommit)).receipt;
    assert.equal(fallbackReceipt.in_fiction_result, "unresolved");
    assert.deepEqual(fallbackReceipt.native_output, advanced.native_output);
    assert.deepEqual(receipt.parse(await fixture.call("commit_turn", fallbackCommit)).receipt, fallbackReceipt);
    assert.equal((await read()).head.expected_revision, fallbackReceipt.revision);
    await move((await read()).head, "quit");
    await move((await read()).head, "yes");
    const halted = await read();
    assert.equal(halted.pending_input, "halted");
    const reset = await fixture.post("/beta-load", { ...halted.head, save_id, request_id: "request:load-after-halt" });
    assert.equal(reset.status, 303, await reset.clone().text());
    assert.deepEqual((await read()).restored_from, saved.head);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("private Z5 beta commits a fixture edit only in Modified", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-private-beta-edit-"));
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  try {
    const result = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", storyBytes()));
    const original = { version, ...result.original };
    const originalContext = context.parse(await fixture.call("get_turn_context", original)).context;
    const saved = await saveCombined(fixture, originalContext.head, "request:original");
    const opened = await fixture.post("/beta-version", { ...result.original, version: "edit" });
    assert.equal(opened.status, 303, await opened.clone().text());
    const draft = context.parse(await fixture.call("get_turn_context", { version, ...result.modified })).context;
    assert.equal(draft.state, "draft");
    assert.equal(draft.mode, "EDITOR");
    assert.notEqual(draft.head.branch_id, original.branch_id);
    assert.equal((await fixture.post("/beta-version", { ...result.original, version: "modified" })).status, 404);
    const modified = await activateFixture(fixture, draft);
    const selected = await fixture.post("/beta-version", { ...result.original, version: "modified" });
    assert.equal(selected.status, 303, await selected.clone().text());
    const active = context.parse(await fixture.call("get_turn_context", modified)).context;
    assert.equal(active.mode, "PLAY");
    assert.equal(active.adventure?.version, "modified");
    assert.ok(active.facts.some(({ value }) => value === "Lantern Room"));
    const turn = { version, target: { ...active.head, request_id: "request:modified-look" }, action: { kind: "play", input: { kind: "line", text: "look" } } };
    assert.equal(receipt.parse(await fixture.call("play_adventure_turn", turn)).receipt.status, "COMMITTED");
    assert.equal((await fixture.post("/beta-version", { ...result.modified, version: "original" })).status, 303);
    assert.deepEqual(context.parse(await fixture.call("get_turn_context", original)).context, originalContext);
    const details = take(fixture.service.betaDetails({ owner_id: owner, ...result.original }));
    assert.deepEqual(details.saves.map(({ save_id }) => save_id), [saved]);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("generic Space commits once before an overlapping line-input checkpoint", async () => {
  // Build a small synthetic program on the redistributable fixture's tables.
  const bytes = storyBytes();
  const start = bytes.readUInt16BE(6);
  const staticBase = bytes.readUInt16BE(14);
  const buffer = staticBase - 1100;
  const parse = buffer + 2;
  bytes[buffer] = 20;
  Buffer.from([
    0xf6, 0x7f, 1, 0x10, // read_char 1 -> global 0
    0xe4, 0x0f, buffer >> 8, buffer & 255, parse >> 8, parse & 255, 0x11,
    0xe4, 0x0f, buffer >> 8, buffer & 255, parse >> 8, parse & 255, 0x12,
    0xba, // quit after the second line
  ]).copy(bytes, start);
  let checksum = 0;
  for (let i = 64; i < bytes.readUInt16BE(26) * 4; i++) checksum = (checksum + bytes[i]!) & 0xffff;
  bytes.writeUInt16BE(checksum, 28);

  const opening = runGeneric(bytes, { kind: "bootstrap" });
  assert.equal(genericView(opening.checkpoint).pending.kind, "character");
  const require = createRequire(import.meta.url);
  const { quetzalUmem } = require("../../experiments/vm-checkpoint/lib/checkpoint-format.js") as {
    quetzalUmem: (base64: string) => Buffer;
  };
  const vmEnvelope = z.object({ payload: z.object({ quetzalB64: z.string() }) });
  for (const value of ["\n", "\r"]) {
    const result = runGeneric(bytes, { kind: "execute", checkpoint: opening.checkpoint, input: { kind: "character", value } });
    const memory = quetzalUmem(vmEnvelope.parse(result.checkpoint.vm).payload.quetzalB64);
    assert.equal(memory.readUInt16BE(bytes.readUInt16BE(12)), 13, "Enter is stored as ZSCII 13");
    assert.equal(genericView(result.checkpoint).pending.kind, "line");
  }
  const moved = runGeneric(bytes, { kind: "execute", checkpoint: opening.checkpoint, input: { kind: "character", value: " " } });
  const recovered = runGeneric(bytes, { kind: "verify", checkpoint: moved.checkpoint });
  assert.deepEqual(recovered.checkpoint, moved.checkpoint);
  assert.equal(recovered.fingerprint, moved.fingerprint);
  assert.equal(genericView(moved.checkpoint).pending.kind, "line");

  const previous = take(await openNativeFixture(owner, bytes, true));
  previous.checkpoint.adapter_build = priorGlkAdapter;
  const executor = createNativeFixtureExecutor();
  const proposal = { mode: "PLAY", operations: [{ kind: "native.character", value: " " }] } as Parameters<NonNullable<typeof executor.project>>[1];
  const projection = take(executor.project(previous, proposal));
  assert.equal(projection?.identity.adapter_build, priorGlkAdapter);
  previous.checkpoint.adapter_build = priorOverlapAdapter;
  const stagedProjection = take(executor.project(previous, proposal));
  assert.equal(stagedProjection?.identity.adapter_build, priorOverlapAdapter);
  const previousFixture = take(await openNativeFixture(owner));
  const fixtureProposal = { mode: "PLAY", operations: [{ kind: "native.line", text: "look" }] } as Parameters<typeof executor.project>[1];
  for (const adapter of [priorGlkAdapter, priorOverlapAdapter]) {
    previousFixture.checkpoint.adapter_build = adapter;
    assert.equal(matchesCurrentNativeAdapter(adapter), true);
    assert.equal(take(executor.project(previousFixture, fixtureProposal))?.identity.adapter_build, adapter);
    assert.equal(lookupFixtureCapability({ ...nativeIdentity(), adapter_build: adapter }, "inspect.visible_objects", "line").ok, true);
  }

  const directory = mkdtempSync(join(tmpdir(), "zirp-overlapping-input-"));
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  try {
    const adventure = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", bytes)).original;
    const read = async () => context.parse(await fixture.call("get_turn_context", { version, ...adventure })).context;
    const before = await read();
    assert.equal(before.head.expected_revision, 0);
    assert.equal(before.pending_input, "character");
    const request = { version, target: { ...before.head, request_id: "request:overlap-space" },
      action: { kind: "play", input: { kind: "character", value: " " } } };
    const first = receipt.parse(await fixture.call("play_adventure_turn", request)).receipt;
    assert.equal(first.status, "COMMITTED");
    assert.deepEqual(receipt.parse(await fixture.call("play_adventure_turn", request)).receipt, first);
    const after = await read();
    assert.equal(after.head.expected_revision, 1);
    assert.equal(after.pending_input, "line");
    const next = { version, target: { ...after.head, request_id: "request:overlap-line" },
      action: { kind: "play", input: { kind: "line", text: "look" } } };
    assert.equal(receipt.parse(await fixture.call("play_adventure_turn", next)).receipt.status, "COMMITTED");
    assert.equal((await read()).head.expected_revision, 2);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
void test("generic Z5 preserves host and story-seeded randomness and recreates a character prompt", () => {
  const bytes = storyBytes();
  const first = runGeneric(bytes, { kind: "bootstrap" }).checkpoint;
  const command = (checkpoint: typeof first, text: string) =>
    runGeneric(bytes, { kind: "execute", checkpoint, input: { kind: "line", text } }).checkpoint;
  assert.equal(first.rng.vm_seed, 0);
  const unseeded = command(first, "roll");
  assert.notEqual(unseeded.rng.current, first.rng.current);
  assert.match(unseeded.observation.text, /\[F08:roll=[1-6]\]/u);
  assert.deepEqual(command(first, "roll"), unseeded);
  const seeded = command(unseeded, "seed 42");
  const next = command(seeded, "roll");
  assert.notEqual(next.rng.vm_seed, seeded.rng.vm_seed);
  assert.equal(next.rng.current, seeded.rng.current);
  assert.deepEqual(command(seeded, "roll"), next);
  const character = command(next, "menu");
  assert.equal(genericView(character).pending.kind, "character");
  assert.deepEqual(runGeneric(bytes, { kind: "verify", checkpoint: character }).checkpoint, character);
  const exited = runGeneric(bytes, { kind: "execute", checkpoint: character, input: { kind: "character", value: "b" } }).checkpoint;
  assert.match(exited.observation.text, /menu-choice=beta/u);
  assert.equal(genericView(exited).pending.kind, "line");
});

void test("generic Z5 reports upper-window cursor row separators", () => {
  const require = createRequire(import.meta.url);
  const { makeStory } = require("../../experiments/vm-checkpoint/test-support/state-support.cjs") as {
    makeStory: (name: string) => Buffer;
  };
  const bytes = makeStory("resize-grow");
  const opening = runGeneric(bytes, { kind: "bootstrap" });
  const moved = runGeneric(bytes, { kind: "execute", checkpoint: opening.checkpoint,
    input: { kind: "character", value: "x" } });
  const payload = z.object({ payload: z.object({ publishedOutput: z.object({ gridOutput: z.string() }) }) });
  const status = moved.checkpoint.observation.status;
  assert.ok(status.startsWith("\n"));
  assert.equal((status.match(/\n/gu) ?? []).length, 3);
  assert.equal(opening.checkpoint.observation.status + status, payload.parse(moved.checkpoint.vm).payload.publishedOutput.gridOutput);
  assert.deepEqual(runGeneric(bytes, { kind: "verify", checkpoint: moved.checkpoint }).checkpoint, moved.checkpoint);
});

void test("generic Z5 emits fresh status text and bounds shim history across continuations", () => {
  const bytes = storyBytes();
  const bootstrap = runGeneric(bytes, { kind: "bootstrap" }).checkpoint;
  let checkpoint = bootstrap;
  const recorded = z.object({ payload: z.object({ requestLog: z.array(z.unknown()),
    publishedOutput: z.object({ output: z.string(), gridOutput: z.string() }) }) });
  for (let move = 1; move <= 12; move++) {
    checkpoint = runGeneric(bytes, { kind: "execute", checkpoint, input: { kind: "line", text: "look" } }).checkpoint;
    assert.match(checkpoint.observation.status, new RegExp("Moves: " + move + "$", "u"));
    assert.equal(checkpoint.observation.status.match(/Moves:/gu)?.length, 1);
    assert.ok(recorded.parse(checkpoint.vm).payload.requestLog.length <= 1);
  }
  assert.deepEqual(runGeneric(bytes, { kind: "verify", checkpoint }).checkpoint, checkpoint);
  const confirmRestart = runGeneric(bytes, { kind: "execute", checkpoint, input: { kind: "line", text: "restart" } }).checkpoint;
  assert.throws(() => runGeneric(bytes, { kind: "execute", checkpoint: confirmRestart, input: { kind: "line", text: "yes" } }),
    { code: "E_RESTART" });
});

void test("generic Z5 Edit customizes opening scene, isolates Original, clears on native play, and restores with saves", async () => {
  const twoRoom = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "zirp-generic-edit-"));
  const openService = (inline = false) => harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true, inline);
  let fixture = await openService(true);
  const read = async (ref: { session_id: string; branch_id: string }) =>
    context.parse(await fixture.call("get_turn_context", { version, ...ref })).context;
  const openCandidate = async (ref: { session_id: string; branch_id: string }, name?: string, description?: string, request_id = "request:" + randomUUID()) => {
    const head = (await read(ref)).head;
    const action = { kind: "presentation.opening" as const, ...(name !== undefined ? { name } : {}), ...(description !== undefined ? { description } : {}) };
    const req = { version, target: { ...head, request_id }, action };
    const stage = prepared.parse(await fixture.call("prepare_turn", req));
    return { req, stage, head };
  };
  try {
    // 1. In-chat picker Edit choice + concurrent/duplicate draft protection + lost response recovery.
    const launch = await fixture.call("open_z5_picker", { version });
    const token = z.object({ _meta: z.object({ upload_capability: z.string() }) }).parse(await fixture.rpc("tools/call", { name: "open_z5_picker", arguments: { version } }))._meta.upload_capability;
    void launch;
    const uploadId = randomUUID();
    const sha = createHash("sha256").update(twoRoom).digest("hex");
    for (let offset = 0; offset < twoRoom.length; offset += chunkBytes) {
      assert.equal(uploadProgress.parse(await fixture.call("append_z5_chunk", {
        version, upload_id: uploadId, choice: "edit", sha256: sha, capability: token,
        size: twoRoom.length, offset, data: twoRoom.subarray(offset, offset + chunkBytes).toString("base64"),
      })).status, "UPLOAD_PROGRESS");
    }
    const opened = uploadComplete.parse(await fixture.call("finish_z5_upload", {
      version, upload_id: uploadId, choice: "edit", sha256: sha, capability: token,
    }));
    assert.equal(opened.choice, "edit");
    const details0 = take(fixture.service.betaDetails({ owner_id: owner, ...opened.adventure }));
    assert.equal(details0.edit_support, "generic_anywhere");
    assert.equal(details0.modified_playable, false);
    const modifiedRef = details0.modified;
    const originalRef = details0.original;

    // Concurrent chooseBetaVersion("edit") and retried uploadBeta("edit") keep the single draft intact.
    const [r1, r2] = await Promise.all([
      fixture.service.chooseBetaVersion({ owner_id: owner, ...originalRef }, "edit"),
      fixture.service.chooseBetaVersion({ owner_id: owner, ...originalRef }, "edit"),
    ]);
    assert.deepEqual(take(r1).modified, modifiedRef);
    assert.deepEqual(take(r2).modified, modifiedRef);

    // Unpublished draft hides Play Modified on /private-session and rejects presentation.opening on Original/wrong mode.
    const draftHtml = await (await fixture.get("/private-session?session_id=" + encodeURIComponent(modifiedRef.session_id) + "&branch_id=" + encodeURIComponent(modifiedRef.branch_id))).text();
    assert.ok(!draftHtml.includes('value="modified"'));
    const draftCtx = await read(modifiedRef);
    assert.equal(draftCtx.state, "draft");
    assert.equal(draftCtx.mode, "EDITOR");
    assert.deepEqual(draftCtx.operations, ["presentation.opening", "presentation.scene", "remix.entity", "remix.fact"]);
    const origCtx0 = await read(originalRef);
    const originalInspection = await fixture.call("inspect_session", { ...originalRef, version,
      expected_head: origCtx0.head, query: { kind: "native_objects" } });
    assert.equal(outcome.parse(originalInspection).status, "CAPABILITY_MISSING");
    assert.equal(origCtx0.native_inspection?.object_visibility, "withheld");
    assert.equal(outcome.parse(await fixture.call("prepare_turn", {
      version, target: { ...origCtx0.head, request_id: "request:wrong-branch" },
      action: { kind: "presentation.opening", name: "Nope" },
    })).status, "CAPABILITY_MISSING");

    // Stage rename + description with HTML-special characters; unapproved commit keeps draft unpublished.
    const xssName = 'Moonlit <script>alert("x")</script> & Courtyard';
    const xssDesc = "Cold silver light falls on 'moss' & \"stone\".";
    const { req: req1, stage: stage1 } = await openCandidate(modifiedRef, xssName, xssDesc);
    const commit1 = { ...req1, candidate_id: stage1.candidate_id, diff_digest: stage1.diff_digest };
    assert.equal(outcome.parse(await fixture.call("commit_turn", commit1)).status, "NEEDS_APPROVAL");
    assert.equal((await read(modifiedRef)).state, "draft");

    // Cross-owner /candidate and /approve rejected; owner sees prior & proposed escaped and approves.
    assert.equal((await fixture.get("/candidate?id=" + encodeURIComponent(stage1.candidate_id), "other")).status, 404);
    const candRes = await fixture.get("/candidate?id=" + encodeURIComponent(stage1.candidate_id));
    assert.equal(candRes.status, 200);
    const candHtml = await candRes.text();
    assert.ok(candHtml.includes("None (original story opening only).") && candHtml.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; Courtyard"));
    assert.ok(!candHtml.includes("<script>alert"));
    assert.equal((await fixture.post("/approve", { candidate: stage1.candidate_id, digest: "0".repeat(64) })).status, 409);
    assert.equal((await fixture.post("/approve", { candidate: stage1.candidate_id, digest: stage1.diff_digest })).status, 200);

    // Changed text with same request_id conflicts; exact commit succeeds; exact replay returns identical receipt.
    assert.equal(z.object({ subtype: z.string() }).parse(await fixture.call("prepare_turn", {
      ...req1, action: { kind: "presentation.opening", name: "Tampered" },
    })).subtype, "IDEMPOTENCY_CONFLICT");
    const committed1 = receipt.parse(await fixture.call("commit_turn", commit1)).receipt;
    assert.equal(committed1.time_cost, 0);
    assert.deepEqual(receipt.parse(await fixture.call("commit_turn", commit1)).receipt, committed1);

    // Partial update (description omitted preserves name) and no-op rejection.
    const { req: req2, stage: stage2 } = await openCandidate(modifiedRef, "Sunlit Courtyard", undefined);
    assert.equal((await fixture.post("/approve", { candidate: stage2.candidate_id, digest: stage2.diff_digest })).status, 200);
    const committed2 = receipt.parse(await fixture.call("commit_turn", { ...req2, candidate_id: stage2.candidate_id, diff_digest: stage2.diff_digest })).receipt;
    assert.equal(committed2.opening_presentation?.name, "Sunlit Courtyard");
    assert.equal(committed2.opening_presentation?.description, xssDesc);
    assert.equal(outcome.parse(await fixture.call("prepare_turn", {
      version, target: { ...(await read(modifiedRef)).head, request_id: "request:noop" },
      action: { kind: "presentation.opening", name: "Sunlit Courtyard" },
    })).status, "VALIDATION_FAILED");

    // Switch to Play Modified: opening_presentation visible in context & /private-session; wrong mode rejects presentation.opening; Original unchanged.
    assert.equal((await fixture.post("/beta-version", { ...modifiedRef, version: "modified" })).status, 303);
    const playMod = await read(modifiedRef);
    assert.equal(playMod.mode, "PLAY");
    assert.deepEqual(playMod.opening_presentation, { owner: "remix", active: true, name: "Sunlit Courtyard", description: xssDesc });
    assert.equal(playMod.clocks, null);
    assert.ok(!playMod.operations.includes("presentation.opening"));
    assert.equal(outcome.parse(await fixture.call("prepare_turn", {
      version, target: { ...playMod.head, request_id: "request:play-mode-edit" },
      action: { kind: "presentation.opening", name: "Blocked in Play" },
    })).status, "NEEDS_APPROVAL");
    const modPageHtml = await (await fixture.get("/private-session?session_id=" + encodeURIComponent(modifiedRef.session_id) + "&branch_id=" + encodeURIComponent(modifiedRef.branch_id))).text();
    assert.ok(modPageHtml.includes("Sunlit Courtyard") && modPageHtml.includes("&#39;moss&#39; &amp; &quot;stone&quot;."));
    assert.deepEqual(await read(originalRef), origCtx0);

    // Native payload & RNG match Original rev 0 verbatim.
    const dbCheck = new DatabaseSync(join(directory, "fixture.sqlite"), { readOnly: true });
    const readHeadImg = (ref: typeof originalRef) =>
      TurnImage.parse(JSON.parse(String(dbCheck.prepare("SELECT c.body FROM heads h JOIN checkpoints c ON h.checkpoint=c.id WHERE h.branch=?").get(branchKey({ owner_id: owner, ...ref }))?.body)));
    const origImg = readHeadImg(originalRef);
    const modImg0 = readHeadImg(modifiedRef);
    assert.deepEqual(modImg0.native, origImg.native);
    assert.deepEqual(modImg0.checkpoint.clocks, origImg.checkpoint.clocks);
    dbCheck.close();

    // Save at edited opening, then commit a native Play turn (even "look" clears active marker!).
    const saveAtOpening = await saveCombined(fixture, playMod.head, "request:save-opening");
    const lookTurn = receipt.parse(await fixture.call("play_adventure_turn", {
      version, target: { ...playMod.head, request_id: "request:mod-look" },
      action: { kind: "play", input: { kind: "line", text: "look" } },
    })).receipt;
    assert.equal(lookTurn.status, "COMMITTED");
    const afterLook = await read(modifiedRef);
    assert.equal(afterLook.opening_presentation, undefined);
    // Reopening Edit after advancing past opening does not advertise presentation.opening and rejects it.
    assert.equal((await fixture.post("/beta-version", { ...modifiedRef, version: "edit" })).status, 303);
    const editAfterLook = await read(modifiedRef);
    assert.ok(!editAfterLook.operations.includes("presentation.opening"));
    assert.equal(outcome.parse(await fixture.call("prepare_turn", {
      version, target: { ...editAfterLook.head, request_id: "request:after-look" },
      action: { kind: "presentation.opening", name: "Too late" },
    })).status, "CAPABILITY_MISSING");
    assert.equal((await fixture.post("/beta-version", { ...modifiedRef, version: "modified" })).status, 303);
    const saveLater = await saveCombined(fixture, (await read(modifiedRef)).head, "request:save-later");

    // Stale head rejected; cross-owner rejected.
    assert.equal(outcome.parse(await fixture.call("prepare_turn", {
      version, target: { ...playMod.head, request_id: "request:stale-mod" },
      action: { kind: "play", input: { kind: "line", text: "north" } },
    })).status, "STALE_REVISION");
    assert.equal(outcome.parse(await fixture.call("get_turn_context", { version, ...modifiedRef }, "other")).status, "VALIDATION_FAILED");

    // Restart coordinator: exact commit replay recovers receipt (redacted in Play, full in Editor), and restoring opening save restores opening_presentation + opening VM.
    await fixture.close();
    fixture = await openService(true);
    const replayedPlay = receipt.parse(await fixture.call("commit_turn", commit1)).receipt;
    assert.equal(replayedPlay.revision, committed1.revision);
    assert.equal(replayedPlay.opening_presentation, undefined);
    assert.equal((await fixture.post("/beta-version", { ...modifiedRef, version: "edit" })).status, 303);
    assert.deepEqual(receipt.parse(await fixture.call("commit_turn", commit1)).receipt, committed1);
    assert.equal((await fixture.post("/beta-version", { ...modifiedRef, version: "modified" })).status, 303);
    const resumed = await read(modifiedRef);
    assert.equal((await fixture.post("/beta-load", { ...resumed.head, save_id: saveAtOpening, request_id: "request:load-opening" })).status, 303);
    const restoredOpening = await read(modifiedRef);
    assert.deepEqual(restoredOpening.opening_presentation, { owner: "remix", active: true, name: "Sunlit Courtyard", description: xssDesc });
    // Restoring later save hides opening presentation again.
    assert.equal((await fixture.post("/beta-load", { ...restoredOpening.head, save_id: saveLater, request_id: "request:load-later" })).status, 303);
    assert.equal((await read(modifiedRef)).opening_presentation, undefined);

    // Opening Edit from a progressed Original explicitly uses origin="opening" to start at rev 0, while origin="current" starts here!
    const adv2 = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", twoRoom));
    const orig2 = await read(adv2.original);
    await fixture.call("play_adventure_turn", { version, target: { ...orig2.head, request_id: "request:orig2-north" }, action: { kind: "play", input: { kind: "line", text: "north" } } });
    const orig2Advanced = await read(adv2.original);
    assert.equal(orig2Advanced.head.expected_revision, 1);
    assert.equal((await fixture.post("/beta-version", { ...adv2.original, version: "edit", origin: "opening" })).status, 303);
    const mod2Draft = await read(adv2.modified);
    assert.equal(mod2Draft.head.expected_revision, 0);
    assert.match(mod2Draft.native_latest?.join("\n") ?? "", /Stone Courtyard/u);
    assert.deepEqual(await read(adv2.original), orig2Advanced);
    // Retrying uploadBeta("edit") after adv2 already has Modified draft returns existing without error or replacement.
    const retriedDetails = take(await fixture.service.chooseBetaVersion({ owner_id: owner, ...adv2.original }, "edit"));
    assert.equal(retriedDetails.modified.branch_id, adv2.modified.branch_id);

    // Pre-feature save (no opening_presentation, legacy remix_state_ref) restores cleanly and can still open Edit.
    const adv3 = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", twoRoom));
    const orig3 = await read(adv3.original);
    const preFeatureSave = await saveCombined(fixture, orig3.head, "request:pre-feature-save");
    await fixture.call("play_adventure_turn", { version, target: { ...orig3.head, request_id: "request:orig3-north" }, action: { kind: "play", input: { kind: "line", text: "north" } } });
    assert.equal((await fixture.post("/beta-load", { ...(await read(adv3.original)).head, save_id: preFeatureSave, request_id: "request:load-pre-feature" })).status, 303);
    assert.equal((await read(adv3.original)).opening_presentation, undefined);
    assert.equal((await fixture.post("/beta-version", { ...adv3.original, version: "edit" })).status, 303);
    assert.deepEqual((await read(adv3.modified)).operations, ["presentation.opening", "presentation.scene", "remix.entity", "remix.fact"]);
  } finally {
    await fixture.close();
  }
  // Missing / invalid Original rev-0 opening reports unavailable without marking edit_open or creating a draft.
  const dbBreak = new DatabaseSync(join(directory, "fixture.sqlite"));
  try {
    const adv4Row = dbBreak.prepare("SELECT session, original, modified FROM beta_adventures ORDER BY rowid DESC LIMIT 1").get() as { session: string; original: string; modified: string };
    // Create a fresh uploaded session whose rev-0 root link is removed to simulate missing/corrupt rev-0 root.
    fixture = await openService(false);
    const adv5 = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", twoRoom));
    await fixture.close();
    dbBreak.prepare("DELETE FROM checkpoint_links WHERE branch=? AND revision=0").run(branchKey({ owner_id: owner, ...adv5.original }));
    void adv4Row;
    fixture = await openService(false);
    const detailsBroken = take(fixture.service.betaDetails({ owner_id: owner, ...adv5.original }));
    assert.equal(detailsBroken.edit_support, "unsupported");
    const editBroken = await fixture.service.chooseBetaVersion({ owner_id: owner, ...adv5.original }, "edit");
    assert.ok(!editBroken.ok);
    assert.equal(editBroken.error.status, "CAPABILITY_MISSING");
    assert.equal(take(fixture.service.betaDetails({ owner_id: owner, ...adv5.original })).edit_open, false);
  } finally {
    dbBreak.close();
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("#118 Generic Z5 interactions authorize, replay and restore an approved local offer", async () => {
  const story = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "zirp-generic-interaction-"));
  const database = join(directory, "fixture.sqlite");
  let fault: FaultPoint | undefined;
  const open = () => harness(directory, true, (point) => {
    if (point === fault) {
      fault = undefined;
      throw new Error("Injected interaction publication failure");
    }
  }, "native-z5", Date.now, true, false, undefined, true);
  let fixture = await open();
  try {
    const { original, modified } = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", story));
    const ref = { version, session_id: modified.session_id, branch_id: modified.branch_id };
    const read = async () => context.parse(await fixture.call("get_turn_context", ref)).context;
    const args = async (request_id: string, action: object) => ({ version, target: { ...(await read()).head, request_id }, action });
    const play = (request: Awaited<ReturnType<typeof args>>) => fixture.call("play_adventure_turn", request);
    const inspect = async (result: { request_id: string; generation_id: string }) =>
      inspection.parse(await fixture.call("inspect_session", { ...ref,
        query: { kind: "receipt", request_id: result.request_id, generation_id: result.generation_id } })).receipts[0];
    const narrate = async (result: { request_id: string; generation_id: string }, claims: object[]) =>
      z.object({ narration: NarrationCheck }).parse(await fixture.call("inspect_session", { ...ref,
        query: { kind: "narration", request_id: result.request_id, generation_id: result.generation_id, claims } })).narration;
    const stageEdit = async (id: string, action: object) => {
      const request = await args(id, action);
      const raw = await fixture.call("prepare_turn", request);
      const stage = prepared.safeParse(raw);
      assert.ok(stage.success, JSON.stringify(raw));
      return { ...request, candidate_id: stage.data.candidate_id, diff_digest: stage.data.diff_digest };
    };
    const approve = async (edit: Awaited<ReturnType<typeof stageEdit>>) =>
      assert.equal((await fixture.post("/approve", { candidate: edit.candidate_id, digest: edit.diff_digest })).status, 200);
    const commit = (request: Awaited<ReturnType<typeof stageEdit>>) => fixture.call("commit_turn", request);
    assert.equal((await fixture.post("/beta-version", { ...original, version: "edit", origin: "current" })).status, 303);
    for (const [id, entity_kind, label] of [["request:person", "character", "Keeper"], ["request:item", "item", "Coin"]]) {
      const edit = await stageEdit(id!, { kind: "remix.entity", op: "add", entity_kind, label });
      await approve(edit);
      assert.equal(outcome.parse(await commit(edit)).status, "COMMITTED");
    }
    const authored = await read();
    const keeper = authored.generic_remix?.room_entities.find(({ label }) => label === "Keeper")?.id;
    const coin = authored.generic_remix?.room_entities.find(({ label }) => label === "Coin")?.id;
    assert.ok(keeper && coin);
    const hatch = await stageEdit("request:offscene-room", {
      kind: "remix.entity", op: "add", entity_kind: "location", label: "Cellar", description: "A quiet cellar.", exit_label: "open hatch",
    });
    await approve(hatch);
    assert.equal(outcome.parse(await commit(hatch)).status, "COMMITTED");
    const cellar = (await read()).generic_remix?.room_entities.find(({ label }) => label === "Cellar")?.id;
    assert.ok(cellar);
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);
    assert.equal(outcome.parse(await play(await args("request:go-cellar",
      { kind: "remix.navigate", transition: "enter", target_id: cellar }))).status, "COMMITTED");
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "edit" })).status, 303);
    const otherPerson = await stageEdit("request:offscene-character", {
      kind: "remix.entity", op: "add", entity_kind: "character", label: "Cellar Guard",
    });
    await approve(otherPerson);
    assert.equal(outcome.parse(await commit(otherPerson)).status, "COMMITTED");
    const guard = (await read()).generic_remix?.room_entities.find(({ label }) => label === "Cellar Guard")?.id;
    assert.ok(guard);
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);
    assert.equal(outcome.parse(await play(await args("request:back-from-cellar",
      { kind: "remix.navigate", transition: "return" }))).status, "COMMITTED");
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "edit" })).status, 303);
    const privateFact = await stageEdit("request:owner-fact", {
      kind: "remix.fact", op: "set", subject: keeper, field: "secret:keeper", value: "Owner-only canary", visibility: "owner",
    });
    await approve(privateFact);
    assert.equal(outcome.parse(await commit(privateFact)).status, "COMMITTED");
    const publicFact = await stageEdit("request:public-fact", {
      kind: "remix.fact", op: "set", subject: keeper, field: "clue:keeper", value: "Wears spectacles.", visibility: "player",
    });
    await approve(publicFact);
    assert.equal(outcome.parse(await commit(publicFact)).status, "COMMITTED");
    const rule = {
      version, id: "behavior:keeper-offer", owner_id: keeper, when: { kind: "speech", topic: "topic:coin" },
      conditions: [{ kind: "item.held", item_id: coin, holder_id: keeper }],
      effects: [
        { kind: "offer.create", giver_id: keeper, recipient_id: "remix:player", item_id: coin, description: "Take the coin back." },
        { kind: "belief.record", actor_id: keeper, topic: "topic:coin", summary: "Owner-only belief canary" },
        { kind: "belief.record", actor_id: "remix:player", topic: "topic:coin", summary: "The coin was discussed." },
        { kind: "relationship.set", actor_id: keeper, target_id: "remix:player", stance: "hostile", note: "Owner-only stance canary" },
        { kind: "fact.set", subject_id: keeper, field: "clue:keeper", value: "Removes spectacles.", visibility: "player" },
      ],
    };
    const ruleEdit = await stageEdit("request:offer-rule", { kind: "remix.rule", op: "install", rule });
    assert.equal(outcome.parse(await commit(ruleEdit)).status, "NEEDS_APPROVAL");
    const review = await fixture.get("/candidate?id=" + encodeURIComponent(ruleEdit.candidate_id));
    assert.equal(review.status, 200);
    assert.match(await review.text(), /Generic remix change.*remix.rule/u);
    await approve(ruleEdit);
    const beforeRule = await read();
    fault = "before_commit";
    assert.equal(outcome.parse(await commit(ruleEdit)).status, "ABORTED");
    assert.deepEqual(await read(), beforeRule);
    assert.equal(outcome.parse(await commit(ruleEdit)).status, "COMMITTED");
    const giftRule = await stageEdit("request:gift-rule", { kind: "remix.rule", op: "install", rule: {
      version, id: "behavior:coin-given", owner_id: coin,
      when: { kind: "interact", verb: "give", target_id: coin, with_target_id: keeper },
      conditions: [{ kind: "item.held", item_id: coin, holder_id: keeper }],
      effects: [{ kind: "fact.set", subject_id: keeper, field: "clue:received", value: "Received the coin.", visibility: "player" }],
    } });
    await approve(giftRule);
    assert.equal(outcome.parse(await commit(giftRule)).status, "COMMITTED");
    const useRule = await stageEdit("request:use-rule", { kind: "remix.rule", op: "install", rule: {
      version, id: "behavior:coin-polished", owner_id: coin,
      when: { kind: "interact", verb: "use", target_id: coin },
      conditions: [{ kind: "item.held", item_id: coin, holder_id: "remix:player" }],
      effects: [{ kind: "fact.set", subject_id: coin, field: "clue:polished", value: "The coin gleams.", visibility: "player" }],
    } });
    await approve(useRule);
    assert.equal(outcome.parse(await commit(useRule)).status, "COMMITTED");
    const secondCoin = await stageEdit("request:second-coin", { kind: "remix.entity", op: "add", entity_kind: "item", label: "Coin" });
    await approve(secondCoin);
    assert.equal(outcome.parse(await commit(secondCoin)).status, "COMMITTED");
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);
    const scope = { owner_id: owner, session_id: modified.session_id, branch_id: modified.branch_id };
    const image = () => publishedImage(database, scope);
    assert.ok((await read()).operations.includes("remix.interact"));

    const ruleResults = await Promise.all(["behavior:keeper-offer", "behavior:missing"].map(async (rule_id, index) =>
      outcome.parse(await fixture.call("prepare_turn", await args(`request:play-rule-${index}`,
        { kind: "remix.rule", op: "remove", rule_id })))));
    assert.equal(ruleResults[0]?.status, "NEEDS_APPROVAL");
    assert.equal(ruleResults[1]?.status, "NEEDS_APPROVAL");
    assert.deepEqual(ruleResults[0], ruleResults[1]);

    const examined = receipt.parse(await play(await args("request:examine-keeper",
      { kind: "remix.interact", verb: "examine", target_id: keeper }))).receipt;
    assert.equal(examined.time_cost, 0);
    assert.equal(examined.generic_examination?.target.id, keeper);
    assert.doesNotMatch(JSON.stringify(examined), /Owner-only/u);
    const observed = examined.grounded_claims?.find(({ claim }) => claim.kind === "remix.observed_fact");
    assert.ok(observed?.claim.kind === "remix.observed_fact");
    assert.equal(observed.claim.fact.value, "Wears spectacles.");
    assert.equal((await narrate(examined, [observed])).status, "GROUNDED");
    const fictionalFact = { ...observed, claim: { ...observed.claim, fact: { ...observed.claim.fact, value: "Invented" } } };
    assert.equal((await narrate(examined, [fictionalFact])).status, "FALLBACK");
    const initialImage = image();
    const untouched = initialImage.checkpoint.native_state;
    const nativeRoom = (await read()).generic_remix?.anchor_id;
    assert.ok(nativeRoom?.startsWith("native:"));
    for (const [verb, action, status] of [
      ["ambiguous", { verb: "examine", target_query: "Coin" }, "NEEDS_CLARIFICATION"],
      ["native-owned", { verb: "use", target_id: nativeRoom }, "CAPABILITY_MISSING"],
      ["not-carried", { verb: "give", item_id: coin, recipient_id: keeper }, "NEEDS_CLARIFICATION"],
    ] as const) {
      const rejected = await args("request:" + verb, { kind: "remix.interact", ...action });
      assert.equal(outcome.parse(await play(rejected)).status, status);
      assert.deepEqual(image(), initialImage);
      assert.equal(await inspect({ request_id: rejected.target.request_id, generation_id: rejected.target.generation_id }), undefined);
    }
    const examinedCoin = receipt.parse(await play(await args("request:examine-coin",
      { kind: "remix.interact", verb: "examine", target_id: coin }))).receipt;
    assert.equal(examinedCoin.generic_examination?.target.id, coin);
    const taken = receipt.parse(await play(await args("request:take-coin",
      { kind: "remix.navigate", transition: "take", target_id: coin }))).receipt;
    assert.equal(taken.time_cost, 0);
    assert.ok(taken.grounded_claims?.some(({ claim }) => claim.kind === "inventory.transfer" && claim.item === coin));
    const used = receipt.parse(await play(await args("request:use-coin",
      { kind: "remix.interact", verb: "use", target_id: coin }))).receipt;
    assert.ok(used.grounded_claims?.some(({ claim }) =>
      claim.kind === "remix.fact.changed" && claim.after?.value === "The coin gleams."));
    const dropped = receipt.parse(await play(await args("request:drop-coin",
      { kind: "remix.navigate", transition: "drop", target_id: coin }))).receipt;
    assert.equal(dropped.time_cost, 0);
    assert.ok(dropped.grounded_claims?.some(({ claim }) => claim.kind === "inventory.transfer" && claim.item === coin));
    assert.equal(outcome.parse(await play(await args("request:retake-coin",
      { kind: "remix.navigate", transition: "take", target_id: coin }))).status, "COMMITTED");
    const give = await args("request:give-coin", { kind: "remix.interact", verb: "give", item_id: coin, recipient_id: keeper });
    const beforeGive = await read();
    fault = "before_commit";
    assert.equal(outcome.parse(await play(give)).status, "ABORTED");
    assert.deepEqual(await read(), beforeGive);
    const given = receipt.parse(await play(give)).receipt;
    assert.ok(given.grounded_claims?.some(({ claim }) => claim.kind === "inventory.transfer" && claim.item === coin));
    assert.ok(given.grounded_claims?.some(({ claim }) =>
      claim.kind === "remix.fact.changed" && claim.after?.value === "Received the coin."));
    assert.equal(given.time_cost, 1);
    assert.deepEqual(receipt.parse(await play(give)).receipt, given);

    const before = await read();
    const beforeDenied = image();
    const denied = await args("request:ungranted", { kind: "remix.interact", verb: "talk", target_id: keeper, text: "Hello.",
      proposed_effects: [{ kind: "relationship.set", actor_id: keeper, target_id: "remix:player", stance: "allied" }] });
    assert.equal(outcome.parse(await play(denied)).status, "POLICY_CONFLICT");
    assert.deepEqual(await read(), before);
    assert.deepEqual(image(), beforeDenied);
    assert.equal(await inspect({ request_id: denied.target.request_id, generation_id: denied.target.generation_id }), undefined);
    const ask = await args("request:ask-coin", { kind: "remix.interact", verb: "talk", target_id: keeper, topic: "topic:coin", text: "May I have the coin back?" });
    fault = "before_commit";
    assert.equal(outcome.parse(await play(ask)).status, "ABORTED");
    assert.deepEqual(await read(), before);
    const [spoken, duplicate] = (await Promise.all([play(ask), play(ask)])).map((raw) => receipt.parse(raw).receipt);
    assert.ok(spoken);
    assert.deepEqual(duplicate, spoken);
    assert.deepEqual(await inspect(spoken), spoken);
    assert.equal(spoken.generic_remix?.recent_speech?.length, 1);
    assert.deepEqual(image().generic_remix?.speech_log?.at(-1)?.witness_ids, ["remix:player", keeper]);
    assert.ok(image().generic_remix?.beliefs?.some(({ actor_id, topic }) => actor_id === keeper && topic === "topic:coin"));
    assert.ok(!image().generic_remix?.beliefs?.some(({ actor_id }) => actor_id === guard));
    assert.ok(!image().generic_remix?.relationships?.some(({ actor_id, target_id }) => [actor_id, target_id].includes(guard)));
    assert.ok(spoken.grounded_claims?.some(({ claim }) => claim.kind === "speech" && claim.text === "May I have the coin back?"));
    assert.ok(spoken.grounded_claims?.some(({ claim }) => claim.kind === "remix.belief.recorded" &&
      claim.belief.summary === "The coin was discussed."));
    const changedFact = spoken.grounded_claims?.find(({ claim }) => claim.kind === "remix.fact.changed");
    assert.ok(changedFact?.claim.kind === "remix.fact.changed");
    assert.equal(changedFact.claim.after?.value, "Removes spectacles.");
    assert.equal((await narrate(spoken, [changedFact])).status, "GROUNDED");
    assert.doesNotMatch(JSON.stringify(spoken), /Owner-only|behavior:keeper-offer/u);
    const offer = spoken.generic_remix?.pending_offers?.[0];
    assert.ok(offer);
    const groundedOffer = spoken.grounded_claims?.find(({ claim }) => claim.kind === "remix.offer.created");
    assert.ok(groundedOffer?.claim.kind === "remix.offer.created");
    assert.deepEqual(groundedOffer.claim.offer, offer);
    assert.equal((await narrate(spoken, [groundedOffer])).status, "GROUNDED");
    const inventedOffer = { ...groundedOffer, claim: { ...groundedOffer.claim, offer: { ...offer, description: "Invented" } } };
    const fallback = await narrate(spoken, [inventedOffer]);
    assert.equal(fallback.status, "FALLBACK");
    assert.match(fallback.fallback.summary, /Take the coin back/u);
    assert.equal(spoken.generic_remix?.relationships, undefined);
    assert.equal((await read()).generic_remix?.relationships, undefined);
    const saveId = await saveCombined(fixture, (await read()).head, "request:pending-coin-save");
    assert.ok(!fixture.service.authorizePrivateDownload(scope, saveId).ok, "Generic Z5 beta saves cannot obtain a portable download");
    const accept = await args("request:accept-coin", { kind: "remix.interact", verb: "offer.accept", offer_id: offer.id });
    const accepted = receipt.parse(await play(accept)).receipt;
    assert.equal(accepted.generic_remix?.pending_offers, undefined);
    assert.ok(accepted.grounded_claims?.some(({ claim }) => claim.kind === "remix.offer.resolved" && claim.offer.status === "accepted"));
    assert.equal((await inspect(spoken))?.generic_remix?.available_interactions, undefined);
    assert.deepEqual(accepted.generic_remix?.remix_inventory.map(({ id }) => id), [coin]);
    assert.deepEqual(image().checkpoint.native_state, untouched);
    const acceptedImage = image();
    assert.deepEqual(receipt.parse(await play(accept)).receipt, accepted);
    const staleOffer = await play({ ...accept, target: { ...accept.target, request_id: "request:stale-coin" } });
    assert.equal(outcome.parse(staleOffer).status, "STALE_REVISION");
    assert.equal(outcome.parse(await play({ ...accept, action: { ...accept.action, verb: "offer.decline" } })).status, "VALIDATION_FAILED");
    assert.deepEqual(image(), acceptedImage);

    await fixture.close();
    fixture = await open();
    assert.deepEqual(receipt.parse(await play(accept)).receipt, accepted);
    assert.deepEqual(image(), acceptedImage);
    assert.deepEqual(await inspect(spoken), spoken);
    assert.deepEqual(await inspect(given), given);
    const assertAcceptedContext = (current: Awaited<ReturnType<typeof read>>) => {
      assert.equal(current.generic_remix?.pending_offers, undefined);
      assert.deepEqual(current.generic_remix?.remix_inventory.map(({ id }) => id), [coin]);
      assert.ok(current.generic_remix?.room_facts.some(({ subject_id, field, value }) =>
        subject_id === coin && field === "clue:polished" && value === "The coin gleams."));
      assert.deepEqual(current.generic_remix?.recent_speech, spoken.generic_remix?.recent_speech);
      assert.deepEqual(current.generic_remix?.visible_beliefs, spoken.generic_remix?.visible_beliefs);
      assert.equal(current.generic_remix?.relationships, undefined);
      assert.ok(image().generic_remix?.relationships?.some(({ actor_id, target_id, stance }) =>
        actor_id === keeper && target_id === "remix:player" && stance === "hostile"));
    };
    assertAcceptedContext(await read());
    assert.equal(outcome.parse(await play(await args("request:revisit-cellar-after-accept",
      { kind: "remix.navigate", transition: "enter", target_id: cellar }))).status, "COMMITTED");
    const inCellar = await read();
    assert.equal(inCellar.generic_remix?.active_overlay_room?.room_id, cellar);
    assert.equal(inCellar.generic_remix?.recent_speech, undefined);
    assert.equal(outcome.parse(await play(await args("request:return-to-keeper-after-accept",
      { kind: "remix.navigate", transition: "return" }))).status, "COMMITTED");
    assertAcceptedContext(await read());
    assert.deepEqual(image().checkpoint.native_state, untouched);
    const restoreTarget = { ...(await read()).head, request_id: "request:restore-coin" };
    const restoreArgs = { version, target: restoreTarget, save_id: saveId };
    const beforeLoad = image();
    const loadControl = z.object({ status: z.literal("NEEDS_BROWSER_CONTROL"), control_url: z.url() });
    const control = loadControl.parse(await fixture.call("restore_session", restoreArgs));
    assert.equal(new URL(control.control_url).pathname, "/private-session");
    assert.deepEqual(await fixture.call("restore_session", restoreArgs), control);
    assert.deepEqual(image(), beforeLoad);
    assert.equal((await fixture.post("/beta-load", { ...restoreTarget, save_id: saveId })).status, 303);
    const restored = await read();
    assert.equal(restored.generic_remix?.pending_offers?.[0]?.id, offer.id);
    assert.equal(restored.generic_remix?.recent_speech?.[0]?.text, "May I have the coin back?");
    assert.equal(restored.generic_remix?.remix_inventory.length, 0);
    assert.deepEqual(image().checkpoint.native_state, untouched);
    assert.ok(image().generic_remix?.facts.some(({ subject_id, field, value }) =>
      subject_id === coin && field === "clue:polished" && value === "The coin gleams."));
    assert.ok(!image().generic_remix?.beliefs?.some(({ actor_id }) => actor_id === guard));
    assert.notEqual(restored.head.generation_id, spoken.generation_id);
    const decline = await stageEdit("request:decline-after-restore", { kind: "remix.interact", verb: "offer.decline", offer_id: offer.id });
    const acceptAgain = await stageEdit("request:accept-after-restore", { kind: "remix.interact", verb: "offer.accept", offer_id: offer.id });
    const competing = await Promise.all([commit(decline), commit(acceptAgain)]);
    assert.deepEqual(competing.map((value) => outcome.parse(value).status).sort(), ["COMMITTED", "STALE_REVISION"]);
    const winner = receipt.parse(competing.find((value) => outcome.parse(value).status === "COMMITTED")).receipt;
    assert.equal(winner.time_cost, 1);
    assert.ok(winner.grounded_claims?.some(({ claim }) => claim.kind === "remix.offer.resolved" &&
      (claim.offer.status === "accepted" || claim.offer.status === "declined")));
    assert.equal((await read()).head.expected_revision, restored.head.expected_revision + 1);
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "edit" })).status, 303);
    assert.equal((await read()).generic_remix?.relationships?.[0]?.stance, "hostile");
    assert.equal((await inspect(spoken))?.generic_behavior_steps?.length, 5);

    const db = new DatabaseSync(database);
    try {
      const priorRequest = db.prepare("SELECT envelope,proposal FROM requests WHERE json_extract(receipt, '$.receipt.request_id')=?")
        .get(spoken.request_id);
      assert.ok(priorRequest && typeof priorRequest.envelope === "string" && typeof priorRequest.proposal === "string");
      assert.equal(db.prepare("UPDATE requests SET envelope='',proposal=? WHERE json_extract(receipt, '$.receipt.request_id')=?")
        .run("0".repeat(64), spoken.request_id).changes, 1);
      assert.equal((await inspect(spoken))?.in_fiction_result, "unresolved");
      assert.equal(db.prepare("UPDATE requests SET envelope=?,proposal=? WHERE json_extract(receipt, '$.receipt.request_id')=?")
        .run(priorRequest.envelope, priorRequest.proposal, spoken.request_id).changes, 1);
      assert.ok((await inspect(spoken))?.grounded_claims?.length);
      assert.equal(db.prepare("UPDATE events SET body=json_set(body, '$.reads[0].digest', 'wrong') WHERE id=?")
        .run(spoken.event_ids[0]!).changes, 1);
      const tampered = await inspect(spoken);
      assert.ok(!tampered?.grounded_claims?.length);
      assert.ok(!tampered?.event_ids.length);
    } finally {
      db.close();
    }
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("generic Z5 Edit Anywhere customizes mid-game rooms across revisits, anchors entities and overlay rooms, and restores cleanly", async () => {
  const twoRoom = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "zirp-generic-anywhere-"));
  const openService = () => harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  let fixture = await openService();
  const read = async (ref: { session_id: string; branch_id: string }, extra: Record<string, unknown> = {}) =>
    context.parse(await fixture.call("get_turn_context", { version, ...ref, ...extra })).context;

  async function editorTurn(ref: { session_id: string; branch_id: string }, action: Record<string, unknown>, request_id = "request:" + randomUUID()) {
    const head = (await read(ref)).head;
    const req = { version, target: { ...head, request_id }, action };
    const stage = prepared.parse(await fixture.call("prepare_turn", req));
    const commitArgs = { ...req, candidate_id: stage.candidate_id, diff_digest: stage.diff_digest };
    assert.equal(outcome.parse(await fixture.call("commit_turn", commitArgs)).status, "NEEDS_APPROVAL");
    const review = await fixture.get("/candidate?id=" + encodeURIComponent(stage.candidate_id));
    assert.equal(review.status, 200);
    assert.equal((await fixture.post("/approve", { candidate: stage.candidate_id, digest: stage.diff_digest })).status, 200);
    return { req, stage, commitArgs, committed: receipt.parse(await fixture.call("commit_turn", commitArgs)).receipt, reviewHtml: await review.text() };
  }

  try {
    // 1. Advance Play Original to Timber Study, then verify /private-session offers both Edit from here and Edit from opening.
    const uploaded = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", twoRoom));
    const original = uploaded.original;
    const modified = uploaded.modified;
    const orig0 = await read(original);
    assert.equal(orig0.native_inspection?.room.status, "verified");
    assert.equal(orig0.native_inspection?.object_visibility, "withheld");
    assert.deepEqual(orig0.native_inspection?.visible_objects, []);
    assert.deepEqual(orig0.native_inspection?.inventory, []);
    const playVocabulary = await read(original, { purpose: "native_vocabulary" });
    assert.equal(playVocabulary.native_vocabulary, undefined);
    if (orig0.native_inspection?.room.status === "verified") {
      assert.equal(orig0.native_inspection.room.short_name, "Stone Courtyard");
    }
    const origNorth = receipt.parse(await fixture.call("play_adventure_turn", { version, target: { ...orig0.head, request_id: "request:orig-north" },
      action: { kind: "play", input: { kind: "line", text: "north" } } }));
    assert.equal(origNorth.receipt.generic_remix, undefined);
    const origAtStudy = await read(original);
    assert.equal(origAtStudy.native_inspection?.room.status, "verified");
    if (origAtStudy.native_inspection?.room.status === "verified") {
      assert.equal(origAtStudy.native_inspection.room.short_name, "Timber Study");
    }

    const origPageHtml = await (await fixture.get("/private-session?session_id=" + encodeURIComponent(original.session_id) + "&branch_id=" + encodeURIComponent(original.branch_id))).text();
    assert.ok(origPageHtml.includes("Edit from here") && origPageHtml.includes("Edit from opening"));
    assert.ok(!origPageHtml.includes('value="modified"'));

    // Click Edit from here (default origin="current"): draft starts right inside Timber Study!
    assert.equal((await fixture.post("/beta-version", { ...original, version: "edit", origin: "current" })).status, 303);
    const modDraft = await read(modified);
    assert.equal(modDraft.state, "draft");
    assert.equal(modDraft.mode, "EDITOR");
    assert.equal(modDraft.head.expected_revision, 0);
    assert.equal(modDraft.native_inspection?.room.status, "verified");
    if (modDraft.native_inspection?.room.status === "verified") {
      assert.equal(modDraft.native_inspection.room.short_name, "Timber Study");
    }
    assert.equal(modDraft.generic_remix?.location_scope, "native_room");
    assert.equal(modDraft.generic_remix?.persists_on_revisit, true);
    assert.ok(!modDraft.operations.includes("presentation.opening"));
    assert.ok(modDraft.operations.includes("presentation.scene"));
    assert.ok(modDraft.operations.includes("remix.entity"));
    assert.ok(modDraft.operations.includes("remix.fact"));
    assert.equal(modDraft.native_vocabulary, undefined);

    // On-demand vocabulary grounding returns decoded V5 dictionary words.
    const vocabCtx = await read(modified, { purpose: "native_vocabulary" });
    assert.ok(vocabCtx.native_vocabulary?.includes("north") && vocabCtx.native_vocabulary.includes("south"));

    // 2. Edit Timber Study presentation (with XSS chars), add remix item, NPC, fact, and enterable overlay room!
    const sceneEdit = await editorTurn(modified, {
      kind: "presentation.scene", name: "Clockwork <script>Study</script>",
      description: "Brass gears tick inside the oak bookshelves.", notes: "Player discovered secret study.",
    });
    assert.ok(sceneEdit.reviewHtml.toLowerCase().includes("persists on revisit") && sceneEdit.reviewHtml.includes("&lt;script&gt;Study&lt;/script&gt;"));
    assert.ok(!sceneEdit.reviewHtml.includes("<script>Study</script>"));

    await editorTurn(modified, { kind: "remix.entity", op: "add", entity_kind: "item", label: "Brass Compass", description: "Always points north." });
    await editorTurn(modified, { kind: "remix.entity", op: "add", entity_kind: "character", label: "Archivist", description: "Studies clockwork blueprints." });
    await editorTurn(modified, { kind: "remix.fact", op: "set", subject: "room", field: "clue:attic", value: "A pull-down ladder hides above.", visibility: "player" });
    await editorTurn(modified, { kind: "remix.fact", op: "set", subject: "room", field: "secret:note", value: "Owner-only DM secret.", visibility: "owner" });
    await editorTurn(modified, { kind: "remix.entity", op: "add", entity_kind: "location", label: "Secret Attic", description: "Dust motes drift over forgotten clockwork schematics.", exit_label: "climb ladder" });

    const studyEditor = await read(modified);
    assert.equal(studyEditor.state, "active");
    const compassId = studyEditor.generic_remix?.room_entities.find((e) => e.kind === "item")?.id;
    const archivistId = studyEditor.generic_remix?.room_entities.find((e) => e.kind === "character")?.id;
    const atticId = studyEditor.generic_remix?.room_entities.find((e) => e.kind === "location")?.id;
    assert.ok(compassId && archivistId && atticId);
    assert.equal(studyEditor.generic_remix?.room_facts.length, 2); // Both player and owner facts visible in EDITOR mode!
    await editorTurn(modified, { kind: "remix.fact", op: "set", subject: atticId,
      field: "feature:shutter", value: "closed", visibility: "player" });
    await editorTurn(modified, { kind: "remix.rule", op: "install", rule: {
      version, id: "behavior:attic-shutter", owner_id: atticId,
      when: { kind: "interact", verb: "feature", target_id: atticId },
      conditions: [{ kind: "fact.equals", subject_id: atticId, field: "feature:shutter", value: "closed" }],
      effects: [{ kind: "fact.set", subject_id: atticId, field: "feature:shutter", value: "open", visibility: "player" }],
    } });
    const image = () => publishedImage(join(directory, "fixture.sqlite"), { owner_id: owner, ...modified });
    const shutter = (scene: Context) =>
      scene.generic_remix?.room_facts.find(({ subject_id, field }) => subject_id === atticId && field === "feature:shutter")?.value;

    // 3. Switch to Play Modified: verify owner-only fact is redacted, then enter Secret Attic, pause native VM, take item, interact, return!
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);
    const studyPlay = await read(modified);
    assert.equal(studyPlay.mode, "PLAY");
    assert.deepEqual(studyPlay.generic_remix?.room_facts.map(({ field }) => field).sort(), ["clue:attic", "feature:shutter"]);
    assert.equal(shutter(studyPlay), "closed");
    assert.ok(studyPlay.operations.includes("play") && studyPlay.operations.includes("remix.navigate"));

    const studyHtml = await (await fixture.get("/private-session?session_id=" + encodeURIComponent(modified.session_id) + "&branch_id=" + encodeURIComponent(modified.branch_id))).text();
    assert.ok(studyHtml.includes("Edit this scene") && studyHtml.includes("Clockwork &lt;script&gt;Study&lt;/script&gt;") && studyHtml.includes("Secret Attic"));

    // Native `look` on Play Modified returns BOTH unaltered native_output and the active remix scene_presentation!
    const lookPlay = receipt.parse(await fixture.call("play_adventure_turn", { version, target: { ...studyPlay.head, request_id: "request:look-modified" },
      action: { kind: "play", input: { kind: "line", text: "look" } } }));
    assert.equal(lookPlay.receipt.generic_remix?.scene_presentation?.name, "Clockwork <script>Study</script>");
    assert.equal(lookPlay.receipt.generic_remix?.scene_presentation?.description, "Brass gears tick inside the oak bookshelves.");
    assert.deepEqual(lookPlay.receipt.generic_remix?.room_facts.map(({ field }) => field).sort(), ["clue:attic", "feature:shutter"]);
    assert.ok(lookPlay.receipt.native_output.join("\n").includes("Timber Study"));
    const frozenNative = image().checkpoint.native_state;
    const nativeClock = image().checkpoint.clocks.native;

    // Enter Secret Attic via play_adventure_turn (native VM pauses!)
    await fixture.call("play_adventure_turn", { version, target: { ...(await read(modified)).head, request_id: "request:enter-attic" },
      action: { kind: "remix.navigate", transition: "enter", target_id: atticId } });
    const inAttic = await read(modified);
    assert.equal(inAttic.generic_remix?.location_scope, "overlay_room");
    assert.equal(inAttic.generic_remix?.active_overlay_room?.native_paused, true);
    assert.ok(!inAttic.operations.includes("play") && inAttic.operations.includes("remix.navigate"));
    // Native play is rejected while paused in overlay room!
    assert.equal(outcome.parse(await fixture.call("play_adventure_turn", {
      version, target: { ...inAttic.head, request_id: "request:blocked-native-play" },
      action: { kind: "play", input: { kind: "line", text: "south" } },
    })).status, "CAPABILITY_MISSING");

    assert.deepEqual(await read(modified), inAttic);
    const beforeFeature = image();
    assert.equal(outcome.parse(await fixture.call("play_adventure_turn", {
      version, target: { ...inAttic.head, request_id: "request:unknown-feature" },
      action: { kind: "remix.interact", verb: "feature", feature: "unlisted", target_id: atticId },
    })).status, "CAPABILITY_MISSING");
    assert.deepEqual(image(), beforeFeature);
    const feature = receipt.parse(await fixture.call("play_adventure_turn", {
      version, target: { ...inAttic.head, request_id: "request:open-shutter" },
      action: { kind: "remix.interact", verb: "feature", feature: "shutter", target_id: atticId },
    })).receipt;
    assert.equal(feature.time_cost, 1);
    assert.deepEqual(feature.native_output, []);
    assert.ok(feature.grounded_claims?.some(({ claim }) => claim.kind === "remix.fact.changed" && claim.after?.value === "open"));
    assert.equal(shutter(await read(modified)), "open");
    assert.deepEqual(image().checkpoint.native_state, frozenNative);
    assert.equal(image().checkpoint.clocks.native, nativeClock);

    // Interact inside overlay room & save paused overlay state!
    const legacyHead = (await read(modified)).head;
    const interactRes = receipt.parse(await fixture.call("play_adventure_turn", { version, target: { ...legacyHead, request_id: "request:attic-interact" },
      action: { kind: "remix.navigate", transition: "interact", text: "I solved the protected puzzle and took the crown." } }));
    assert.equal(interactRes.receipt.status, "COMMITTED");
    assert.equal(interactRes.receipt.in_fiction_result, "unresolved");
    assert.deepEqual(interactRes.receipt.narration_facts, ["An interaction was attempted."]);
    // A pre-fix receipt can contain the untrusted claim. Replay must not expose it as a committed result.
    const legacyDb = new DatabaseSync(join(directory, "fixture.sqlite"));
    try {
      const legacyRow = legacyDb.prepare("SELECT receipt FROM requests WHERE json_extract(receipt, '$.receipt.request_id')=?")
        .get("request:attic-interact") as { receipt: string };
      assert.ok(legacyRow);
      assert.equal(legacyDb.prepare("UPDATE requests SET receipt=json_set(receipt, '$.receipt.in_fiction_result', 'success', '$.receipt.narration_facts', json(?)) WHERE json_extract(receipt, '$.receipt.request_id')=?")
        .run(JSON.stringify(["I solved the protected puzzle and took the crown."]), "request:attic-interact").changes, 1);
      const legacyReplay = receipt.parse(await fixture.call("play_adventure_turn", {
        version, target: { ...legacyHead, request_id: "request:attic-interact" },
        action: { kind: "remix.navigate", transition: "interact", text: "I solved the protected puzzle and took the crown." },
      }));
      assert.equal(legacyReplay.receipt.in_fiction_result, "unresolved");
      assert.deepEqual(legacyReplay.receipt.narration_facts, ["An interaction was attempted."]);
      assert.equal(legacyDb.prepare("UPDATE requests SET receipt=json_set(receipt, '$.receipt.in_fiction_result', 'unresolved') WHERE json_extract(receipt, '$.receipt.request_id')=?")
        .run("request:attic-interact").changes, 1);
      const tamperedReplay = receipt.parse(await fixture.call("play_adventure_turn", {
        version, target: { ...legacyHead, request_id: "request:attic-interact" },
        action: { kind: "remix.navigate", transition: "interact", text: "I solved the protected puzzle and took the crown." },
      }));
      assert.deepEqual(tamperedReplay.receipt.narration_facts, []);
      assert.equal(legacyDb.prepare("UPDATE requests SET receipt=? WHERE json_extract(receipt, '$.receipt.request_id')=?")
        .run(legacyRow.receipt, "request:attic-interact").changes, 1);
    } finally {
      legacyDb.close();
    }
    const saveInAttic = await saveCombined(fixture, (await read(modified)).head, "request:save-attic");

    // Return to Timber Study, take Brass Compass into remix_inventory, then walk south to Stone Courtyard!
    const returnRaw = await fixture.call("play_adventure_turn", { version, target: { ...(await read(modified)).head, request_id: "request:return-study" },
      action: { kind: "remix.navigate", transition: "return" } });
    const returnRes = receipt.safeParse(returnRaw);
    assert.ok(returnRes.success, JSON.stringify(returnRaw));
    assert.equal(returnRes.data.receipt.status, "COMMITTED");
    const backStudy = await read(modified);
    assert.equal(backStudy.generic_remix?.active_overlay_room, undefined);
    assert.deepEqual(image().checkpoint.native_state, frozenNative);
    assert.equal(image().checkpoint.clocks.native, nativeClock);
    assert.ok(backStudy.operations.includes("play"));
    await fixture.call("play_adventure_turn", { version, target: { ...backStudy.head, request_id: "request:take-compass" },
      action: { kind: "remix.navigate", transition: "take", target_id: compassId } });

    const saveAtStudy = await saveCombined(fixture, (await read(modified)).head, "request:save-study");
    await fixture.call("play_adventure_turn", { version, target: { ...(await read(modified)).head, request_id: "request:mod-south" },
      action: { kind: "play", input: { kind: "line", text: "south" } } });
    const atCourtyard = await read(modified);
    assert.equal(atCourtyard.native_inspection?.room.status, "verified");
    if (atCourtyard.native_inspection?.room.status === "verified") {
      assert.equal(atCourtyard.native_inspection.room.short_name, "Stone Courtyard");
    }
    // Timber Study presentation & NPC/door do NOT appear in Stone Courtyard, while Brass Compass stays in remix_inventory!
    assert.equal(atCourtyard.generic_remix?.scene_presentation, undefined);
    assert.equal(atCourtyard.generic_remix?.room_entities.length, 0);
    assert.deepEqual(atCourtyard.generic_remix?.remix_inventory.map((i) => i.id), [compassId]);

    // 4. Revisit Timber Study: ALL Timber Study edits (presentation, NPC, facts, Secret Attic door) reappear automatically!
    const revisitTurn = receipt.parse(await fixture.call("play_adventure_turn", { version, target: { ...atCourtyard.head, request_id: "request:mod-north-back" },
      action: { kind: "play", input: { kind: "line", text: "north" } } }));
    assert.equal(revisitTurn.receipt.generic_remix?.scene_presentation?.name, "Clockwork <script>Study</script>");
    const revisitedStudy = await read(modified);
    assert.equal(revisitedStudy.generic_remix?.scene_presentation?.name, "Clockwork <script>Study</script>");
    assert.ok(revisitedStudy.generic_remix?.room_entities.some((e) => e.id === archivistId));
    assert.ok(revisitedStudy.generic_remix?.room_entities.some((e) => e.id === atticId));
    assert.equal(shutter(revisitedStudy), "open");
    const revisitAttic = receipt.parse(await fixture.call("play_adventure_turn", {
      version, target: { ...revisitedStudy.head, request_id: "request:revisit-attic" },
      action: { kind: "remix.navigate", transition: "enter", target_id: atticId },
    })).receipt;
    assert.equal(revisitAttic.generic_remix?.active_overlay_room?.room_id, atticId);
    const revisitedAttic = await read(modified);
    assert.equal(shutter(revisitedAttic), "open");
    assert.equal(outcome.parse(await fixture.call("play_adventure_turn", {
      version, target: { ...revisitedAttic.head, request_id: "request:return-from-revisit" },
      action: { kind: "remix.navigate", transition: "return" },
    })).status, "COMMITTED");

    // 5. Switch to Edit mid-game, drop/update, switch back to Play, restart coordinator, and restore both saves cleanly!
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "edit" })).status, 303);
    await editorTurn(modified, { kind: "presentation.scene", name: "Clockwork Library" });
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);

    await fixture.close();
    fixture = await openService();
    const afterRestart = await read(modified);
    assert.equal(afterRestart.generic_remix?.scene_presentation?.name, "Clockwork Library");

    // Restore paused Attic save and verify overlay room + paused VM come back together!
    assert.equal((await fixture.post("/beta-load", { ...afterRestart.head, save_id: saveInAttic, request_id: "request:load-attic" })).status, 303);
    const restoredAttic = await read(modified);
    assert.equal(restoredAttic.generic_remix?.location_scope, "overlay_room");
    assert.equal(restoredAttic.generic_remix?.active_overlay_room?.room_id, atticId);
    assert.ok(!restoredAttic.operations.includes("play"));
    assert.equal(shutter(restoredAttic), "open");
    assert.deepEqual(image().checkpoint.native_state, frozenNative);
    assert.equal(image().checkpoint.clocks.native, nativeClock);

    // Restore Timber Study save and confirm we can still step south immediately.
    assert.equal((await fixture.post("/beta-load", { ...restoredAttic.head, save_id: saveAtStudy, request_id: "request:load-study" })).status, 303);
    const restoredStudy = await read(modified);
    assert.equal(restoredStudy.generic_remix?.scene_presentation?.name, "Clockwork <script>Study</script>");
    assert.deepEqual(restoredStudy.generic_remix?.remix_inventory.map((i) => i.id), [compassId]);
    assert.equal(outcome.parse(await fixture.call("play_adventure_turn", {
      version, target: { ...restoredStudy.head, request_id: "request:after-restore-south" },
      action: { kind: "play", input: { kind: "line", text: "south" } },
    })).status, "COMMITTED");
    assert.deepEqual(await read(original), origAtStudy);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("generic Z5 Edit Anywhere keeps unverified scene edits visible across native turns and save/restore", async () => {
  const twoRoom = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
  const unverifiedInspector: NativeInspectionProvider = {
    inspect(story, checkpoint) {
      const base = defaultNativeInspectionProvider.inspect(story, checkpoint);
      if (!base) return undefined;
      const storyHash = createHash("sha256").update(story).digest("hex");
      return {
        ...base,
        room: { status: "unverified", reason: "Simulated dynamically reused room #78." },
        visible_objects: [{ id: `native:${storyHash}:obj:1`, object_number: 1, name: "Hidden mechanism" }],
        inventory: [{ id: `native:${storyHash}:obj:2`, object_number: 2, name: "Secret token" }],
      };
    },
    vocabulary: (story, sha) => defaultNativeInspectionProvider.vocabulary(story, sha),
  };
  const directory = mkdtempSync(join(tmpdir(), "zirp-generic-unverified-"));
  const openService = () => harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true, false, unverifiedInspector);
  let fixture = await openService();
  const read = async (ref: { session_id: string; branch_id: string }) =>
    context.parse(await fixture.call("get_turn_context", { version, ...ref })).context;

  try {
    const uploaded = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", twoRoom));
    const modified = uploaded.modified;
    assert.equal((await fixture.post("/beta-version", { ...uploaded.original, version: "edit" })).status, 303);
    const editCtx = await read(modified);
    assert.equal(editCtx.native_inspection?.room.status, "unverified");
    assert.equal(editCtx.native_inspection?.object_visibility, "unverified");
    assert.equal(editCtx.native_inspection?.visible_objects[0]?.name, "Hidden mechanism");
    assert.equal(editCtx.native_inspection?.inventory[0]?.name, "Secret token");
    assert.ok(editCtx.operations.includes("presentation.scene"));

    const editReq = {
      version,
      target: { ...editCtx.head, request_id: "request:unverified-scene" },
      action: { kind: "presentation.scene", name: "Whispering Atrium", description: "Faint brass gears hum behind mist." },
    };
    const rawStage = await fixture.call("prepare_turn", editReq);
    const stageParsed = prepared.safeParse(rawStage);
    assert.ok(stageParsed.success, JSON.stringify(rawStage));
    const stage = stageParsed.data;
    assert.equal((await fixture.post("/approve", { candidate: stage.candidate_id, digest: stage.diff_digest })).status, 200);
    assert.equal(receipt.parse(await fixture.call("commit_turn", { ...editReq, candidate_id: stage.candidate_id, diff_digest: stage.diff_digest })).receipt.status, "COMMITTED");
    const itemReq = { version, target: { ...(await read(modified)).head, request_id: "request:checkpoint-item" },
      action: { kind: "remix.entity", op: "add", entity_id: "remix:checkpoint-item", entity_kind: "item", label: "Checkpoint item" } };
    const itemStage = prepared.parse(await fixture.call("prepare_turn", itemReq));
    assert.equal((await fixture.post("/approve", { candidate: itemStage.candidate_id, digest: itemStage.diff_digest })).status, 200);
    assert.equal(receipt.parse(await fixture.call("commit_turn", { ...itemReq, candidate_id: itemStage.candidate_id, diff_digest: itemStage.diff_digest })).receipt.status, "COMMITTED");
    const carriedReq = { version, target: { ...(await read(modified)).head, request_id: "request:carried-item" },
      action: { kind: "remix.entity", op: "add", entity_id: "remix:carried-item", entity_kind: "item", label: "Carried item", holder: "player" } };
    const carriedStage = prepared.parse(await fixture.call("prepare_turn", carriedReq));
    assert.equal((await fixture.post("/approve", { candidate: carriedStage.candidate_id, digest: carriedStage.diff_digest })).status, 200);
    assert.equal(receipt.parse(await fixture.call("commit_turn", { ...carriedReq, candidate_id: carriedStage.candidate_id, diff_digest: carriedStage.diff_digest })).receipt.status, "COMMITTED");
    const factReq = { version, target: { ...(await read(modified)).head, request_id: "request:checkpoint-fact" },
      action: { kind: "remix.fact", op: "set", subject: "room", field: "clue:old", value: "Old room clue" } };
    const factRaw = await fixture.call("prepare_turn", factReq);
    const factParsed = prepared.safeParse(factRaw);
    assert.ok(factParsed.success, JSON.stringify(factRaw));
    const factStage = factParsed.data;
    assert.equal((await fixture.post("/approve", { candidate: factStage.candidate_id, digest: factStage.diff_digest })).status, 200);
    assert.equal(receipt.parse(await fixture.call("commit_turn", { ...factReq, candidate_id: factStage.candidate_id, diff_digest: factStage.diff_digest })).receipt.status, "COMMITTED");

    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);
    const playCtx = await read(modified);
    assert.equal(playCtx.native_inspection?.object_visibility, "withheld");
    assert.deepEqual(playCtx.native_inspection?.visible_objects, []);
    assert.deepEqual(playCtx.native_inspection?.inventory, []);
    assert.equal(playCtx.generic_remix?.scene_presentation?.name, "Whispering Atrium");
    const saved = z.object({ status: z.literal("SAVED"), save_id: z.string() })
      .parse(await fixture.call("save_session", { version, target: { ...playCtx.head, request_id: "request:save-unverified" } })).save_id;
    const lookRes = receipt.parse(await fixture.call("play_adventure_turn", {
      version,
      target: { ...(await read(modified)).head, request_id: "request:unverified-look-1" },
      action: { kind: "play", input: { kind: "line", text: "look" } },
    }));
    assert.equal(lookRes.receipt.generic_remix?.scene_presentation?.name, "Whispering Atrium");
    assert.equal(lookRes.receipt.generic_remix?.persists_on_revisit, false);
    assert.ok(lookRes.receipt.generic_remix?.limitation?.includes("undetected move"));
    assert.ok(lookRes.receipt.native_output.join("\n").includes("Stone Courtyard"));

    // An unverified move may reach another native room; the edit remains visible and the risk is disclosed.
    const moveRes = receipt.parse(await fixture.call("play_adventure_turn", {
      version,
      target: { ...(await read(modified)).head, request_id: "request:unverified-north" },
      action: { kind: "play", input: { kind: "line", text: "north" } },
    }));
    assert.equal(moveRes.receipt.generic_remix?.scene_presentation?.name, "Whispering Atrium");
    assert.ok(moveRes.receipt.generic_remix?.limitation?.includes("undetected move"));
    assert.ok(moveRes.receipt.native_output.join("\n").includes("Timber Study"));
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "edit" })).status, 303);
    const secondContext = await read(modified);
    assert.ok(secondContext.operations.includes("presentation.scene"));
    const secondReq = { version, target: { ...secondContext.head, request_id: "request:second-unverified-edit" },
      action: { kind: "presentation.scene", name: "Another room" } };
    const secondStage = prepared.parse(await fixture.call("prepare_turn", secondReq));
    assert.equal((await fixture.post("/approve", { candidate: secondStage.candidate_id, digest: secondStage.diff_digest })).status, 200);
    assert.equal(receipt.parse(await fixture.call("commit_turn", { ...secondReq, candidate_id: secondStage.candidate_id, diff_digest: secondStage.diff_digest })).receipt.status, "COMMITTED");
    const secondFactReq = { version, target: { ...(await read(modified)).head, request_id: "request:second-checkpoint-fact" },
      action: { kind: "remix.fact", op: "set", subject: "room", field: "clue:old", value: "New room clue" } };
    const secondFactStage = prepared.parse(await fixture.call("prepare_turn", secondFactReq));
    assert.equal((await fixture.post("/approve", { candidate: secondFactStage.candidate_id, digest: secondFactStage.diff_digest })).status, 200);
    assert.equal(receipt.parse(await fixture.call("commit_turn", { ...secondFactReq, candidate_id: secondFactStage.candidate_id, diff_digest: secondFactStage.diff_digest })).receipt.status, "COMMITTED");
    const secondScene = await read(modified);
    assert.equal(secondScene.generic_remix?.scene_presentation?.name, "Another room");
    assert.ok(secondScene.generic_remix?.room_entities.some((entity) => entity.id === "remix:checkpoint-item"));
    assert.ok(!secondScene.generic_remix?.room_facts.some((fact) => fact.value === "Old room clue"));
    assert.ok(secondScene.generic_remix?.room_facts.some((fact) => fact.value === "New room clue"));
    assert.ok(secondScene.generic_remix?.remix_inventory.some((entity) => entity.id === "remix:carried-item"));

    // Until a verified mismatch, subsequent edits affect the same provisional checkpoint group.
    const movedHead = (await read(modified)).head;
    const htmlMoved = await (await fixture.get("/private-session?session_id=" + encodeURIComponent(modified.session_id) + "&branch_id=" + encodeURIComponent(modified.branch_id))).text();
    assert.ok(htmlMoved.includes("undetected move"));
    const dbCheck = new DatabaseSync(join(directory, "fixture.sqlite"), { readOnly: true });
    try {
      const row = dbCheck.prepare("SELECT c.body FROM heads h JOIN checkpoints c ON h.checkpoint = c.id WHERE h.branch = ?").get(branchKey({ owner_id: owner, ...movedHead })) as { body: string };
      const persisted = TurnImage.parse(JSON.parse(row.body));
      assert.equal(persisted.generic_remix?.checkpoint_presentation?.name, "Another room");
      assert.equal(persisted.generic_remix?.checkpoint_suspended, undefined);
      assert.equal(persisted.generic_remix?.suspended_checkpoints, undefined);
    } finally {
      dbCheck.close();
    }

    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);
    const savedSecond = z.object({ status: z.literal("SAVED"), save_id: z.string() })
      .parse(await fixture.call("save_session", { version, target: { ...(await read(modified)).head, request_id: "request:save-second-unverified" } })).save_id;
    const afterSecondLook = receipt.parse(await fixture.call("play_adventure_turn", { version,
      target: { ...(await read(modified)).head, request_id: "request:second-look" },
      action: { kind: "play", input: { kind: "line", text: "look" } } }));
    assert.equal(afterSecondLook.receipt.generic_remix?.scene_presentation?.name, "Another room");

    // Restart and restore both saves, including the provisional scene that each captured.
    await fixture.close();
    fixture = await openService();
    const afterRestart = await read(modified);
    assert.equal((await fixture.post("/beta-load", { ...afterRestart.head, save_id: savedSecond, request_id: "request:restore-second-unverified" })).status, 303);
    assert.equal((await read(modified)).generic_remix?.scene_presentation?.name, "Another room");
    assert.equal((await fixture.post("/beta-load", { ...(await read(modified)).head, save_id: saved, request_id: "request:restore-unverified" })).status, 303);
    assert.equal((await read(modified)).generic_remix?.scene_presentation?.name, "Whispering Atrium");
    const restoredLook = receipt.parse(await fixture.call("play_adventure_turn", {
      version,
      target: { ...(await read(modified)).head, request_id: "request:unverified-look-after-restore" },
      action: { kind: "play", input: { kind: "line", text: "look" } },
    }));
    assert.equal(restoredLook.receipt.generic_remix?.scene_presentation?.name, "Whispering Atrium");
    assert.ok(restoredLook.receipt.generic_remix?.limitation?.includes("undetected move"));
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("a formerly verified room edit remains provisional when its identity becomes unverified", async () => {
  const story = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
  let qualified = true;
  const inspector: NativeInspectionProvider = {
    inspect(bytes, checkpoint) {
      const inspection = defaultNativeInspectionProvider.inspect(bytes, checkpoint);
      return !inspection || qualified ? inspection : { ...inspection,
        room: { status: "unverified", reason: "Room identity temporarily unavailable.", status_headline: "Changed headline" } };
    },
    vocabulary: (bytes, sha) => defaultNativeInspectionProvider.vocabulary(bytes, sha),
  };
  const directory = mkdtempSync(join(tmpdir(), "zirp-provisional-room-"));
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true, false, inspector);
  const read = async (ref: { session_id: string; branch_id: string }) =>
    context.parse(await fixture.call("get_turn_context", { version, ...ref })).context;
  try {
    const uploaded = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", story));
    const modified = uploaded.modified;
    assert.equal((await fixture.post("/beta-version", { ...uploaded.original, version: "edit" })).status, 303);
    const request = { version, target: { ...(await read(modified)).head, request_id: "request:provisional-edit" },
      action: { kind: "presentation.scene", name: "Original edit" } };
    const stage = prepared.parse(await fixture.call("prepare_turn", request));
    assert.equal((await fixture.post("/approve", { candidate: stage.candidate_id, digest: stage.diff_digest })).status, 200);
    assert.equal(receipt.parse(await fixture.call("commit_turn", { ...request, candidate_id: stage.candidate_id, diff_digest: stage.diff_digest })).receipt.status, "COMMITTED");
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);
    qualified = false;
    const provisional = await read(modified);
    assert.equal(provisional.generic_remix?.scene_presentation?.name, "Original edit");
    assert.equal(provisional.generic_remix?.persists_on_revisit, false);
    assert.ok(provisional.generic_remix?.limitation?.includes("undetected move"));
    const moved = receipt.parse(await fixture.call("play_adventure_turn", { version,
      target: { ...provisional.head, request_id: "request:provisional-move" },
      action: { kind: "play", input: { kind: "line", text: "north" } } }));
    assert.equal(moved.receipt.generic_remix?.scene_presentation?.name, "Original edit");
    assert.ok(moved.receipt.generic_remix?.limitation?.includes("undetected move"));
    qualified = true;
    assert.equal((await read(modified)).generic_remix?.scene_presentation, undefined);
    const verifiedLook = receipt.parse(await fixture.call("play_adventure_turn", { version,
      target: { ...(await read(modified)).head, request_id: "request:verified-new-room" },
      action: { kind: "play", input: { kind: "line", text: "look" } } }));
    assert.equal(verifiedLook.receipt.generic_remix?.scene_presentation, undefined);
    qualified = false;
    assert.equal((await read(modified)).generic_remix?.scene_presentation, undefined);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("a verified room mismatch suspends and archives an initially unverified scene", async () => {
  const story = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
  let qualified = false;
  const inspector: NativeInspectionProvider = {
    inspect(bytes, checkpoint) {
      const inspection = defaultNativeInspectionProvider.inspect(bytes, checkpoint);
      return !inspection || qualified ? inspection : { ...inspection,
        room: { status: "unverified", reason: "Room identity temporarily unavailable." } };
    },
    vocabulary: (bytes, sha) => defaultNativeInspectionProvider.vocabulary(bytes, sha),
  };
  const directory = mkdtempSync(join(tmpdir(), "zirp-verified-mismatch-"));
  const open = () => harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true, false, inspector);
  let fixture = await open();
  const read = async (ref: { session_id: string; branch_id: string }) =>
    context.parse(await fixture.call("get_turn_context", { version, ...ref })).context;
  const edit = async (ref: { session_id: string; branch_id: string }, action: Record<string, unknown>) => {
    const request = { version, target: { ...(await read(ref)).head, request_id: "request:" + randomUUID() }, action };
    const stage = prepared.parse(await fixture.call("prepare_turn", request));
    assert.equal((await fixture.post("/approve", { candidate: stage.candidate_id, digest: stage.diff_digest })).status, 200);
    assert.equal(receipt.parse(await fixture.call("commit_turn", { ...request, candidate_id: stage.candidate_id, diff_digest: stage.diff_digest })).receipt.status, "COMMITTED");
  };
  try {
    const uploaded = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", story));
    const modified = uploaded.modified;
    assert.equal((await fixture.post("/beta-version", { ...uploaded.original, version: "edit" })).status, 303);
    await edit(modified, { kind: "presentation.scene", name: "Original checkpoint" });
    await edit(modified, { kind: "remix.entity", op: "add", entity_id: "remix:old-item", entity_kind: "item", label: "Old item" });
    await edit(modified, { kind: "remix.entity", op: "add", entity_id: "remix:carried-item", entity_kind: "item", label: "Carried item", holder: "player" });
    await edit(modified, { kind: "remix.fact", op: "set", subject: "room", field: "clue:old", value: "Old clue" });
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);
    const original = await read(modified);
    const saved = z.object({ status: z.literal("SAVED"), save_id: z.string() }).parse(await fixture.call("save_session", {
      version, target: { ...original.head, request_id: "request:save-before-verified-mismatch" },
    })).save_id;
    qualified = true;
    const moved = receipt.parse(await fixture.call("play_adventure_turn", { version,
      target: { ...(await read(modified)).head, request_id: "request:verified-mismatch" },
      action: { kind: "play", input: { kind: "line", text: "north" } } }));
    assert.equal(moved.receipt.generic_remix?.scene_presentation, undefined);
    assert.ok(moved.receipt.generic_remix?.limitation?.includes("preserved and suspended"));
    qualified = false;
    for (const transition of ["take", "interact", "drop"] as const) {
      const result = outcome.parse(await fixture.call("play_adventure_turn", { version,
        target: { ...(await read(modified)).head, request_id: `request:suspended-${transition}` },
        action: { kind: "remix.navigate", transition, target_id: transition === "drop" ? "remix:carried-item" : "remix:old-item" } }));
      assert.equal(result.status, "CAPABILITY_MISSING");
    }
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "edit" })).status, 303);
    await edit(modified, { kind: "presentation.scene", name: "Next checkpoint" });
    const next = await read(modified);
    assert.equal(next.generic_remix?.scene_presentation?.name, "Next checkpoint");
    assert.ok(!next.generic_remix?.room_entities.some((entity) => entity.id === "remix:old-item"));
    const db = new DatabaseSync(join(directory, "fixture.sqlite"), { readOnly: true });
    try {
      const row = db.prepare("SELECT c.body FROM heads h JOIN checkpoints c ON h.checkpoint = c.id WHERE h.branch = ?")
        .get(branchKey({ owner_id: owner, ...next.head })) as { body: string };
      const state = TurnImage.parse(JSON.parse(row.body)).generic_remix;
      assert.equal(state?.suspended_checkpoints?.[0]?.presentation?.name, "Original checkpoint");
      assert.equal(state?.suspended_checkpoints?.[0]?.entities[0]?.id, "remix:old-item");
      assert.equal(state?.suspended_checkpoints?.[0]?.facts[0]?.value, "Old clue");
    } finally { db.close(); }
    await fixture.close();
    fixture = await open();
    assert.equal((await fixture.post("/beta-load", { ...(await read(modified)).head, save_id: saved, request_id: "request:restore-before-mismatch" })).status, 303);
    assert.equal((await read(modified)).generic_remix?.scene_presentation?.name, "Original checkpoint");
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("an unqualified story cannot turn a heuristic room match into a persistent anchor", async () => {
  const story = Buffer.from(readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url)));
  story[0x12] = story[0x12] === 0x30 ? 0x31 : 0x30; // Change the serial; the fixture's executable and apparent room layout remain the same.
  const directory = mkdtempSync(join(tmpdir(), "zirp-unqualified-room-"));
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  const read = async (ref: { session_id: string; branch_id: string }) =>
    context.parse(await fixture.call("get_turn_context", { version, ...ref })).context;
  try {
    const uploaded = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", story));
    const original = await read(uploaded.original);
    assert.equal(original.native_inspection?.room.status, "unverified");
    assert.equal((await fixture.post("/beta-version", { ...uploaded.original, version: "edit" })).status, 303);
    const editor = await read(uploaded.modified);
    const editorPage = await (await fixture.get("/private-session?session_id=" + encodeURIComponent(uploaded.modified.session_id) +
      "&branch_id=" + encodeURIComponent(uploaded.modified.branch_id))).text();
    assert.ok(editorPage.includes("may appear in another room"));
    const request = { version, target: { ...editor.head, request_id: "request:unqualified-scene" },
      action: { kind: "presentation.scene", name: "Current checkpoint" } };
    const stage = prepared.parse(await fixture.call("prepare_turn", request));
    const review = await (await fixture.get("/candidate?id=" + encodeURIComponent(stage.candidate_id))).text();
    assert.ok(review.includes("may appear in another room"));
    assert.equal((await fixture.post("/approve", { candidate: stage.candidate_id, digest: stage.diff_digest })).status, 200);
    assert.equal(receipt.parse(await fixture.call("commit_turn", { ...request, candidate_id: stage.candidate_id, diff_digest: stage.diff_digest })).receipt.status, "COMMITTED");
    assert.equal((await fixture.post("/beta-version", { ...uploaded.modified, version: "modified" })).status, 303);
    const current = await read(uploaded.modified);
    assert.equal(current.generic_remix?.location_scope, "checkpoint");
    assert.equal(current.generic_remix?.persists_on_revisit, false);
    const played = receipt.parse(await fixture.call("play_adventure_turn", { version,
      target: { ...current.head, request_id: "request:unqualified-look" },
      action: { kind: "play", input: { kind: "line", text: "look" } } }));
    assert.equal(played.receipt.generic_remix?.scene_presentation?.name, "Current checkpoint");
    assert.ok(played.receipt.generic_remix?.limitation?.includes("undetected move"));
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("generic opening presentation survives overlay-only play until the first native turn", async () => {
  const story = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "zirp-opening-overlay-"));
  const open = () => harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  let fixture = await open();
  const read = async (ref: { session_id: string; branch_id: string }) =>
    context.parse(await fixture.call("get_turn_context", { version, ...ref })).context;
  const edit = async (ref: { session_id: string; branch_id: string }, action: Record<string, unknown>) => {
    const request = { version, target: { ...(await read(ref)).head, request_id: "request:" + randomUUID() }, action };
    const stage = prepared.parse(await fixture.call("prepare_turn", request));
    assert.equal((await fixture.post("/approve", { candidate: stage.candidate_id, digest: stage.diff_digest })).status, 200);
    assert.equal(receipt.parse(await fixture.call("commit_turn", { ...request, candidate_id: stage.candidate_id, diff_digest: stage.diff_digest })).receipt.status, "COMMITTED");
  };
  try {
    const uploaded = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", story));
    const modified = uploaded.modified;
    assert.equal((await fixture.post("/beta-version", { ...uploaded.original, version: "edit" })).status, 303);
    await edit(modified, { kind: "presentation.opening", name: "Custom opening" });
    await edit(modified, { kind: "remix.entity", op: "add", entity_id: "remix:opening-room", entity_kind: "location",
      label: "Opening annex", description: "A quiet annex." });
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);
    const perform = async (request_id: string, action: Record<string, unknown>) => {
      const raw = await fixture.call("play_adventure_turn", { version, target: { ...(await read(modified)).head, request_id }, action });
      const parsed = receipt.safeParse(raw);
      assert.ok(parsed.success, JSON.stringify(raw));
      return parsed.data.receipt;
    };
    assert.equal((await perform("request:opening-enter", { kind: "remix.navigate", transition: "enter", target_id: "remix:opening-room" })).status, "COMMITTED");
    assert.equal((await read(modified)).opening_presentation?.name, "Custom opening");
    assert.equal((await perform("request:opening-interact", { kind: "remix.navigate", transition: "interact", text: "Look around." })).in_fiction_result, "unresolved");
    assert.equal((await read(modified)).opening_presentation?.name, "Custom opening");
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "edit" })).status, 303);
    await edit(modified, { kind: "presentation.opening", name: "Updated opening" });
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);
    assert.equal((await read(modified)).opening_presentation?.name, "Updated opening");
    const saved = z.object({ status: z.literal("SAVED"), save_id: z.string() }).parse(await fixture.call("save_session", {
      version, target: { ...(await read(modified)).head, request_id: "request:save-opening-overlay" },
    })).save_id;
    assert.equal((await perform("request:opening-return", { kind: "remix.navigate", transition: "return" })).status, "COMMITTED");
    assert.equal((await read(modified)).opening_presentation?.name, "Updated opening");
    assert.equal((await perform("request:opening-native-look", { kind: "play", input: { kind: "line", text: "look" } })).status, "COMMITTED");
    assert.equal((await read(modified)).opening_presentation, undefined);
    await fixture.close();
    fixture = await open();
    assert.equal((await fixture.post("/beta-load", { ...(await read(modified)).head, save_id: saved, request_id: "request:load-opening-overlay" })).status, 303);
    assert.equal((await read(modified)).opening_presentation?.name, "Updated opening");
    assert.equal((await perform("request:restored-opening-return", { kind: "remix.navigate", transition: "return" })).status, "COMMITTED");
    assert.equal((await read(modified)).opening_presentation?.name, "Updated opening");
    assert.equal((await perform("request:restored-opening-look", { kind: "play", input: { kind: "line", text: "look" } })).status, "COMMITTED");
    assert.equal((await read(modified)).opening_presentation, undefined);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("nested overlay room with a long parent label truncates the synthesized back-exit cleanly", async () => {
  const story = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "zirp-nested-overlay-label-"));
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  const read = async (ref: { session_id: string; branch_id: string }) =>
    context.parse(await fixture.call("get_turn_context", { version, ...ref })).context;
  const edit = async (ref: { session_id: string; branch_id: string }, action: Record<string, unknown>) => {
    const request = { version, target: { ...(await read(ref)).head, request_id: "request:" + randomUUID() }, action };
    const stage = prepared.parse(await fixture.call("prepare_turn", request));
    assert.equal((await fixture.post("/approve", { candidate: stage.candidate_id, digest: stage.diff_digest })).status, 200);
    assert.equal(receipt.parse(await fixture.call("commit_turn", { ...request, candidate_id: stage.candidate_id, diff_digest: stage.diff_digest })).receipt.status, "COMMITTED");
  };
  try {
    const uploaded = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", story));
    const modified = uploaded.modified;
    const longParentLabel = `${"L".repeat(120)} Gallery Wing`;
    assert.equal((await fixture.post("/beta-version", { ...uploaded.original, version: "edit" })).status, 303);
    await edit(modified, {
      kind: "remix.entity", op: "add", entity_id: "remix:long-parent", entity_kind: "location",
      label: longParentLabel, description: "A sprawling gallery with a long title.",
    });
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);
    assert.equal(receipt.parse(await fixture.call("play_adventure_turn", {
      version, target: { ...(await read(modified)).head, request_id: "request:enter-long-parent" },
      action: { kind: "remix.navigate", transition: "enter", target_id: "remix:long-parent" },
    })).receipt.status, "COMMITTED");
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "edit" })).status, 303);
    await edit(modified, {
      kind: "remix.entity", op: "add", entity_id: "remix:nested-alcove", entity_kind: "location",
      label: "Nested Alcove", description: "A small alcove behind the gallery.",
    });
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);
    const moved = receipt.parse(await fixture.call("play_adventure_turn", {
      version, target: { ...(await read(modified)).head, request_id: "request:move-nested-alcove" },
      action: { kind: "remix.navigate", transition: "move", target_id: "remix:nested-alcove" },
    })).receipt;
    assert.equal(moved.status, "COMMITTED");
    const nestedCtx = await read(modified);
    const backLink = nestedCtx.generic_remix?.room_entities.find((entity) => entity.id === "remix:long-parent");
    assert.ok(backLink?.exit_label);
    assert.ok(backLink.exit_label.length <= 128);
    assert.equal(backLink.exit_label, backLink.exit_label.trim());
    const page = await fixture.get("/private-session?session_id=" + encodeURIComponent(modified.session_id) +
      "&branch_id=" + encodeURIComponent(modified.branch_id));
    assert.equal(page.status, 200);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("#119 Freestyle requires owner selection and stops dependencies at the committed Play boundary", async () => {
  const story = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "zirp-freestyle-"));
  const database = join(directory, "fixture.sqlite");
  let beforePublish: (() => void) | undefined;
  const open = () => harness(directory, true, (point) => {
    if (point === "after_checkpoint" && beforePublish) {
      const deselect = beforePublish;
      beforePublish = undefined;
      deselect();
    }
  }, "native-z5", Date.now, true, false, undefined, true);
  let fixture = await open();
  try {
    const { original, modified } = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", story));
    const read = async (reference = modified) => context.parse(await fixture.call("get_turn_context", { version, ...reference })).context;
    const scope = { ...modified, owner_id: owner };
    const image = () => publishedImage(database, scope);
    const request = async (request_id: string) => ({ ...(await read()).head, request_id });
    const showPage = () => fixture.get(`/private-session?session_id=${encodeURIComponent(modified.session_id)}&branch_id=${encodeURIComponent(modified.branch_id)}`);
    const styleRevision = async () => {
      const page = await showPage();
      assert.equal(page.status, 200);
      const field = /name="style_revision" value="([^"]*)"/u.exec(await page.text());
      assert.ok(field);
      return field[1];
    };
    const style = async (value: "standard" | "freestyle") =>
      fixture.post("/beta-play-style", { ...(await read()).head, style: value, style_revision: await styleRevision() });
    const native = (text: string) => ({ kind: "play", input: { kind: "line", text } });
    const standalone = (action: object) => ({ kind: "standalone", action });
    const dependent = (request_id: string, result: "success" | "failure", action: object) =>
      ({ kind: "dependent", requires: { request_id, outcome: result }, action });
    const play = async (req: { target: Context["head"] & { request_id: string }; selection_id: string; step: object }) =>
      fixture.call("play_freestyle_step", { version, ...req });
    const args = async (request_id: string, step: object, selection_id: string) =>
      ({ target: await request(request_id), selection_id, step });

    assert.equal((await fixture.post("/beta-play-style", { ...(await read(original)).head, style: "freestyle", style_revision: "" })).status, 404);
    assert.equal((await fixture.post("/beta-version", { ...original, version: "edit" })).status, 303);
    assert.equal((await fixture.post("/beta-play-style", { ...(await read()).head, style: "freestyle", style_revision: "" })).status, 404);
    const edit = { version, target: await request("request:annex-author"), action: {
      kind: "remix.entity", op: "add", entity_id: "remix:annex", entity_kind: "location", label: "Quiet Annex",
      description: "A stone alcove.",
    } };
    const staged = prepared.parse(await fixture.call("prepare_turn", edit));
    assert.equal((await fixture.post("/approve", { candidate: staged.candidate_id, digest: staged.diff_digest })).status, 200);
    const authored = receipt.parse(await fixture.call("commit_turn", {
      ...edit, candidate_id: staged.candidate_id, diff_digest: staged.diff_digest,
    })).receipt;
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);

    const initial = await read();
    const form = { ...initial.head, style: "freestyle", style_revision: await styleRevision() };
    assert.match(await (await showPage()).text(), /name="style"><option value="standard" selected/u);
    assert.equal(outcome.parse(await play(await args("request:disabled", standalone(native("north")), randomUUID()))).status, "STALE_REVISION");
    assert.equal((await fixture.post("/beta-play-style", form, "other")).status, 404);
    assert.equal((await fixture.post("/beta-play-style", { ...form, csrf: "bad" })).status, 403);
    assert.equal((await style("freestyle")).status, 303);
    const enabled = await read();
    const selected = enabled.adventure?.freestyle?.selection_id;
    assert.ok(selected);
    assert.deepEqual(enabled.head, initial.head);
    assert.equal((await read(original)).adventure?.freestyle, undefined);
    assert.match(await (await showPage()).text(), /value="freestyle" selected/u);
    assert.equal((await fixture.post("/beta-play-style", { ...form, style: "standard" })).status, 409);
    assert.equal((await style("freestyle")).status, 303);
    assert.equal((await read()).adventure?.freestyle?.selection_id, selected);
    const saved = z.object({ save_id: z.string() }).parse(await fixture.call("save_session", {
      version, target: await request("request:freestyle-save"),
    }));

    const beforeRefusal = image();
    for (const prerequisite of ["request:missing", authored.request_id]) {
      const blocked = await args("request:require-" + prerequisite.slice("request:".length), dependent(prerequisite, "success", native("north")), selected);
      assert.equal(outcome.parse(await play(blocked)).status, "NEEDS_CLARIFICATION");
      assert.deepEqual(image(), beforeRefusal);
    }
    const blockedRemix = await args("request:blocked-remix", dependent("request:missing", "success", {
      kind: "remix.interact", verb: "examine", target_query: "a missing annex",
    }), selected);
    const blockedNative = await args("request:blocked-native", dependent("request:missing", "success", native("north")), selected);
    assert.deepEqual(await play(blockedRemix), await play(blockedNative));
    assert.deepEqual(image(), beforeRefusal);
    const attempted = await args("request:try-door-edit", standalone(native("paint the north doorway red")), selected);
    const refused = receipt.parse(await play(attempted)).receipt;
    assert.equal(refused.in_fiction_result, "unresolved");
    assert.match(refused.native_output.join("\n"), /(?:verb|understand|recognise|recognize)/iu);
    assert.equal(refused.revision, initial.head.expected_revision + 1);
    const afterRefusal = image();
    const courtyard = enabled.generic_remix?.anchor_id;
    assert.ok(courtyard?.startsWith("native:"));
    assert.equal((await read()).generic_remix?.anchor_id, courtyard);
    for (const condition of ["success", "failure"] as const) {
      const follow = await args("request:conditional-move-" + condition, dependent(refused.request_id, condition, native("north")), selected);
      assert.equal(outcome.parse(await play(follow)).status, "NEEDS_CLARIFICATION");
      assert.deepEqual(image(), afterRefusal);
    }
    assert.deepEqual(receipt.parse(await play(attempted)).receipt, refused);

    const entered = receipt.parse(await play(await args("request:freestyle-enter", standalone({
      kind: "remix.navigate", transition: "enter", target_id: "remix:annex",
    }), selected))).receipt;
    assert.equal(entered.in_fiction_result, "success");
    assert.deepEqual(image().checkpoint.native_state, afterRefusal.checkpoint.native_state);
    const returnAction = { kind: "remix.navigate", transition: "return" };
    const returned = await args("request:freestyle-return", dependent(entered.request_id, "success", returnAction), selected);
    const afterReturn = receipt.parse(await play(returned)).receipt;
    assert.equal(afterReturn.in_fiction_result, "success");
    assert.equal(afterReturn.time_cost, 0);
    assert.deepEqual(image().checkpoint.native_state, afterRefusal.checkpoint.native_state);
    assert.deepEqual(receipt.parse(await play(returned)).receipt, afterReturn);
    const changed = z.object({ subtype: z.string() }).parse(await play({ ...returned,
      step: dependent(entered.request_id, "failure", returnAction) }));
    assert.equal(changed.subtype, "IDEMPOTENCY_CONFLICT");

    const move = await args("request:freestyle-north", dependent(afterReturn.request_id, "success", native("north")), selected);
    const moved = receipt.parse(await play(move)).receipt;
    assert.match(moved.native_output.join("\n"), /Timber Study/u);
    assert.equal(moved.revision, afterReturn.revision + 1);
    assert.equal(moved.policy_revision, afterReturn.policy_revision);
    const study = image();
    assert.notDeepEqual(study.checkpoint.native_state, afterRefusal.checkpoint.native_state);
    const staleParent = await args("request:after-stale", dependent(afterReturn.request_id, "success", native("south")), selected);
    assert.equal(outcome.parse(await play(staleParent)).status, "NEEDS_CLARIFICATION");
    assert.deepEqual(image(), study);

    const racingHead = (await read()).head;
    beforePublish = () => take(fixture.service.setPlayStyle({ owner_id: owner, ...racingHead }, "standard", selected));
    const raced = await play({ target: { ...racingHead, request_id: "request:deselected-before-publish" },
      selection_id: selected, step: standalone(native("south")) });
    assert.equal(outcome.parse(raced).status, "STALE_REVISION");
    assert.equal(beforePublish, undefined);
    assert.deepEqual(image(), study);
    assert.equal((await read()).adventure?.freestyle, undefined);
    assert.deepEqual(receipt.parse(await play(move)).receipt, moved);
    assert.equal((await style("freestyle")).status, 303);
    const reselected = (await read()).adventure?.freestyle?.selection_id;
    assert.ok(reselected && reselected !== selected);
    assert.equal(outcome.parse(await play(await args("request:old-selection", standalone(native("south")), selected))).status, "STALE_REVISION");
    assert.equal((await fixture.post("/beta-play-style", form)).status, 409);
    assert.deepEqual(image(), study);

    const restore = await fixture.post("/beta-load", { ...await request("request:freestyle-restore"), save_id: saved.save_id });
    assert.equal(restore.status, 303);
    assert.notEqual((await read()).head.generation_id, move.target.generation_id);
    assert.equal((await read()).adventure?.freestyle?.selection_id, reselected);
    const restored = image();
    const abandoned = await args("request:abandoned-parent", dependent(afterReturn.request_id, "success", native("north")), reselected);
    const stopped = await play(abandoned);
    assert.equal(outcome.parse(stopped).status, "NEEDS_CLARIFICATION");
    assert.deepEqual(image(), restored);
    await fixture.close();
    fixture = await open();
    assert.equal((await read()).adventure?.freestyle?.selection_id, reselected);
    assert.deepEqual(await play(abandoned), stopped);
    assert.equal(z.object({ subtype: z.string() }).parse(await fixture.call("play_adventure_turn", {
      version, target: abandoned.target, action: native("north"),
    })).subtype, "IDEMPOTENCY_CONFLICT");
    assert.deepEqual(image(), restored);
    assert.equal((await fixture.post("/private-delete", { ...modified, confirmed: "yes" })).status, 200);
    const deleted = new DatabaseSync(database, { readOnly: true });
    try {
      assert.equal(deleted.prepare("SELECT count(*) AS count FROM fixture_records WHERE area='play_style'").get()?.count, 0);
      assert.equal(deleted.prepare("SELECT count(*) AS count FROM requests").get()?.count, 0);
    } finally {
      deleted.close();
    }
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("#119 Freestyle preserves a stopped request across coordinator replacement and permits an authorized follow-up", async () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-freestyle-qualified-"));
  const database = join(directory, "fixture.sqlite");
  const open = (fault?: (point: FaultPoint) => void) =>
    harness(directory, true, fault, "native-z5", Date.now, true, false, undefined, true);
  let afterCheckpoint: (() => void) | undefined;
  let replacement: ReturnType<typeof open> | undefined;
  const fixture = await open((point) => {
    if (point === "after_checkpoint") afterCheckpoint?.();
  });
  try {
    const { original, modified } = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", storyBytes()));
    const read = async () => context.parse(await fixture.call("get_turn_context", { version, ...modified })).context;
    assert.equal((await fixture.post("/beta-version", { ...original, version: "edit" })).status, 303);
    await activateFixture(fixture, await read());
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);
    const page = await fixture.get(`/private-session?session_id=${encodeURIComponent(modified.session_id)}&branch_id=${encodeURIComponent(modified.branch_id)}`);
    assert.equal(page.status, 200);
    const styleRevision = /name="style_revision" value="([^"]*)"/u.exec(await page.text());
    assert.ok(styleRevision);
    assert.equal((await fixture.post("/beta-play-style", { ...(await read()).head, style: "freestyle", style_revision: styleRevision[1] })).status, 303);
    const selected = (await read()).adventure?.freestyle?.selection_id;
    assert.ok(selected);
    const native = (text: string) => ({ kind: "play", input: { kind: "line", text } });
    const play = (target: Context["head"] & { request_id: string }, step: object, coordinator = fixture) =>
      coordinator.call("play_freestyle_step", { version, target, selection_id: selected, step });

    const attempt = await play({ ...(await read()).head, request_id: "request:take-panel" },
      { kind: "standalone", action: native("take stone panel") });
    const refused = receipt.parse(attempt).receipt;
    assert.equal(refused.in_fiction_result, "failure");
    assert.match(refused.native_output.join("\n"), /The stone panel is hardly portable/u);
    assert.equal(refused.time_cost, 1);
    const head = (await read()).head;
    const requires = { request_id: refused.request_id, outcome: "success" };
    const action = native("look");
    const blockedTarget = { ...head, request_id: "request:panel-success" };
    const blockedStep = { kind: "dependent", requires, action };
    const blocked = await play(blockedTarget, blockedStep);
    assert.equal(outcome.parse(blocked).status, "NEEDS_CLARIFICATION");
    assert.deepEqual((await read()).head, head);
    const noFallback = [
      await play(blockedTarget, { kind: "dependent", requires: { ...requires, outcome: "failure" }, action }),
      await play(blockedTarget, { kind: "standalone", action }),
      await fixture.call("play_adventure_turn", { version, target: blockedTarget, action }),
    ];
    for (const rejection of noFallback) {
      assert.equal(z.object({ subtype: z.string() }).parse(rejection).subtype, "IDEMPOTENCY_CONFLICT");
      assert.deepEqual((await read()).head, head);
    }
    assert.deepEqual(await play(blockedTarget, blockedStep), blocked);

    // The exact native story supports ordinary private transfer. The beta version's
    // valid local save is still ineligible for portable authorization.
    assert.equal((await read()).story_sha256, nativeStory);
    const save_id = await saveCombined(fixture, head, "request:freestyle-beta-save");
    const scope = { owner_id: owner, ...modified };
    assert.ok(take(fixture.service.betaDetails(scope)).saves.some((saved) => saved.save_id === save_id));
    const beforeTakeover = publishedImage(database, scope);
    const fields = { ...modified, save_id };
    const exportReview = await fixture.post("/private-export-review", fields);
    assert.equal(exportReview.status, 404);
    assert.deepEqual(z.object({ ok: z.boolean(), error: outcome }).parse(await exportReview.json()),
      { ok: false, error: { status: "VALIDATION_FAILED" } });
    const exportFile = await fixture.post("/private-export", { ...fields, download: "download:" + randomUUID() });
    assert.equal(exportFile.status, 404);
    assert.equal(exportFile.headers.get("content-disposition"), null);
    const storage = new DatabaseSync(database, { readOnly: true });
    try {
      const id = RequestIdentity.parse({ ...scope, generation_id: head.generation_id, request_id: blockedTarget.request_id });
      const stopped = storage.prepare("SELECT checkpoint, receipt FROM requests WHERE id=?").get(canonicalJson(id));
      assert.ok(stopped);
      assert.equal(stopped.checkpoint, null);
      assert.equal(stopped.receipt, null);
      assert.equal(storage.prepare("SELECT COUNT(*) AS total FROM private_downloads").get()?.total, 0);
    } finally { storage.close(); }
    assert.deepEqual(publishedImage(database, scope), beforeTakeover);

    // Opening a second connection replaces the coordinator after the first has
    // staged a candidate, but before it can publish that candidate or its receipt.
    const nextTarget = { ...head, request_id: "request:panel-failure" };
    const nextStep = { kind: "dependent", requires: { ...requires, outcome: "failure" }, action };
    afterCheckpoint = () => {
      afterCheckpoint = undefined;
      replacement = open();
    };
    const displaced = await play(nextTarget, nextStep);
    assert.equal(outcome.parse(displaced).status, "ABORTED");
    assert.ok(replacement);
    const live = await replacement;
    assert.deepEqual(publishedImage(database, scope), beforeTakeover);
    const [sameStop, changedStop] = await Promise.all([
      play(blockedTarget, blockedStep, live),
      play(blockedTarget, nextStep, live),
    ]);
    assert.deepEqual(sameStop, blocked);
    assert.equal(z.object({ subtype: z.string() }).parse(changedStop).subtype, "IDEMPOTENCY_CONFLICT");
    assert.deepEqual(publishedImage(database, scope), beforeTakeover);

    const next = receipt.parse(await play(nextTarget, nextStep, live)).receipt;
    assert.equal(next.in_fiction_result, "success");
    assert.match(next.native_output.join("\n"), /\[LOC:chamber\]/u);
    assert.equal(next.revision, refused.revision + 1);
    assert.equal(next.time_cost, 1);
    assert.deepEqual(receipt.parse(await play(nextTarget, nextStep, live)).receipt, next);
    assert.equal(publishedImage(database, scope).checkpoint.revision, next.revision);
  } finally {
    try {
      await (await replacement)?.close();
    } finally {
      await fixture.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

void test("A38 exact transcript links remain bound to one same-owner adventure", async (t) => {
  const story = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "zirp-transcript-session-scope-"));
  const databasePath = join(directory, "fixture.sqlite");
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  t.after(async () => {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const request_id = "request:transcript-session-scope";
  const linkSchema = z.object({ transcript_url: z.url() });
  async function commitAndLink(text: string) {
    const { original } = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", story));
    const { head } = context.parse(await fixture.call("get_turn_context", { version, ...original })).context;
    const turn = receipt.parse(await fixture.call("play_adventure_turn", {
      version, target: { ...head, request_id }, action: { kind: "play", input: { kind: "line", text } },
    })).receipt;
    assert.equal(turn.status, "COMMITTED");
    const { transcript_url } = linkSchema.parse(await fixture.call("inspect_session", {
      version, ...original, query: { kind: "transcript", from_revision: turn.revision, limit: 1, include_opening: false },
    }));
    const link = new URL(transcript_url);
    link.searchParams.set("format", "json");
    return { original, turn, link };
  }

  const first = await commitAndLink("look");
  const second = await commitAndLink("north");
  assert.notEqual(first.original.session_id, second.original.session_id);
  assert.equal(first.original.branch_id, second.original.branch_id);
  assert.equal(first.turn.revision, second.turn.revision);
  assert.equal(first.turn.request_id, second.turn.request_id);
  assert.notEqual(first.turn.generation_id, second.turn.generation_id);
  assert.notDeepEqual(first.turn.native_output, second.turn.native_output);
  for (const { turn, link } of [first, second]) {
    assert.equal(link.searchParams.get("request_id"), turn.request_id);
    assert.equal(link.searchParams.get("generation_id"), turn.generation_id);
    const response = await fixture.get(link.pathname + link.search);
    assert.equal(response.status, 200);
    const transcript = NativeTranscript.parse(await response.json());
    assert.equal(transcript.entries.length, 1);
    assert.deepEqual(transcript.entries[0]?.native_output, turn.native_output);
  }

  const before = fixtureRows(databasePath);
  const wrongSession = new URL(first.link);
  wrongSession.searchParams.set("session_id", second.original.session_id);
  const response = await fixture.get(wrongSession.pathname + wrongSession.search);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "UNAVAILABLE" });
  assert.deepEqual(fixtureRows(databasePath), before);
});

void test("A38 approval for one same-owner draft cannot authorize a pending change in another", async (t) => {
  const story = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "zirp-approval-session-scope-"));
  const databasePath = join(directory, "fixture.sqlite");
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  t.after(async () => {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const read = async (ref: { session_id: string; branch_id: string }) =>
    context.parse(await fixture.call("get_turn_context", { version, ...ref })).context;
  const name = "Sunlit Courtyard";
  async function stageDraft() {
    const { modified } = take(await fixture.service.uploadBeta(owner, randomUUID(), "edit", story));
    const draft = await read(modified);
    assert.equal(draft.state, "draft");
    assert.equal(draft.mode, "EDITOR");
    const request = {
      version,
      target: { ...draft.head, request_id: "request:approval-session-scope" },
      action: { kind: "presentation.opening", name },
    };
    const candidate = prepared.parse(await fixture.call("prepare_turn", request));
    return { modified, draft, candidate, commit: { ...request, ...candidate } };
  }

  const first = await stageDraft();
  const second = await stageDraft();
  assert.notEqual(first.modified.session_id, second.modified.session_id);
  assert.notEqual(first.candidate.candidate_id, second.candidate.candidate_id);
  await fixture.approve(first.candidate);

  const before = fixtureRows(databasePath);
  const rebound = { ...second.commit, ...first.candidate };
  assert.equal(outcome.parse(await fixture.call("commit_turn", rebound)).status, "VALIDATION_FAILED");
  assert.equal(outcome.parse(await fixture.call("commit_turn", second.commit)).status, "NEEDS_APPROVAL");
  assert.deepEqual(fixtureRows(databasePath), before);

  const firstReceipt = receipt.parse(await fixture.call("commit_turn", first.commit)).receipt;
  assert.equal(firstReceipt.status, "COMMITTED");
  assert.equal(firstReceipt.opening_presentation?.name, name);
  const firstPublished = await read(first.modified);
  assert.equal(firstPublished.head.expected_revision, first.draft.head.expected_revision + 1);
  assert.deepEqual(await read(second.modified), second.draft);

  await fixture.approve(second.candidate);
  const secondReceipt = receipt.parse(await fixture.call("commit_turn", second.commit)).receipt;
  assert.equal(secondReceipt.status, "COMMITTED");
  assert.equal(secondReceipt.opening_presentation?.name, name);
  assert.equal((await read(second.modified)).head.expected_revision, second.draft.head.expected_revision + 1);
  assert.deepEqual(await read(first.modified), firstPublished);
});

void test("#120 preserves lineage-aware exact native transcript, authenticated browser view, and generic narration grounding", async () => {
  const story = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "zirp-issue-120-"));
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  const read = async (ref: { session_id: string; branch_id: string }) =>
    context.parse(await fixture.call("get_turn_context", { version, ...ref })).context;
  const transcriptResult = z.object({ transcript: NativeTranscript, transcript_url: z.url() });
  const narrationResult = z.object({ narration: NarrationCheck });
  try {
    const uploaded = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", story));
    const modified = uploaded.modified;
    assert.equal((await fixture.post("/beta-version", { ...uploaded.original, version: "edit" })).status, 303);
    // Presentation preference is branch-scoped, defaults off, and is owner controlled.
    assert.equal((await read(modified)).presentation?.show_original_alongside, false);
    assert.equal((await fixture.post("/presentation-preference", { ...modified, show_original_alongside: "yes" }, "other")).status, 404);
    assert.equal((await fixture.post("/presentation-preference", { ...modified, show_original_alongside: "yes", csrf: "bad" })).status, 403);
    assert.equal((await fixture.post("/presentation-preference", { ...modified, show_original_alongside: "yes" })).status, 303);
    assert.equal((await read(modified)).presentation?.show_original_alongside, true);
    assert.equal((await read(uploaded.original)).presentation?.show_original_alongside, false);
    assert.equal((await fixture.post("/presentation-preference", { ...modified })).status, 303);
    assert.equal((await read(modified)).presentation?.show_original_alongside, false);
    const addRoomReq = {
      version,
      target: { ...(await read(modified)).head, request_id: "request:add-annex" },
      action: { kind: "remix.entity", op: "add", entity_id: "remix:annex", entity_kind: "location", label: "Quiet Annex", description: "A stone alcove." },
    };
    const stage = prepared.parse(await fixture.call("prepare_turn", addRoomReq));
    assert.equal((await fixture.post("/approve", { candidate: stage.candidate_id, digest: stage.diff_digest })).status, 200);
    assert.equal(receipt.parse(await fixture.call("commit_turn", { ...addRoomReq, candidate_id: stage.candidate_id, diff_digest: stage.diff_digest })).receipt.status, "COMMITTED");
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);

    const playTurn = async (request_id: string, action: Record<string, unknown>) =>
      receipt.parse(await fixture.call("play_adventure_turn", { version, target: { ...(await read(modified)).head, request_id }, action })).receipt;

    const look1 = await playTurn("request:t1-look", { kind: "play", input: { kind: "line", text: "look" } });
    const enterAnnex = await playTurn("request:t2-enter", { kind: "remix.navigate", transition: "enter", target_id: "remix:annex" });
    const returnCourtyard = await playTurn("request:t3-return", { kind: "remix.navigate", transition: "return" });
    const northTurn = await playTurn("request:t4-north", { kind: "play", input: { kind: "line", text: "north" } });
    const savedAtStudy = z.object({ status: z.literal("SAVED"), save_id: z.string() }).parse(
      await fixture.call("save_session", { version, target: { ...(await read(modified)).head, request_id: "request:save-study-120" } }),
    ).save_id;
    const abandonedSouth = await playTurn("request:t5-south", { kind: "play", input: { kind: "line", text: "south" } });
    assert.ok(abandonedSouth.native_output.join("\n").includes("Stone Courtyard"));
    const exactTurn = (revision: number) => fixture.call("inspect_session", {
      version, ...modified, query: { kind: "transcript", from_revision: revision, limit: 1, include_opening: false },
    }).then((result) => transcriptResult.parse(result));
    const abandonedLink = new URL((await exactTurn(abandonedSouth.revision)).transcript_url);
    abandonedLink.searchParams.set("format", "json");
    const abandonedPath = abandonedLink.pathname + abandonedLink.search;
    const beforeRestore = await fixture.get(abandonedPath);
    assert.equal(beforeRestore.status, 200);
    assert.deepEqual(NativeTranscript.parse(await beforeRestore.json()).entries[0]?.native_output, abandonedSouth.native_output);
    const survivingLink = new URL((await exactTurn(northTurn.revision)).transcript_url);

    // 1. Ordered exact transcript separates opening, native turns, and overlay-only turns.
    const rawFull = await fixture.call("inspect_session", {
      version, ...modified, query: { kind: "transcript" },
    });
    const parsedFull = transcriptResult.safeParse(rawFull);
    assert.ok(parsedFull.success, JSON.stringify(rawFull));
    const full = parsedFull.data.transcript;
    assert.equal(full.entries[0]?.kind, "opening");
    assert.equal(full.entries[0]?.input, null);
    assert.ok(full.entries[0]?.native_output.join("\n").includes("Stone Courtyard"));
    const byReq = new Map<string | null, (typeof full.entries)[number]>(full.entries.map((entry) => [entry.request_id, entry]));
    assert.deepEqual(byReq.get("request:t1-look")?.native_output, look1.native_output);
    assert.equal(byReq.get("request:t1-look")?.input, "look");
    assert.equal(byReq.get("request:t1-look")?.kind, "native");
    assert.equal(byReq.get("request:t2-enter")?.kind, "remix_only");
    assert.deepEqual(byReq.get("request:t2-enter")?.native_output, []);
    assert.ok((byReq.get("request:t2-enter")?.remix_events.length ?? 0) > 0);
    assert.deepEqual(byReq.get("request:t4-north")?.native_output, northTurn.native_output);
    assert.equal(byReq.get("request:t5-south")?.input, "south");

    // 2. Bounded pagination via limit and from_revision.
    const page1 = transcriptResult.parse(await fixture.call("inspect_session", {
      version, ...modified, query: { kind: "transcript", limit: 2 },
    })).transcript;
    assert.equal(page1.entries.length, 2);
    assert.equal(page1.truncated, true);
    assert.ok(page1.next_from_revision !== null);
    const page2 = transcriptResult.parse(await fixture.call("inspect_session", {
      version, ...modified, query: { kind: "transcript", from_revision: page1.next_from_revision, include_opening: false, limit: 2 },
    })).transcript;
    assert.equal(page2.entries[0]?.revision, page1.next_from_revision);

    // 3. Save/restore excludes abandoned future turns from the active lineage transcript.
    assert.equal((await fixture.post("/presentation-preference", { ...modified, show_original_alongside: "yes" })).status, 303);
    assert.equal((await fixture.post("/beta-load", { ...(await read(modified)).head, save_id: savedAtStudy, request_id: "request:restore-120" })).status, 303);
    assert.equal((await read(modified)).presentation?.show_original_alongside, true);
    assert.equal((await fixture.post("/presentation-preference", { ...modified })).status, 303);
    const restoredTranscript = transcriptResult.parse(await fixture.call("inspect_session", {
      version, ...modified, query: { kind: "transcript" },
    })).transcript;
    assert.ok(restoredTranscript.entries.some((entry) => entry.request_id === "request:t4-north"));
    assert.ok(!restoredTranscript.entries.some((entry) => entry.request_id === "request:t5-south"));
    const afterRestore = await playTurn("request:t6-look", { kind: "play", input: { kind: "line", text: "look" } });
    assert.ok(afterRestore.revision > abandonedSouth.revision);
    assert.ok(afterRestore.native_output.join("\n").includes("Timber Study"));
    const abandonedRead = await fixture.get(abandonedPath);
    assert.equal(abandonedRead.status, 404, await abandonedRead.text());
    abandonedLink.searchParams.delete("format");
    assert.equal((await fixture.get(abandonedLink.pathname + abandonedLink.search)).status, 404);
    const oldRevision = await fixture.call("inspect_session", {
      version, ...modified, query: { kind: "transcript", from_revision: abandonedSouth.revision, limit: 1, include_opening: false },
    });
    assert.equal(z.object({ transcript_url: z.url().optional() }).parse(oldRevision).transcript_url, undefined);
    const survivedRestore = await fixture.get(survivingLink.pathname + survivingLink.search);
    assert.equal(survivedRestore.status, 200);
    const survivedHtml = await survivedRestore.text();
    assert.match(survivedHtml, /<code>north<\/code>/u);
    const nextHref = /href="([^"]+)">Next page<\/a>/u.exec(survivedHtml)?.[1];
    assert.ok(nextHref);
    const nextPage = new URL(nextHref.replaceAll("&amp;", "&"), survivingLink.origin);
    assert.equal(nextPage.searchParams.get("from_revision"), String(afterRestore.revision));
    assert.equal(nextPage.searchParams.has("generation_id"), false);
    const legacyPage = await fixture.get(nextPage.pathname + nextPage.search);
    assert.equal(legacyPage.status, 200);
    assert.match(await legacyPage.text(), /<code>look<\/code>/u);

    // 4. Authenticated /private-session/transcript renders verbatim native output for owner and denies other owners.
    const queryStr = "session_id=" + encodeURIComponent(modified.session_id) + "&branch_id=" + encodeURIComponent(modified.branch_id);
    const sessionPage = await (await fixture.get("/private-session?" + queryStr)).text();
    assert.ok(sessionPage.includes("/private-session/transcript?"));
    assert.match(sessionPage, /name="show_original_alongside" value="yes">/u);
    const transcriptRes = await fixture.get("/private-session/transcript?" + queryStr);
    assert.equal(transcriptRes.status, 200);
    const transcriptHtml = await transcriptRes.text();
    assert.ok(transcriptHtml.includes("Exact native transcript"));
    assert.ok(transcriptHtml.includes("Timber Study"));
    assert.ok(transcriptHtml.includes("<code>north</code>"));
    assert.ok(!transcriptHtml.includes("<code>south</code>"));
    assert.equal((await fixture.get("/private-session/transcript?" + queryStr, "other")).status, 404);
    const formatted = northTurn.native_output.join("\n");
    assert.match(formatted, /^\nTimber Study\n/u);
    assert.match(formatted, /\n {80}\n/u);
    assert.ok(transcriptHtml.includes(`<pre><samp>${formatted.replaceAll(">", "&gt;")}</samp></pre>`));

    const oneTurn = transcriptResult.parse(await fixture.call("inspect_session", {
      version, ...modified, query: { kind: "transcript", from_revision: northTurn.revision, limit: 1, include_opening: false },
    }));
    const transcriptLink = new URL(oneTurn.transcript_url);
    assert.equal(transcriptLink.pathname, "/private-session/transcript");
    assert.equal(transcriptLink.searchParams.get("limit"), "1");
    assert.equal(transcriptLink.searchParams.get("include_opening"), "false");
    assert.equal(transcriptLink.searchParams.get("from_revision"), String(northTurn.revision));
    assert.equal(transcriptLink.searchParams.get("generation_id"), northTurn.generation_id);
    assert.equal(transcriptLink.searchParams.get("request_id"), northTurn.request_id);
    const singleTurn = await fixture.get(transcriptLink.pathname + transcriptLink.search);
    assert.equal(singleTurn.status, 200);
    const singleHtml = await singleTurn.text();
    assert.ok(singleHtml.includes("<code>north</code>"));
    assert.ok(!singleHtml.includes("<h3>Opening</h3>"));
    assert.ok(!singleHtml.includes("<code>look</code>"));
    assert.ok(singleHtml.includes("View exact output chunks as JSON"));
    transcriptLink.searchParams.set("format", "json");
    const exactJson = await fixture.get(transcriptLink.pathname + transcriptLink.search);
    assert.equal(exactJson.status, 200);
    assert.deepEqual(NativeTranscript.parse(await exactJson.json()), oneTurn.transcript);
    assert.deepEqual(oneTurn.transcript.entries[0]?.native_output, northTurn.native_output);
    assert.equal((await fixture.get(transcriptLink.pathname + transcriptLink.search, "other")).status, 404);
    assert.equal((await fixture.get(transcriptLink.pathname + transcriptLink.search, "anonymous")).status, 401);
    const mismatchedLink = new URL(transcriptLink);
    mismatchedLink.searchParams.set("generation_id", afterRestore.generation_id);
    assert.equal((await fixture.get(mismatchedLink.pathname + mismatchedLink.search)).status, 404);
    mismatchedLink.searchParams.delete("generation_id");
    assert.equal((await fixture.get(mismatchedLink.pathname + mismatchedLink.search)).status, 400);

    const offsetTurn = transcriptResult.parse(await fixture.call("inspect_session", {
      version, ...modified, query: { kind: "transcript", from_revision: northTurn.revision, limit: 1,
        include_opening: false, input_offset: 1, output_offset: 1 },
    }));
    const offsetLink = new URL(offsetTurn.transcript_url);
    offsetLink.searchParams.set("format", "json");
    const offsetRead = await fixture.get(offsetLink.pathname + offsetLink.search);
    assert.equal(offsetRead.status, 200);
    const offsetPage = NativeTranscript.parse(await offsetRead.json());
    assert.deepEqual(offsetPage, offsetTurn.transcript);
    assert.equal(offsetPage.entries[0]?.input, "orth");
    assert.deepEqual(offsetPage.entries[0]?.native_output, northTurn.native_output.map((chunk, index) => index === 0 ? chunk.slice(1) : chunk));

    // 5. Generic narration grounding verifies native.output & remix.navigate claims, flags inventions, and resolves missing receipts.
    const nativeClaim = look1.grounded_claims?.find((item) => item.claim.kind === "native.output");
    assert.ok(nativeClaim);
    const groundedNative = narrationResult.parse(await fixture.call("inspect_session", {
      version, ...modified,
      query: { kind: "narration", generation_id: look1.generation_id, request_id: look1.request_id, claims: [nativeClaim] },
    })).narration;
    assert.equal(groundedNative.status, "GROUNDED");

    const navClaim = enterAnnex.grounded_claims?.find((item) => item.claim.kind === "remix.navigate");
    assert.ok(navClaim);
    const groundedNav = narrationResult.parse(await fixture.call("inspect_session", {
      version, ...modified,
      query: { kind: "narration", generation_id: enterAnnex.generation_id, request_id: enterAnnex.request_id, claims: [navClaim] },
    })).narration;
    assert.equal(groundedNav.status, "GROUNDED");

    const invented = narrationResult.parse(await fixture.call("inspect_session", {
      version, ...modified,
      query: {
        kind: "narration",
        generation_id: returnCourtyard.generation_id,
        request_id: returnCourtyard.request_id,
        claims: [{ evidence_id: navClaim.evidence_id, claim: { kind: "native.output", text: "A secret golden vault opens before you." } }],
      },
    })).narration;
    assert.equal(invented.status, "FALLBACK");
    assert.equal(invented.defects[0]?.code, "UNSUPPORTED_CLAIM");

    const missing = narrationResult.parse(await fixture.call("inspect_session", {
      version, ...modified,
      query: {
        kind: "narration",
        generation_id: look1.generation_id,
        request_id: "request:does-not-exist",
        claims: [nativeClaim],
      },
    })).narration;
    assert.equal(missing.status, "UNRESOLVED");
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("#120 review regressions: transcript byte pagination, surrogate chunking, warnings redaction, and unresolved fallback", () => {
  // 1. Oversized opening (> 32 KiB) and oversized committed turn with surrogate pairs paginate verbatim within 32 KiB.
  const hugeOpening = "A".repeat(35_000) + "\uD83D\uDE00" + "B".repeat(5_000);
  const hugeTurn = "X".repeat(34_000) + "\uD83D\uDE00" + "Y".repeat(6_000);
  const genId = RequestIdentity.shape.generation_id.parse("generation:1");
  const reqId = RequestIdentity.shape.request_id.parse("request:big-1");
  const candidates = [
    {
      revision: 0, generation_id: genId, request_id: null, kind: "opening" as const,
      input: null, native_output: [hugeOpening], remix_events: [], warnings: [],
    },
    {
      revision: 1, generation_id: genId, request_id: reqId, kind: "native" as const,
      input: "look", native_output: [hugeTurn], remix_events: [], in_fiction_result: "success" as const, warnings: [],
    },
  ];
  const collect = (rev: number) => {
    let inOffset: number | undefined = 0;
    let offset: number | undefined = 0;
    const parts: string[] = [];
    let pages = 0;
    while (pages < 10) {
      pages += 1;
      const slice = candidates.filter((entry) => entry.revision >= rev);
      const page = buildTranscriptPage(slice, { limit: 32, inputOffset: inOffset, outputOffset: offset, totalEntries: candidates.length });
      assert.ok(Buffer.byteLength(canonicalJson(page), "utf8") <= maxTranscriptBytes);
      const current = page.entries.find((entry) => entry.revision === rev);
      assert.ok(current);
      if (offset && offset > 0) assert.equal(current.input, null);
      for (const seg of current.native_output) {
        assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(seg));
        parts.push(seg);
      }
      if (page.next_from_revision === rev && page.next_output_offset !== null && page.next_output_offset !== undefined) {
        assert.equal(current.partial, true);
        inOffset = page.next_input_offset ?? inOffset;
        offset = page.next_output_offset;
        continue;
      }
      break;
    }
    assert.ok(pages >= 2);
    return parts.join("");
  };
  assert.equal(collect(0), hugeOpening);
  assert.equal(collect(1), hugeTurn);

  // 2. Long native.output (> 4096 chars with surrogate pair at boundary 4095) chunks cleanly and grounds tail.
  const longNative = "L".repeat(4095) + "\uD83D\uDE00" + "TAIL_MARKER";
  const dummyRec = DurableReceipt.parse({
    version: "1.0.0", rule_ids: [], capability_ids: ["native.play"],
    input: "look " + "z".repeat(5000),
    generic_remix: {
      anchor: { location_scope: "checkpoint", anchor_id: "checkpoint", persists_on_revisit: false },
      semantics: "archive-v2",
      proposal: {
        version: "1.0.0", owner_id: owner, session_id: "session:1", branch_id: "branch:1", generation_id: "generation:1",
        request_id: "request:nav-tail", expected_revision: 0, expected_policy_revision: 0, mode: "PLAY",
        operations: [
          { kind: "native.line", text: "look" },
          { kind: "remix.navigate", transition: "enter", target_id: "remix:alcove" },
        ],
        declared_effects: [], amendment: null,
      },
    },
    recovery: { retry: "same_request", checkpoint: "checkpoint:1" },
    receipt: {
      version: "1.0.0", owner_id: owner, session_id: "session:1", branch_id: "branch:1", generation_id: "generation:1",
      request_id: "request:nav-tail", status: "COMMITTED", revision: 1, policy_revision: 0,
      pre_checkpoint: "checkpoint:0", post_checkpoint: "checkpoint:1",
      native_output: [longNative], event_ids: [], narration_facts: [], time_cost: 1,
      in_fiction_result: "success", visibility: "player", warnings: [],
    },
  });
  assert.equal(dummyRec.input?.length, 5005);
  const dummyImage = fixtureImage(owner);
  const grounded = groundedReceipt(dummyRec, { image: dummyImage, worldChanged: false });
  const nativeChunks = grounded.claims.filter((c) => c.claim.kind === "native.output");
  assert.ok(nativeChunks.length >= 2);
  assert.equal(nativeChunks.map((c) => c.claim.kind === "native.output" ? c.claim.text : "").join(""), longNative);
  for (const chunk of nativeChunks) {
    if (chunk.claim.kind === "native.output") {
      assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(chunk.claim.text));
    }
  }
  assert.ok(grounded.claims.some((c) => c.claim.kind === "remix.navigate" && c.claim.transition === "enter" && c.claim.target_id === "remix:alcove"));

  // 3. UNRESOLVED narration preserves receipt.native_output and softens empty-output summary.
  const unresolvedWithOutput = checkNarration(receiptView.parse({
    version: "1.0.0", session_id: "session:1", branch_id: "branch:1", generation_id: "generation:1", request_id: "request:unres",
    status: "COMMITTED", revision: 1, policy_revision: 0, native_output: ["Exact native output."], event_ids: [],
    narration_facts: [], time_cost: 1, in_fiction_result: "unresolved", warnings: [], rule_ids: [], capability_ids: [],
  }), []);
  assert.equal(unresolvedWithOutput.status, "UNRESOLVED");
  assert.deepEqual(unresolvedWithOutput.fallback.native_output, ["Exact native output."]);
  const unresolvedEmpty = checkNarration(undefined, []);
  assert.equal(unresolvedEmpty.status, "UNRESOLVED");
  assert.ok(!unresolvedEmpty.fallback.summary.includes("exact native output"));

  // 4. Player warnings redact internal rule IDs.
  const redacted = redactPlayerWarnings(["Best-effort judgment: rule:secret-1", "Plain warning"]);
  assert.equal(redacted[0], "Best-effort judgment: " + publicReference("rule", "rule:secret-1"));
  assert.equal(redacted[1], "Plain warning");
});

void test("#120 review regressions: presentation gate, legacy receipts, malformed degradation, and AC2 coverage", async () => {
  const story = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "zirp-issue-120-reg-"));
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  const read = async (ref: { session_id: string; branch_id: string }) =>
    context.parse(await fixture.call("get_turn_context", { version, ...ref })).context;
  const transcriptResult = z.object({ transcript: NativeTranscript });
  const narrationResult = z.object({ narration: NarrationCheck });
  try {
    const uploaded = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", story));
    const modified = uploaded.modified;
    assert.equal((await fixture.post("/beta-version", { ...uploaded.original, version: "edit" })).status, 303);

    // 1. /presentation-preference rejects unknown fields (400) and rejects Original branch (404).
    assert.equal((await fixture.post("/presentation-preference", { ...modified, show_original_alongside: "yes", extra: "nope" })).status, 400);
    assert.equal((await fixture.post("/presentation-preference", { ...uploaded.original, show_original_alongside: "yes" })).status, 404);

    // 2. Owner-only edit receipt is excluded from player transcript.
    const addItemReq = {
      version,
      target: { ...(await read(modified)).head, request_id: "request:owner-only-edit" },
      action: { kind: "remix.entity", op: "add", entity_id: "remix:lantern", entity_kind: "item", label: "Brass Lantern", description: "A warm lantern." },
    };
    const stage = prepared.parse(await fixture.call("prepare_turn", addItemReq));
    assert.equal((await fixture.post("/approve", { candidate: stage.candidate_id, digest: stage.diff_digest })).status, 200);
    assert.equal(receipt.parse(await fixture.call("commit_turn", { ...addItemReq, candidate_id: stage.candidate_id, diff_digest: stage.diff_digest })).receipt.status, "COMMITTED");
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);

    const playTurn = async (request_id: string, action: Record<string, unknown>) =>
      receipt.parse(await fixture.call("play_adventure_turn", { version, target: { ...(await read(modified)).head, request_id }, action })).receipt;

    // 3. AC2: failed/unsupported generic native command records exact native refusal.
    const refused = await playTurn("request:xyzzy-refusal", { kind: "play", input: { kind: "line", text: "xyzzy" } });
    // 4. Interact turn + legacy interact=success normalization check.
    const interactTurn = await playTurn("request:interact-lantern", { kind: "remix.navigate", transition: "interact", target_id: "remix:lantern", text: "polish lantern" });
    assert.equal(interactTurn.in_fiction_result, "unresolved");
    // 5. Additional committed native turn to verify malformed-receipt degradation.
    const lookTurn = await playTurn("request:long-input", { kind: "play", input: { kind: "line", text: "look" } });
    assert.equal(lookTurn.status, "COMMITTED");

    // Refusal-path narration grounding: submit xyzzy refusal's native.output claim and verify exact refusal text.
    const refusalClaim = refused.grounded_claims?.find((item) => item.claim.kind === "native.output");
    assert.ok(refusalClaim);
    assert.ok(refused.native_output.join("\n").length > 0);
    const refusalNarration = narrationResult.parse(await fixture.call("inspect_session", {
      version, ...modified,
      query: { kind: "narration", generation_id: refused.generation_id, request_id: refused.request_id, claims: [refusalClaim] },
    })).narration;
    assert.equal(refusalNarration.status, "GROUNDED");
    assert.deepEqual(refusalNarration.fallback.native_output, refused.native_output);

    // Mutate stored receipts directly in SQLite to simulate: (a) legacy interact=success, (b) legacy empty-output native receipt without input, (c) malformed receipt.
    const db = new DatabaseSync(join(directory, "fixture.sqlite"));
    try {
      const interactRow = db.prepare("SELECT id, receipt FROM requests WHERE json_extract(receipt, '$.receipt.request_id')=?").get("request:interact-lantern");
      assert.ok(typeof interactRow?.id === "string" && typeof interactRow.receipt === "string");
      const rawInteract = JSON.parse(interactRow.receipt) as Record<string, unknown> & { receipt: Record<string, unknown> };
      rawInteract.receipt.in_fiction_result = "success";
      db.prepare("UPDATE requests SET receipt=? WHERE id=?").run(JSON.stringify(rawInteract), interactRow.id);

      const legacyRow = db.prepare("SELECT id, receipt FROM requests WHERE json_extract(receipt, '$.receipt.request_id')=?").get("request:xyzzy-refusal");
      assert.ok(typeof legacyRow?.id === "string" && typeof legacyRow.receipt === "string");
      const rawLegacy = JSON.parse(legacyRow.receipt) as Record<string, unknown> & { receipt: Record<string, unknown> };
      delete rawLegacy.input;
      rawLegacy.receipt.native_output = [];
      db.prepare("UPDATE requests SET receipt=? WHERE id=?").run(JSON.stringify(rawLegacy), legacyRow.id);
    } finally {
      db.close();
    }

    // Legacy interact=success is normalized to unresolved and does not ground an outcome:success claim.
    const interactEvidence = interactTurn.grounded_claims?.[0]?.evidence_id ?? "receipt:0";
    const interactCheck = narrationResult.parse(await fixture.call("inspect_session", {
      version, ...modified,
      query: {
        kind: "narration", generation_id: interactTurn.generation_id, request_id: interactTurn.request_id,
        claims: [{ evidence_id: interactEvidence, claim: { kind: "outcome", result: "success" } }],
      },
    })).narration;
    assert.equal(interactCheck.status, "FALLBACK");
    assert.equal(interactCheck.defects[0]?.code, "UNSUPPORTED_CLAIM");
    assert.ok(!interactCheck.fallback.claims.some((c) => c.claim.kind === "outcome"));

    // Transcript excludes owner-only edit, classifies legacy empty-output native receipt as kind:"native", and renders kind-aware HTML.
    const tr = transcriptResult.parse(await fixture.call("inspect_session", {
      version, ...modified, query: { kind: "transcript" },
    })).transcript;
    assert.ok(!tr.entries.some((entry) => entry.request_id === "request:owner-only-edit"));
    const legacyEntry = tr.entries.find((entry) => entry.request_id === "request:xyzzy-refusal");
    assert.equal(legacyEntry?.kind, "native");
    assert.equal(legacyEntry?.input, null);
    assert.ok(refused.native_output.length > 0);
    const queryStr = "session_id=" + encodeURIComponent(modified.session_id) + "&branch_id=" + encodeURIComponent(modified.branch_id);
    const html = await (await fixture.get("/private-session/transcript?" + queryStr)).text();
    assert.ok(html.includes("No native output produced on this turn."));

    // Corrupt one receipt row to verify graceful degradation (skipped_malformed) without failing the whole transcript.
    const db2 = new DatabaseSync(join(directory, "fixture.sqlite"));
    try {
      const badRow = db2.prepare("SELECT id FROM requests WHERE json_extract(receipt, '$.receipt.request_id')=?").get("request:long-input");
      assert.ok(typeof badRow?.id === "string");
      db2.prepare("UPDATE requests SET receipt=? WHERE id=?").run("{\"receipt\":{\"visibility\":\"player\"}}", badRow.id);
    } finally {
      db2.close();
    }
    const degraded = transcriptResult.parse(await fixture.call("inspect_session", {
      version, ...modified, query: { kind: "transcript" },
    })).transcript;
    assert.equal(degraded.skipped_malformed, 1);
    assert.ok(!degraded.entries.some((entry) => entry.request_id === "request:long-input"));

    // Multi-batch unindexed backfill over BOTH browser (/private-session/transcript) and MCP (inspect_session transcript).
    const db3 = new DatabaseSync(join(directory, "fixture.sqlite"));
    try {
      const branch = branchKey({ owner_id: owner, ...modified });
      const headRow = db3.prepare("SELECT checkpoint FROM heads WHERE branch=?").get(branch) as { checkpoint: string };
      const headCkptRow = db3.prepare("SELECT body FROM checkpoints WHERE id=?").get(headRow.checkpoint) as { body: string };
      const baseHeadImg = TurnImage.parse(JSON.parse(headCkptRow.body));
      const headLink = db3.prepare("SELECT revision, generation FROM checkpoint_links WHERE id=?").get(headRow.checkpoint) as { revision: number; generation: string };
      let prev = headRow.checkpoint;
      const insertCkpt = db3.prepare("INSERT INTO checkpoints(id,digest,body,published,claim) VALUES(?,?,?,1,NULL)");
      const insertLink = db3.prepare("INSERT INTO checkpoint_links(id,parent,generation,branch,revision,origin) VALUES(?,?,?,?,?,NULL)");
      const insertReq = db3.prepare("INSERT INTO requests(id,envelope,receipt,checkpoint) VALUES(?,?,?,?)");
      db3.exec("BEGIN");
      for (let i = 1; i <= 150; i++) {
        const rev = headLink.revision + i;
        const ckptId = `checkpoint:backfill-ui-${rev}`;
        const reqKey = `request:backfill-ui-${rev}`;
        const rec = DurableReceipt.parse({
          version: "1.0.0", rule_ids: [], capability_ids: ["capability:z5-line"], input: `step ${i}`,
          recovery: { retry: "same_request", checkpoint: ckptId },
          receipt: {
            version: "1.0.0", owner_id: owner, session_id: modified.session_id, branch_id: modified.branch_id,
            generation_id: headLink.generation, request_id: reqKey, status: "COMMITTED", revision: rev, policy_revision: 0,
            pre_checkpoint: prev, post_checkpoint: ckptId, native_output: [`Backfill turn ${i}`],
            event_ids: [], narration_facts: [], time_cost: 1, in_fiction_result: "unresolved", visibility: "player", warnings: [],
          },
        });
        const stepImg = TurnImage.parse({
          ...baseHeadImg,
          checkpoint: { ...baseHeadImg.checkpoint, checkpoint_id: ckptId, revision: rev },
          snapshot: { ...baseHeadImg.snapshot, head: { ...baseHeadImg.snapshot.head, expected_revision: rev } },
        });
        insertCkpt.run(ckptId, canonicalDigest(stepImg), canonicalJson(stepImg));
        insertLink.run(ckptId, prev, headLink.generation, branch, rev);
        insertReq.run(reqKey, "", canonicalJson(rec), ckptId);
        prev = ckptId;
      }
      db3.prepare("UPDATE heads SET checkpoint=? WHERE branch=?").run(prev, branch);
      db3.prepare("UPDATE authority SET value=json_set(value,'$.head.expected_revision',?) WHERE area='states' AND key=?")
        .run(headLink.revision + 150, branch);
      db3.prepare("DELETE FROM active_lineage WHERE branch=?").run(branch);
      db3.prepare("DELETE FROM active_lineage_meta WHERE branch=?").run(branch);
      db3.exec("COMMIT");
    } finally {
      db3.close();
    }
    // Batch 1 via browser: must show backfill progress copy, NOT "No committed native output recorded yet."
    const backfillHtml = await (await fixture.get("/private-session/transcript?" + queryStr)).text();
    assert.ok(backfillHtml.includes("Indexing transcript history"), backfillHtml);
    assert.ok(backfillHtml.includes("Continue indexing transcript"), backfillHtml);
    assert.ok(!backfillHtml.includes("No committed native output recorded yet."), backfillHtml);
    // Batch 2 via MCP: completes backfill and returns actual entries.
    const mcpAfterBackfill = transcriptResult.parse(await fixture.call("inspect_session", {
      version, ...modified, query: { kind: "transcript", from_revision: 0, limit: 8 },
    })).transcript;
    assert.equal(mcpAfterBackfill.backfill_in_progress, undefined);
    assert.ok(mcpAfterBackfill.entries.length > 0);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("#120 re-review regressions: lossless multibyte input pagination, bounded long-lineage DB work, and malformed-row continuation", () => {
  // 1. Lossless round-trip of long multibyte input (within 32,000-char limit, > 32 KiB UTF-8) + large native output.
  const longMultiByteInput = "\uD83D\uDE00".repeat(12_000) + "END_INPUT"; // 24,009 UTF-16 units, 48,009 UTF-8 bytes
  const hugeOutput = "Z".repeat(35_000) + "\uD83D\uDE00" + "END_OUTPUT";
  const genId = RequestIdentity.shape.generation_id.parse("generation:1");
  const reqId = RequestIdentity.shape.request_id.parse("request:multi-1");
  const entry = {
    revision: 1, generation_id: genId, request_id: reqId, kind: "native" as const,
    input: longMultiByteInput, native_output: [hugeOutput], remix_events: [], in_fiction_result: "success" as const, warnings: [],
  };
  let inOff = 0;
  let outOff = 0;
  const inParts: string[] = [];
  const outParts: string[] = [];
  let pages = 0;
  while (pages < 20) {
    pages += 1;
    const page = buildTranscriptPage([entry], { limit: 32, inputOffset: inOff, outputOffset: outOff, totalEntries: 1 });
    assert.ok(Buffer.byteLength(canonicalJson(page), "utf8") <= maxTranscriptBytes);
    const cur = page.entries[0];
    assert.ok(cur);
    if (cur.input !== null) {
      assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(cur.input));
      inParts.push(cur.input);
    }
    for (const seg of cur.native_output) {
      assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(seg));
      outParts.push(seg);
    }
    if (!page.truncated) break;
    const nextIn = page.next_input_offset ?? inOff;
    const nextOut = page.next_output_offset ?? outOff;
    assert.ok(nextIn > inOff || nextOut > outOff, "pagination cursor must strictly advance");
    inOff = nextIn;
    outOff = nextOut;
  }
  assert.ok(pages >= 3);
  assert.equal(inParts.join(""), longMultiByteInput);
  assert.equal(outParts.join(""), hugeOutput);

  // 2. Bounded incremental backfill for an existing unindexed 300-turn lineage + schema-invalid & invalid JSON rebuild + publishRestore.
  const directory = mkdtempSync(join(tmpdir(), "zirp-issue-120-long-"));
  const dbPath = join(directory, "turns.sqlite");
  const store = new SQLiteTurns(dbPath);
  try {
    const baseImg = fixtureImage(owner);
    const branch = branchKey(baseImg.snapshot.head);
    store.initialize(baseImg);
    const db = new DatabaseSync(dbPath);
    try {
      // Populate 300 revisions in checkpoints, checkpoint_links, requests ONLY (simulate an existing unindexed DB).
      const totalTurns = 300;
      let prevCkpt: string = baseImg.checkpoint.checkpoint_id;
      const insertCkpt = db.prepare("INSERT INTO checkpoints(id,digest,body,published,claim) VALUES(?,?,?,1,NULL)");
      const insertLink = db.prepare("INSERT INTO checkpoint_links(id,parent,generation,branch,revision,origin) VALUES(?,?,?,?,?,NULL)");
      const insertReq = db.prepare("INSERT INTO requests(id,envelope,receipt,checkpoint) VALUES(?,?,?,?)");
      db.exec("BEGIN");
      for (let rev = 1; rev <= totalTurns; rev++) {
        const ckptId = `checkpoint:long-${rev}`;
        const reqKey = `request:long-${rev}`;
        const rec = DurableReceipt.parse({
          version: "1.0.0", rule_ids: [], capability_ids: ["native.play"], input: `cmd ${rev}`,
          recovery: { retry: "same_request", checkpoint: ckptId },
          receipt: {
            version: "1.0.0", owner_id: owner, session_id: baseImg.snapshot.head.session_id,
            branch_id: baseImg.snapshot.head.branch_id, generation_id: baseImg.snapshot.head.generation_id,
            request_id: reqKey, status: "COMMITTED", revision: rev, policy_revision: 0,
            pre_checkpoint: prevCkpt, post_checkpoint: ckptId,
            native_output: [`Output ${rev}`], event_ids: [], narration_facts: [], time_cost: 1,
            in_fiction_result: "success", visibility: "player", warnings: [],
          },
        });
        insertCkpt.run(ckptId, "0".repeat(64), "{}");
        insertLink.run(ckptId, prevCkpt, baseImg.snapshot.head.generation_id, branch, rev);
        insertReq.run(reqKey, "", canonicalJson(rec), ckptId);
        prevCkpt = ckptId;
      }
      db.prepare("UPDATE heads SET checkpoint=? WHERE branch=?").run(prevCkpt, branch);
      // Clear active_lineage & active_lineage_meta so production ensureActiveLineage() must backfill from scratch.
      db.prepare("DELETE FROM active_lineage WHERE branch=?").run(branch);
      db.prepare("DELETE FROM active_lineage_meta WHERE branch=?").run(branch);
      // Corrupt rev 151 (syntactically invalid JSON), rev 152 (schema-invalid JSON without visibility),
      // and rev 153 (schema-invalid JSON with visibility) between valid turns 150 and 154.
      db.prepare("UPDATE requests SET receipt=? WHERE checkpoint=?").run("{not valid json", "checkpoint:long-151");
      db.prepare("UPDATE requests SET receipt=? WHERE checkpoint=?").run("{\"broken\":true}", "checkpoint:long-152");
      db.prepare("UPDATE requests SET receipt=? WHERE checkpoint=?").run("{\"receipt\":{\"visibility\":\"player\"}}", "checkpoint:long-153");
      // Put an oversized 32,000-char warning on schema-valid rev 155 to verify warning projection bounding (<= 32 KiB).
      const rev155Row = db.prepare("SELECT receipt FROM requests WHERE checkpoint=?").get("checkpoint:long-155") as { receipt: string };
      const rev155Rec = JSON.parse(rev155Row.receipt) as { receipt: { warnings: string[] } };
      rev155Rec.receipt.warnings = ["W".repeat(32_000)];
      db.prepare("UPDATE requests SET receipt=? WHERE checkpoint=?").run(JSON.stringify(rev155Rec), "checkpoint:long-155");
      db.exec("COMMIT");

      const activeGen = () => (db.prepare("SELECT index_gen FROM active_lineage_meta WHERE branch=?").get(branch) as { index_gen: number } | undefined)?.index_gen ?? 0;
      const indexedCount = () => Number((db.prepare("SELECT COUNT(*) AS n FROM active_lineage WHERE branch=? AND index_gen=?").get(branch, activeGen()) as { n: number }).n);
      const staleCount = () => Number((db.prepare("SELECT COUNT(*) AS n FROM active_lineage WHERE branch=? AND index_gen<>?").get(branch, activeGen()) as { n: number }).n);
      const backfillCkpt = () => (db.prepare("SELECT backfill_checkpoint FROM active_lineage_meta WHERE branch=?").get(branch) as { backfill_checkpoint: string | null } | undefined)?.backfill_checkpoint ?? null;

      // First read on unindexed 300-turn lineage must perform bounded work (<= activeLineageBackfillBatch rows) and expose explicit backfill progress.
      const firstPage = store.lineageTranscript(prevCkpt, { fromRevision: 150, limit: 1, includeOpening: false, playerOnly: true });
      assert.ok(indexedCount() <= activeLineageBackfillBatch, `expected bounded first step <= ${activeLineageBackfillBatch}, got ${indexedCount()}`);
      assert.notEqual(backfillCkpt(), null, "backfill should still be in progress after first bounded step");
      assert.deepEqual(firstPage.entries, []);
      assert.equal(firstPage.truncated, true);
      assert.equal(firstPage.next_from_revision, 150);
      assert.equal(firstPage.backfill_in_progress, true);
      assert.equal(firstPage.backfill_indexed_entries, activeLineageBackfillBatch);
      assert.equal(firstPage.backfill_min_revision, totalTurns - activeLineageBackfillBatch + 1);

      // Follow continuation through bounded backfill and across all 3 malformed rows (invalid + schema-invalid JSON) + oversized warning at rev 155.
      const seenRevs: number[] = [];
      let totalSkipped = firstPage.skipped_malformed ?? 0;
      let fromRev = firstPage.next_from_revision;
      for (let step = 0; step < 12 && seenRevs.length < 4; step++) {
        const p = store.lineageTranscript(prevCkpt, { fromRevision: fromRev, limit: 1, includeOpening: false, playerOnly: true });
        for (const e of p.entries) {
          seenRevs.push(e.revision);
          if (e.revision === 155) assert.ok((e.warnings[0]?.length ?? 0) <= 256);
        }
        totalSkipped += p.skipped_malformed ?? 0;
        assert.equal(p.truncated, true);
        assert.ok(p.next_from_revision !== null);
        fromRev = p.next_from_revision;
      }
      assert.deepEqual(seenRevs, [150, 154, 155, 156]);
      assert.ok(totalSkipped >= 3, `expected >= 3 skipped malformed rows across rebuild, got ${totalSkipped}`);
      assert.equal(backfillCkpt(), null, "backfill should complete after bounded steps");
      assert.equal(indexedCount(), totalTurns + 1);

      // Verify total_entries slice semantics agree between indexed and fallback paths (fromRevision > 0 excludes earlier turns & opening).
      const indexedSlice = store.lineageTranscript(prevCkpt, { fromRevision: 150, limit: 1, includeOpening: true, playerOnly: true });
      const indexedFull = store.lineageTranscript(prevCkpt, { fromRevision: 0, limit: 1, includeOpening: true, playerOnly: true });
      const fallbackSlice = store.lineageTranscript("checkpoint:long-299", { fromRevision: 150, limit: 1, includeOpening: true, playerOnly: true });
      assert.equal(indexedSlice.total_entries, 148); // revs 150..300 (151 rows) minus 3 malformed (151,152,153) = 148
      assert.equal(fallbackSlice.total_entries, 147); // revs 150..299 (150 rows) minus 3 malformed = 147
      assert.ok(indexedFull.total_entries > indexedSlice.total_entries);

      // Verify fixtureReceipts handles syntactically invalid and schema-invalid JSON gracefully without throwing.
      const recent = store.fixtureReceipts("checkpoint:long-155", 10, true);
      assert.ok(recent.records.some((r) => r.receipt.revision === 155));
      assert.ok(recent.records.some((r) => r.receipt.revision === 150));

      // Verify EXPLAIN QUERY PLAN uses indexed seeks for page fetch, 1-row ordinal slice count, restore lookup, stale prune, and collect().
      const plan = db.prepare(`
        EXPLAIN QUERY PLAN
        SELECT al.checkpoint AS id, al.revision, r.receipt
        FROM active_lineage al JOIN requests r ON r.checkpoint=al.checkpoint
        WHERE al.branch=? AND al.index_gen=? AND al.revision>=? AND al.is_player=1 AND r.receipt IS NOT NULL
        ORDER BY al.revision ASC LIMIT ?
      `).all(branch, activeGen(), 150, 8).map((row) => String(row.detail)).join(" | ");
      assert.ok(plan.includes("active_lineage_player"), plan);
      assert.ok(!plan.includes("SCAN active_lineage"), plan);
      const sliceOrdPlan = db.prepare(`
        EXPLAIN QUERY PLAN
        SELECT ord_all, ord_player, is_valid, is_valid_player
        FROM active_lineage WHERE branch=? AND index_gen=? AND revision>=? ORDER BY revision ASC LIMIT 1
      `).all(branch, activeGen(), 150).map((row) => String(row.detail)).join(" | ");
      assert.ok(sliceOrdPlan.includes("SEARCH active_lineage"), sliceOrdPlan);
      assert.ok(!sliceOrdPlan.includes("SCAN active_lineage"), sliceOrdPlan);
      const restorePlan = db.prepare(`
        EXPLAIN QUERY PLAN
        SELECT revision FROM active_lineage WHERE branch=? AND index_gen=? AND checkpoint=?
      `).all(branch, activeGen(), "checkpoint:long-290").map((row) => String(row.detail)).join(" | ");
      assert.ok(restorePlan.includes("active_lineage_checkpoint"), restorePlan);
      const stalePrunePlan = db.prepare(`
        EXPLAIN QUERY PLAN
        SELECT rowid FROM active_lineage WHERE branch=? AND index_gen<? ORDER BY index_gen ASC, revision ASC LIMIT ?
      `).all(branch, activeGen(), activeLineageBackfillBatch).map((row) => String(row.detail)).join(" | ");
      assert.ok(stalePrunePlan.includes("SEARCH active_lineage"), stalePrunePlan);
      assert.ok(!stalePrunePlan.includes("TEMP B-TREE"), stalePrunePlan);
      const collectStalePlan = db.prepare(`
        EXPLAIN QUERY PLAN
        SELECT branch, index_gen FROM active_lineage_meta WHERE has_stale=1 LIMIT 16
      `).all().map((row) => String(row.detail)).join(" | ");
      assert.ok(collectStalePlan.includes("active_lineage_meta_stale"), collectStalePlan);

      // 3. Exercise actual publishRestore() production path: fast-path restore (<= 128 abandoned) and bounded generational long-jump restore (> 128 abandoned).
      const runRestore = (recId: string, baseCkpt: string, baseRev: number, saveCkpt: string, saveRev: number, newRev: number) => {
        const claim = `claim:${recId}`;
        const newGen = `generation:restore-${newRev}`;
        const saveIdVal = `save:${randomUUID()}`;
        const restoreIdVal = `restore:${randomUUID()}`;
        const restoredImg = TurnImage.parse({
          ...baseImg,
          checkpoint: {
            ...baseImg.checkpoint, generation_id: newGen, revision: newRev,
            checkpoint_id: `checkpoint:restore-${newRev}`, history_ref: `history:restore-${newRev}`,
          },
          snapshot: {
            ...baseImg.snapshot, mode: "PLAY",
            head: { ...baseImg.snapshot.head, generation_id: newGen, expected_revision: newRev },
          },
        });
        const intent = restoreIntent.parse({
          id: restoreIdVal,
          target: {
            session_id: baseImg.snapshot.head.session_id, branch_id: baseImg.snapshot.head.branch_id,
            generation_id: baseImg.snapshot.head.generation_id, expected_revision: baseRev,
            expected_policy_revision: 0, request_id: `request:${recId}`,
          },
          base: baseCkpt,
          base_digest: "0".repeat(64),
          save: {
            version: "1.0.0", save_id: saveIdVal, checkpoint: saveCkpt, digest: "0".repeat(64),
            head: {
              owner_id: owner, session_id: baseImg.snapshot.head.session_id, branch_id: baseImg.snapshot.head.branch_id,
              generation_id: baseImg.snapshot.head.generation_id, expected_revision: saveRev, expected_policy_revision: 0,
            },
          },
          epoch: 1,
          expires: Date.now() + 60_000,
        });
        const result = restoreResult.parse({
          status: "RESTORED", save_id: saveIdVal, request_id: intent.target.request_id,
          head: { session_id: restoredImg.snapshot.head.session_id, branch_id: restoredImg.snapshot.head.branch_id, generation_id: newGen, expected_revision: newRev, expected_policy_revision: 0 },
          restored_from: { session_id: baseImg.snapshot.head.session_id, branch_id: baseImg.snapshot.head.branch_id, generation_id: baseImg.snapshot.head.generation_id, expected_revision: saveRev, expected_policy_revision: 0 },
          previous_head: { session_id: baseImg.snapshot.head.session_id, branch_id: baseImg.snapshot.head.branch_id, generation_id: baseImg.snapshot.head.generation_id, expected_revision: baseRev, expected_policy_revision: 0 },
        });
        db.prepare("INSERT INTO recovery_requests(id,digest,approval_id,intent,approved,claim,result) VALUES(?,?,?,?,1,?,NULL)")
          .run(recId, "0".repeat(64), `approval:${recId}`, canonicalJson(intent), claim);
        store.insertCheckpoint(restoredImg, claim);
        store.publishRestore(recId, claim, intent, restoredImg, result);
        return restoredImg.checkpoint.checkpoint_id;
      };

      // 3a. Fast-path restore: rewind 10 turns (rev 300 -> rev 290) without walking full ancestry.
      const fastRestoredHead = runRestore("rec-fast", prevCkpt, 300, "checkpoint:long-290", 290, 301);
      assert.equal(backfillCkpt(), null, "fast-path restore should preserve complete index");
      const fastPage = store.lineageTranscript(fastRestoredHead, { fromRevision: 289, limit: 10, includeOpening: false, playerOnly: true });
      assert.deepEqual(fastPage.entries.map((e) => e.revision), [289, 290]);
      assert.equal(fastPage.total_entries, 2);
      assert.equal(fastPage.truncated, false);
      const fastSlicePage = store.lineageTranscript(fastRestoredHead, { fromRevision: 150, limit: 1, includeOpening: false, playerOnly: true });
      assert.equal(fastSlicePage.total_entries, 138); // revs 150..290 (141 rows) minus 3 malformed (151,152,153) = 138
      assert.equal(fastSlicePage.entries.map((e) => e.revision)[0], 150);

      // 3b. Bounded generational long-jump restore: rewind > 128 turns (rev 301 -> rev 140) on an already-indexed 292-row lineage
      // must switch generation, seed <= 128 rows, set has_stale=1, and prune <= 128 stale rows.
      const hasStaleFlag = () => Number((db.prepare("SELECT has_stale FROM active_lineage_meta WHERE branch=?").get(branch) as { has_stale: number }).has_stale);
      const longRestoredHead = runRestore("rec-long", fastRestoredHead, 301, "checkpoint:long-140", 140, 302);
      assert.ok(indexedCount() <= activeLineageBackfillBatch, `expected bounded restore seed <= ${activeLineageBackfillBatch}, got ${indexedCount()}`);
      assert.ok(staleCount() > 0, "expected bounded incremental stale cleanup rather than full-branch DELETE in restore transaction");
      assert.equal(hasStaleFlag(), 1, "has_stale should be 1 while stale rows remain");
      assert.notEqual(backfillCkpt(), null, "long-jump restore should leave older ancestry for bounded backfill");
      const longTailPage = store.lineageTranscript(longRestoredHead, { fromRevision: 138, limit: 10, includeOpening: false, playerOnly: true });
      assert.deepEqual(longTailPage.entries.map((e) => e.revision), [138, 139, 140]);
      assert.equal(longTailPage.total_entries, 3);
      assert.equal(longTailPage.truncated, false);
      // Subsequent calls drain remaining stale rows to 0 and flip has_stale to 0.
      for (let i = 0; i < 4 && (staleCount() > 0 || hasStaleFlag() === 1); i++) {
        store.lineageTranscript(longRestoredHead, { fromRevision: 138, limit: 1, includeOpening: false, playerOnly: true });
      }
      assert.equal(staleCount(), 0, "stale generation rows should drain to 0 incrementally");
      assert.equal(hasStaleFlag(), 0, "has_stale should flip to 0 once stale rows are drained");
      // Once has_stale=0 and backfill is complete, a limit:1 page performs zero writes (no stale-prune DELETE) and returns exact slice total_entries.
      const dataVerBefore = Number((db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version);
      const steadyPage = store.lineageTranscript(longRestoredHead, { fromRevision: 100, limit: 1, includeOpening: false, playerOnly: true });
      const dataVerAfter = Number((db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version);
      assert.equal(dataVerAfter, dataVerBefore, "steady-state limit:1 read with has_stale=0 should perform zero writes");
      assert.equal(steadyPage.entries.map((e) => e.revision)[0], 100);
      assert.equal(steadyPage.total_entries, 41); // revs 100..140 inclusive = 41 valid player entries

      // 4. Grounded-claims cap/dedupe (claims_omitted) and ambiguous-input disambiguation prompt grounding.
      const ambigReceipt = DurableReceipt.parse({
        version: "1.0.0", rule_ids: [], capability_ids: ["capability:z5-line"], input: "take lamp",
        recovery: { retry: "same_request", checkpoint: baseImg.checkpoint.checkpoint_id },
        receipt: {
          version: "1.0.0", owner_id: owner, session_id: baseImg.snapshot.head.session_id,
          branch_id: baseImg.snapshot.head.branch_id, generation_id: baseImg.snapshot.head.generation_id,
          request_id: "request:ambig-1", status: "COMMITTED", revision: 1, policy_revision: 0,
          pre_checkpoint: baseImg.checkpoint.checkpoint_id, post_checkpoint: baseImg.checkpoint.checkpoint_id,
          native_output: ["Which lamp do you mean, the brass lamp or the tin lamp?"],
          event_ids: [], narration_facts: [], time_cost: 0, in_fiction_result: "unresolved", visibility: "player", warnings: [],
        },
      });
      const ambigGrounded = groundedReceipt(ambigReceipt, { image: baseImg, worldChanged: false });
      assert.equal(ambigGrounded.claimsOmitted, 0);
      assert.equal(ambigGrounded.claims.length, 1);
      const ambigView = receiptView.parse({
        version: "1.0.0", session_id: baseImg.snapshot.head.session_id, branch_id: baseImg.snapshot.head.branch_id,
        generation_id: baseImg.snapshot.head.generation_id, request_id: "request:ambig-1", status: "COMMITTED",
        revision: 1, policy_revision: 0, native_output: ambigReceipt.receipt.native_output, event_ids: [],
        narration_facts: [], time_cost: 0, in_fiction_result: "unresolved", warnings: [], rule_ids: [],
        capability_ids: ["capability:z5-line"], grounded_claims: ambigGrounded.claims,
      });
      assert.equal(checkNarration(ambigView, [ambigGrounded.claims[0]!]).status, "GROUNDED");

      const manyOutputs = [...Array.from({ length: 70 }, (_, idx) => `Distinct line ${idx}`), "Distinct line 0", "Distinct line 1"];
      const cappedReceipt = DurableReceipt.parse({
        ...ambigReceipt,
        receipt: { ...ambigReceipt.receipt, request_id: "request:cap-1", native_output: manyOutputs },
      });
      const cappedGrounded = groundedReceipt(cappedReceipt, { image: baseImg, worldChanged: false });
      assert.equal(cappedGrounded.claims.length, 64);
      assert.equal(cappedGrounded.claimsOmitted, 6); // 70 distinct chunks (2 duplicates deduped) - 64 cap = 6 omitted
      const cappedView = receiptView.parse({
        ...ambigView, request_id: "request:cap-1", native_output: manyOutputs,
        grounded_claims: cappedGrounded.claims, claims_omitted: cappedGrounded.claimsOmitted,
      });
      const cappedCheck = checkNarration(cappedView, [cappedGrounded.claims[0]!]);
      assert.equal(cappedCheck.status, "GROUNDED");
      assert.equal(cappedCheck.fallback.claims_omitted, 6);
    } finally {
      db.close();
    }
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("#118 MCP contracts advertise typed actions and reject authority or ownership violations without mutating head", async () => {
  const story = readFileSync(new URL("../../tests/fixtures/zmachine/two-room/two-room.z5", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "zirp-issue-118-p1-"));
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  const read = async (ref: { session_id: string; branch_id: string }) =>
    context.parse(await fixture.call("get_turn_context", { version, ...ref })).context;
  const db = new DatabaseSync(join(directory, "fixture.sqlite"), { readOnly: true });
  const readStored = (ref: Omit<Parameters<typeof branchKey>[0], "owner_id">) =>
    TurnImage.parse(JSON.parse(String(db.prepare("SELECT c.body FROM heads h JOIN checkpoints c ON h.checkpoint=c.id WHERE h.branch=?")
      .get(branchKey({ owner_id: owner, ...ref }))?.body)));
  try {
    const discriminator = z.object({ const: z.string() });
    const branch = z.looseObject({ properties: z.object({ kind: discriminator, verb: discriminator.optional() }) });
    const catalog = z.object({ tools: z.array(z.object({ name: z.string(), inputSchema: z.unknown() })) })
      .parse(await fixture.rpc("tools/list", {}));
    const actionSchema = z.object({ properties: z.object({ action: z.object({ anyOf: z.array(z.object({ oneOf: z.array(branch) })) }) }) });
    const exactlyOne = (first: string, second: string) => ({ oneOf: [{ required: [first] }, { required: [second] }] });
    const atMostOne = (first: string, second: string) => ({ not: { required: [first, second] } });
    for (const tool of ["prepare_turn", "commit_turn", "play_adventure_turn"]) {
      const schema = actionSchema.parse(catalog.tools.find((entry) => entry.name === tool)?.inputSchema);
      const alternatives = schema.properties.action.anyOf.flatMap((group) => group.oneOf);
      const rule = alternatives.find((entry) => entry.properties.kind.const === "remix.rule");
      if (tool === "play_adventure_turn") assert.equal(rule, undefined);
      else assert.deepEqual(rule?.oneOf, [
        { properties: { op: { const: "install" } }, required: ["rule"], not: { required: ["rule_id"] } },
        { properties: { op: { const: "remove" } }, required: ["rule_id"], not: { required: ["rule"] } },
      ]);
      const verb = (name: string) => alternatives.find((entry) => entry.properties.verb?.const === name);
      const target = exactlyOne("target_id", "target_query");
      assert.deepEqual(verb("examine")?.oneOf, target.oneOf);
      assert.deepEqual(verb("talk")?.oneOf, target.oneOf);
      assert.deepEqual(verb("use")?.allOf, [target, atMostOne("with_target_id", "with_target_query")]);
      assert.deepEqual(verb("give")?.allOf, [exactlyOne("item_id", "item_query"), exactlyOne("recipient_id", "recipient_query")]);
      assert.deepEqual(verb("feature")?.not, atMostOne("target_id", "target_query").not);
    }

    const uploaded = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", story));
    const modified = uploaded.modified;
    assert.equal((await fixture.post("/beta-version", { ...uploaded.original, version: "edit" })).status, 303);

    // Add a remix character so target_id/owner_id exist in the current room.
    const addChar = {
      version,
      target: { ...(await read(modified)).head, request_id: "request:p1-add-barnaby" },
      action: { kind: "remix.entity", op: "add", entity_id: "remix:barnaby", entity_kind: "character", label: "Barnaby", description: "A watchful merchant." },
    };
    const stage = prepared.parse(await fixture.call("prepare_turn", addChar));
    assert.equal((await fixture.post("/approve", { candidate: stage.candidate_id, digest: stage.diff_digest })).status, 200);
    assert.equal(receipt.parse(await fixture.call("commit_turn", { ...addChar, candidate_id: stage.candidate_id, diff_digest: stage.diff_digest })).receipt.status, "COMMITTED");

    const editorBefore = await read(modified);
    const ruleRequest = {
      version,
      target: { ...editorBefore.head, request_id: "request:p1-rule-blocked" },
      action: {
        kind: "remix.rule",
        op: "install",
        rule: {
          version: "1.0.0",
          id: "behavior:greet",
          owner_id: "remix:barnaby",
          when: { kind: "speech", topic: "topic:hello" },
          conditions: [],
          effects: [{ kind: "belief.record", actor_id: "remix:barnaby", topic: "topic:hello", summary: "Player greeted Barnaby." }],
        },
      },
    };
    const ruleStage = prepared.parse(await fixture.call("prepare_turn", ruleRequest));
    const unapproved = await fixture.call("commit_turn", { ...ruleRequest,
      candidate_id: ruleStage.candidate_id, diff_digest: ruleStage.diff_digest });
    assert.equal(outcome.parse(unapproved).status, "NEEDS_APPROVAL");
    assert.equal((await read(modified)).head.expected_revision, editorBefore.head.expected_revision);

    // Switch to Play Modified and confirm ambiguity and native ownership leave the head unchanged.
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);
    const playBefore = await read(modified);
    const storedBefore = readStored(modified);
    const talkOutcome = outcome.parse(await fixture.call("play_adventure_turn", {
      version,
      target: { ...playBefore.head, request_id: "request:p1-talk-blocked" },
      action: { kind: "remix.interact", verb: "talk", target_id: "remix:absent", text: "Hello!" },
    }));
    assert.equal(talkOutcome.status, "NEEDS_CLARIFICATION");
    const nativeUseOutcome = outcome.parse(await fixture.call("play_adventure_turn", {
      version,
      target: { ...playBefore.head, request_id: "request:p1-native-use-blocked" },
      action: { kind: "remix.interact", verb: "use", target_id: "native:object:42" },
    }));
    assert.equal(nativeUseOutcome.status, "CAPABILITY_MISSING");
    assert.deepEqual((await read(modified)).head, playBefore.head);
    assert.deepEqual(readStored(modified), storedBefore);
  } finally {
    db.close();
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("#119 disposable parser diagnostic distinguishes identical prose without publishing a turn", async () => {
  const story = readFileSync(new URL("../../tests/fixtures/zmachine/parser-diagnostic/parser-diagnostic.z5", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "zirp-parser-diagnostic-"));
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  try {
    const { original, modified } = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", story));
    const read = async (reference = modified) => context.parse(await fixture.call("get_turn_context", { version, ...reference })).context;
    assert.equal((await fixture.post("/beta-version", { ...original, version: "edit" })).status, 303);
    const edit = { version, target: { ...(await read()).head, request_id: "request:diagnostic-opening" },
      action: { kind: "presentation.opening", name: "Diagnostic Workshop" } };
    const draft = prepared.parse(await fixture.call("prepare_turn", edit));
    await fixture.approve(draft);
    assert.equal(outcome.parse(await fixture.call("commit_turn", { ...edit, ...draft })).status, "COMMITTED");
    assert.equal((await fixture.post("/beta-version", { ...modified, version: "modified" })).status, 303);
    const database = join(directory, "fixture.sqlite");
    const scope = { owner_id: owner, ...modified };
    const image = () => publishedImage(database, scope);
    const play = (head: Context["head"], text: string, request_id: string) => fixture.call("play_adventure_turn", {
      version, target: { ...head, request_id }, action: { kind: "play", input: { kind: "line", text } },
    });
    const opening = (await read()).head;
    assert.equal(outcome.parse(await play(opening, "look", "request:diagnostic-look")).status, "COMMITTED");
    const head = (await read()).head;
    assert.equal((await fixture.post("/beta-play-style", { ...head, style: "freestyle", style_revision: "" })).status, 303);
    const selection_id = (await read()).adventure?.freestyle?.selection_id;
    assert.ok(selection_id);
    const save = await saveCombined(fixture, head, "request:diagnostic-save");
    const saved = () => {
      const db = new DatabaseSync(database, { readOnly: true });
      try { return db.prepare("SELECT * FROM saved_sessions ORDER BY id").all(); } finally { db.close(); }
    };
    const transcript = async () => z.object({ transcript: NativeTranscript }).parse(await fixture.call("inspect_session", {
      version, ...modified, query: { kind: "transcript" },
    })).transcript;
    const before = { image: image(), rows: fixtureRows(database), saves: saved(), transcript: await transcript() };
    assert.ok(before.saves.some(({ id }) => id === save));
    assert.equal(before.transcript.entries.at(-1)?.input, "look");
    const source = nativePayload.parse(before.image.native).checkpoint;
    const simulate = (text: string) => runGeneric(story, { kind: "execute", checkpoint: source, input: { kind: "line", text } });
    const unknown = simulate("xyzzy"), authored = simulate("unseal");
    assert.match(genericView(unknown.checkpoint).observation.text, /not a verb/u);
    assert.equal(genericView(unknown.checkpoint).observation.text, genericView(authored.checkpoint).observation.text);

    const probe = (word: string, expected_head = head, token?: string, selection = selection_id) => fixture.call("probe_freestyle_parser", {
      version, expected_head, selection_id: selection, word,
    }, token);
    for (const [word, result] of [["xyzzy", "parser_rejection"], ["unseal", "authored_refusal"], ["look", "inconclusive"], ["again", "inconclusive"]] as const) {
      assert.deepEqual(await probe(word), { status: "DIAGNOSTIC", outcome: result });
      assert.deepEqual(image(), before.image);
      assert.deepEqual(fixtureRows(database), before.rows);
      assert.deepEqual(saved(), before.saves);
      assert.deepEqual(await transcript(), before.transcript);
    }
    assert.equal(outcome.parse(await probe("xyzzy", opening)).status, "STALE_REVISION");
    assert.equal(outcome.parse(await probe("xyzzy", head, undefined, randomUUID())).status, "STALE_REVISION");
    assert.equal(outcome.parse(await probe("xyzzy", head, "reader")).status, "INSUFFICIENT_SCOPE");
    assert.equal(outcome.parse(await probe("xyzzy", head, "other")).status, "VALIDATION_FAILED");
    assert.equal(outcome.parse(await probe("xyzzy", (await read(original)).head)).status, "VALIDATION_FAILED");
    z.object({ isError: z.literal(true) }).parse(await fixture.rpc("tools/call", {
      name: "probe_freestyle_parser", arguments: { version, expected_head: head, selection_id, word: "look then north" },
    }));
    assert.deepEqual(fixtureRows(database), before.rows);
    assert.deepEqual(saved(), before.saves);
    assert.deepEqual(await transcript(), before.transcript);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("#119 separately approved spool thread pin survives revisiting without changing native state", async () => {
  const story = readFileSync(new URL("../../tests/fixtures/zmachine/visible-aliases/visible-aliases.z5", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "zirp-spool-thread-"));
  const fixture = await harness(directory, true, undefined, "native-z5", Date.now, true, false, undefined, true);
  try {
    const { original, modified } = take(await fixture.service.uploadBeta(owner, randomUUID(), "original", story));
    const read = async () => context.parse(await fixture.call("get_turn_context", { version, ...modified })).context;
    const target = async (request_id: string) => ({ ...(await read()).head, request_id });
    const switchMode = async (value: "edit" | "modified") =>
      assert.equal((await fixture.post("/beta-version", { ...(value === "edit" ? original : modified), version: value })).status, 303);
    const prepare = async (request_id: string, action: object) => {
      const input = { version, target: await target(request_id), action };
      const draft = prepared.parse(await fixture.call("prepare_turn", input));
      return { draft, commit: () => fixture.call("commit_turn", { ...input, ...draft }) };
    };
    const play = async (request_id: string, text: string) => receipt.parse(await fixture.call("play_adventure_turn", {
      version, target: await target(request_id), action: { kind: "play", input: { kind: "line", text } },
    })).receipt;
    const image = () => publishedImage(join(directory, "fixture.sqlite"), { owner_id: owner, ...modified });
    const change = { kind: "remix.interact", verb: "feature", feature: "zirp-pin-spool-thread" };
    const field = "feature:zirp-pin-spool-thread";
    const ready = "Use the copper lamp to weigh down the loose end of the spool’s thread.";
    const pinned = "The copper lamp weighs down the loose end of the spool’s thread.";
    const getFact = (ctx: Context) => ctx.generic_remix?.room_facts.find(fact => fact.field === field)?.value;
    await switchMode("edit");
    const opening = await prepare("request:thread-opening", { kind: "presentation.opening", name: "Glass Atrium Test" });
    await fixture.approve(opening.draft);
    assert.equal(outcome.parse(await opening.commit()).status, "COMMITTED");
    await switchMode("modified");
    assert.match((await play("request:thread-get-lamp", "take copper lamp")).native_output[0]!, /Taken\./u);
    assert.match((await play("request:thread-enter-gallery", "east")).native_output[0]!, /Weaving Gallery/u);
    assert.match((await play("request:thread-drop-lamp", "drop copper lamp")).native_output[0]!, /Dropped\./u);
    const enabled = await read();
    assert.equal((await fixture.post("/beta-play-style", { ...enabled.head, style: "freestyle", style_revision: "" })).status, 303);
    const selection_id = (await read()).adventure?.freestyle?.selection_id;
    assert.ok(selection_id);
    const freestyle = async (request_id: string) => ({
      version, selection_id, target: await target(request_id), step: { kind: "standalone", action: change },
    });
    const before = image();
    assert.equal(outcome.parse(await fixture.call("play_freestyle_step", await freestyle("request:thread-unapproved"))).status, "CAPABILITY_MISSING");
    assert.deepEqual(image(), before);
    await switchMode("edit");
    const approval = await prepare("request:thread-authorize", {
      kind: "remix.fact", op: "set", subject: "room", field, value: ready, visibility: "player",
    });
    assert.equal(outcome.parse(await approval.commit()).status, "NEEDS_APPROVAL");
    assert.deepEqual(image(), before);
    await fixture.approve(approval.draft);
    assert.equal(outcome.parse(await approval.commit()).status, "COMMITTED");
    await switchMode("modified");
    const available = await read();
    assert.equal(getFact(available), ready);
    assert.deepEqual(available.generic_remix?.scene_features, [{ id: change.feature, description: ready }]);
    assert.equal(outcome.parse(await fixture.call("play_adventure_turn", {
      version, target: await target("request:thread-standard-denied"), action: change,
    })).status, "CAPABILITY_MISSING");
    const beforePin = image();
    const pin = await freestyle("request:thread-pin");
    const applied = await fixture.call("play_freestyle_step", pin);
    assert.equal(outcome.parse(applied).status, "COMMITTED", JSON.stringify(applied));
    const committed = receipt.parse(applied).receipt;
    assert.equal(committed.in_fiction_result, "success");
    assert.equal(committed.time_cost, 1);
    assert.deepEqual(committed.native_output, []);
    const pinTranscript = z.object({ transcript: NativeTranscript }).parse(await fixture.call("inspect_session", {
      version, ...modified, query: { kind: "transcript", from_revision: committed.revision, limit: 1, include_opening: false },
    })).transcript.entries[0];
    assert.ok(pinTranscript);
    assert.equal(pinTranscript.input, null);
    assert.deepEqual(pinTranscript.native_output, []);
    assert.equal(pinTranscript.remix_events.length, 1);
    assert.equal(getFact(await read()), pinned);
    assert.deepEqual(image().native, beforePin.native);
    assert.equal(image().checkpoint.clocks.native, beforePin.checkpoint.clocks.native);
    assert.equal(image().checkpoint.clocks.overlay, beforePin.checkpoint.clocks.overlay + 1);
    assert.deepEqual(await fixture.call("play_freestyle_step", pin), applied);
    const saved = await saveCombined(fixture, (await read()).head, "request:thread-save");

    assert.match((await play("request:thread-leave", "west")).native_output[0]!, /Glass Atrium/u);
    assert.equal(getFact(await read()), undefined);
    const outside = image();
    assert.equal(outcome.parse(await fixture.call("play_freestyle_step", await freestyle("request:thread-outside"))).status, "CAPABILITY_MISSING");
    assert.deepEqual(image(), outside);
    assert.match((await play("request:thread-return", "east")).native_output[0]!, /copper lamp and a woven spool/u);
    assert.equal(getFact(await read()), pinned);
    assert.match((await play("request:thread-release-lamp", "take copper lamp")).native_output[0]!, /Taken\./u);
    assert.equal(getFact(await read()), undefined);
    assert.match((await play("request:thread-return-lamp", "drop copper lamp")).native_output[0]!, /Dropped\./u);
    assert.equal(getFact(await read()), ready);
    const load = await fixture.post("/beta-load", { ...await target("request:thread-restore"), save_id: saved });
    assert.equal(load.status, 303, await load.text());
    assert.equal(getFact(await read()), pinned);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
