// Execute in a disposable, matching Linux coordinator image with its own tmpfs and trusted Docker socket.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { OwnerId } from "../engine/dist/contracts.js";
import { checkpointView, nativePayload, objects } from "../engine/dist/native/checkpoint.js";
import { createNativeFixtureExecutor, enableNativeWorkerSupervision, openNativeFixture } from "../engine/dist/native/executor.js";
import { coveredInput } from "../engine/dist/native/profiles.js";
import { TurnService } from "../engine/dist/turn/service.js";
import { createSmokePhaseTracker } from "./issue-101-smoke-phase.mjs";

const take = (result) => { assert.ok(result.ok, JSON.stringify(result.error)); return result.value; };
const owner = OwnerId.parse("owner:supervisor-smoke");
const journalPath = "/tmp/zirp-101-supervisor.sqlite";
const storePath = "/tmp/zirp-101-service.sqlite";
const phases = createSmokePhaseTracker();
const run = async (phase, operation) => {
  try { return await phases.run(phase, operation); }
  catch (error) {
    process.stderr.write(JSON.stringify({ native_phases: phases.receipt() }) + "\n");
    throw error;
  }
};
const preflightStart = performance.now();
await run("supervisor_preflight", () => enableNativeWorkerSupervision(journalPath));
const preflightMs = performance.now() - preflightStart;
const openStart = performance.now();
const initial = await run("native_bootstrap", async () => {
  const result = take(await openNativeFixture(owner));
  assert.ok(performance.now() - openStart < 5_000);
  assert.equal(checkpointView(nativePayload.parse(result.native).checkpoint).holder, objects.chamber);
  return result;
});
const openMs = performance.now() - openStart;

const head = initial.snapshot.head;
const input = { kind: "line", text: "take brass key" };
const envelope = { ...head, version: "1.0.0", request_id: "request:supervisor-smoke", intent: "play", input };
const proposal = { ...head, version: envelope.version, request_id: envelope.request_id, mode: "PLAY",
  operations: [{ kind: "native.line", text: input.text }],
  declared_effects: take(coveredInput(initial.checkpoint.story_sha256, nativePayload.parse(initial.native).checkpoint, input)),
  amendment: null };
let candidateId;
let commitMs;
const service = new TurnService(storePath, createNativeFixtureExecutor());
let committed;
try {
  committed = await run("native_commit", async () => {
    take(service.initialize(initial));
    const prepared = take(service.prepareTurn(head, envelope, proposal));
    assert.equal(prepared.kind, "prepared");
    candidateId = prepared.handle.candidate_id;
    const commitStart = performance.now();
    const result = take(await service.commitTurn(head, envelope, candidateId));
    commitMs = performance.now() - commitStart;
    assert.ok(commitMs < 5_000);
    assert.equal(result.receipt.in_fiction_result, "success");
    assert.equal(result.receipt.time_cost, 1);
    return result;
  });
} finally { service.close(); }

const count = () => {
  const db = new DatabaseSync(journalPath, { readOnly: true });
  try { return db.prepare("SELECT COUNT(*) AS count FROM launches").get().count; }
  finally { db.close(); }
};
const launchesBeforeReplay = count();
const reopened = new TurnService(storePath, createNativeFixtureExecutor());
try {
  await run("receipt_replay", async () => {
    const replay = take(await reopened.commitTurn(head, envelope, candidateId));
    assert.deepEqual(replay, committed);
    assert.equal(count(), launchesBeforeReplay);
  });
} finally { reopened.close(); }

const recreationStart = performance.now();
await run("native_recreation", async () => {
  take(await createNativeFixtureExecutor().recreateNative(initial, AbortSignal.timeout(5_000)));
  assert.ok(performance.now() - recreationStart < 5_000);
});
const recreationMs = performance.now() - recreationStart;
process.stdout.write(JSON.stringify({ node: process.versions.node, v8: process.versions.v8,
  preflight_ms: Math.round(preflightMs), bootstrap_ms: Math.round(openMs),
  bootstrap_headroom_ms: Math.floor(5_000 - openMs), commit_ms: Math.round(commitMs),
  commit_headroom_ms: Math.floor(5_000 - commitMs), native_recreation_ms: Math.round(recreationMs),
  receipt_replayed: true, adapter_build: initial.checkpoint.adapter_build,
  story_sha256: initial.checkpoint.story_sha256 }) + "\n");
