// Runs only in disposable test coordinators against a test-injected or clean worker image.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { OwnerId } from "../engine/dist/contracts.js";
import { nativePayload } from "../engine/dist/native/checkpoint.js";
import { createNativeFixtureExecutor, enableNativeWorkerSupervision, openNativeFixture } from "../engine/dist/native/executor.js";
import { coveredInput } from "../engine/dist/native/profiles.js";
import { DockerWorkerSupervisor } from "../engine/dist/native/supervisor-docker.js";
import { payloadDigest } from "../engine/dist/native/supervisor-protocol.js";
import { TurnService } from "../engine/dist/turn/service.js";

const [phase, resource] = process.argv.slice(2);
assert.ok(phase === "fault" || phase === "retry");
assert.ok(resource === "cpu" || resource === "memory");
const data = "/data";
const storePath = data + "/service.sqlite";
const journalPath = data + "/service-workers.sqlite";
const transferPath = data + "/synthetic-request.json";
const take = (result) => { assert.ok(result.ok, JSON.stringify(result.error)); return result.value; };
const read = (query) => {
  const db = new DatabaseSync(storePath, { readOnly: true });
  try { return db.prepare(query).all(); } finally { db.close(); }
};
const state = () => JSON.parse(JSON.stringify({
  heads: read("SELECT branch,checkpoint FROM heads ORDER BY branch"),
  checkpoints: read("SELECT id,digest,published,claim FROM checkpoints ORDER BY id"),
  events: read("SELECT id,request,body FROM events ORDER BY id"),
}));

if (phase === "fault") {
  const supervisor = await DockerWorkerSupervisor.start(data + "/probe-workers.sqlite");
  const payload = Buffer.from(JSON.stringify({ request: { kind: "execute", checkpoint: null,
    input: { kind: "line", text: "take brass key" } } }));
  const start = performance.now();
  const observed = await supervisor.execute(payload, payloadDigest(Buffer.from("resource-probe")), AbortSignal.timeout(5_000));
  const elapsed = performance.now() - start;
  if (resource === "cpu") {
    assert.equal(observed.kind, "signal");
    assert.equal(observed.signal, "SIGKILL");
    assert.ok(observed.cpuMicros >= 1_800_000);
  } else {
    assert.equal(observed.kind, "resource_oom");
    assert.ok(observed.kills >= 1);
  }
  assert.ok(elapsed < 5_000);

  await enableNativeWorkerSupervision(journalPath);
  const owner = OwnerId.parse("owner:supervisor-resource-" + resource);
  const initial = take(await openNativeFixture(owner));
  const head = initial.snapshot.head;
  const input = { kind: "line", text: "take brass key" };
  const envelope = { ...head, version: "1.0.0", request_id: "request:supervisor-resource-" + resource, intent: "play", input };
  const proposal = { ...head, version: envelope.version, request_id: envelope.request_id, mode: "PLAY",
    operations: [{ kind: "native.line", text: input.text }],
    declared_effects: take(coveredInput(initial.checkpoint.story_sha256, nativePayload.parse(initial.native).checkpoint, input)),
    amendment: null };
  const service = new TurnService(storePath, createNativeFixtureExecutor());
  take(service.initialize(initial));
  const staged = take(service.prepareTurn(head, envelope, proposal));
  assert.equal(staged.kind, "prepared");
  const before = state();
  const failed = await service.commitTurn(head, envelope, staged.handle.candidate_id);
  assert.equal(failed.ok, false);
  assert.equal(failed.error.status, "ABORTED");
  assert.equal(failed.error.retry, "same_request");
  assert.deepEqual(state(), before);
  const rows = read("SELECT cancelled,claim,receipt,stage FROM requests");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cancelled, 0);
  assert.equal(rows[0].claim, null);
  assert.equal(rows[0].receipt, null);
  assert.notEqual(rows[0].stage, null);
  service.close();
  const transfer = JSON.stringify({ head, envelope, candidate: staged.handle.candidate_id, before });
  writeFileSync(transferPath, transfer, { mode: 0o600 });
  assert.equal(readFileSync(transferPath, "utf8"), transfer);
  process.stdout.write(JSON.stringify({ phase, resource, observed, elapsed_ms: Math.round(elapsed),
    failure: "ABORTED", retry: "same_request", state_unchanged: true }) + "\n");
} else {
  const saved = JSON.parse(readFileSync(transferPath, "utf8"));
  await enableNativeWorkerSupervision(journalPath);
  let service = new TurnService(storePath, createNativeFixtureExecutor());
  assert.deepEqual(state(), saved.before);
  const committed = take(await service.commitTurn(saved.head, saved.envelope, saved.candidate));
  assert.equal(committed.receipt.in_fiction_result, "success");
  assert.equal(committed.receipt.time_cost, 1);
  const after = state();
  assert.equal(after.checkpoints.length, saved.before.checkpoints.length + 1);
  assert.ok(after.checkpoints.every((checkpoint) => checkpoint.published === 1 && checkpoint.claim === null));
  service.close();
  service = new TurnService(storePath, createNativeFixtureExecutor());
  assert.deepEqual(take(await service.commitTurn(saved.head, saved.envelope, saved.candidate)), committed);
  assert.deepEqual(state(), after);
  service.close();
  process.stdout.write(JSON.stringify({ phase, resource, identical_retry_committed: true, receipt_replayed: true }) + "\n");
}
