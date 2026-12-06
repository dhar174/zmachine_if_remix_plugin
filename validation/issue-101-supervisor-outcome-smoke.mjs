// Run only in disposable test coordinators with the owned seeded fixture.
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

const [phase, scenario] = process.argv.slice(2);
assert.ok(phase === "fault" || phase === "retry");
assert.ok(["nonzero", "missing", "malformed"].includes(scenario));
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
  checkpoints: read("SELECT id,digest,body,published,claim FROM checkpoints ORDER BY id"),
  events: read("SELECT id,request,body FROM events ORDER BY id"),
}));
const reaped = (file) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare("SELECT state,confirmed FROM launches").all();
    assert.ok(rows.length > 0);
    assert.ok(rows.every((row) => row.state === "reaped" && row.confirmed === 1));
    return rows.length;
  } finally { db.close(); }
};

if (phase === "fault") {
  const supervisor = await DockerWorkerSupervisor.start(data + "/probe-workers.sqlite");
  const payload = Buffer.from(JSON.stringify({ request: { kind: "execute", checkpoint: null,
    input: { kind: "line", text: "take brass key" } } }));
  const start = performance.now();
  const observed = await supervisor.execute(payload, payloadDigest(Buffer.from("outcome-probe")), AbortSignal.timeout(5_000));
  const elapsed = performance.now() - start;
  if (scenario === "nonzero") {
    assert.equal(observed.kind, "complete");
    assert.equal(observed.code, 137);
    assert.equal(observed.output.length, 0);
    assert.equal(observed.diagnostics.length, 0);
  } else assert.equal(observed.kind, "unavailable");
  const probeReaped = reaped(data + "/probe-workers.sqlite");

  await enableNativeWorkerSupervision(journalPath);
  const owner = OwnerId.parse("owner:supervisor-outcome-" + scenario);
  const initial = take(await openNativeFixture(owner));
  const head = initial.snapshot.head;
  const input = { kind: "line", text: "take brass key" };
  const envelope = { ...head, version: "1.0.0", request_id: "request:supervisor-outcome-" + scenario, intent: "play", input };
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
  assert.equal(failed.error.status, scenario === "nonzero" ? "CAPABILITY_MISSING" : "ABORTED");
  assert.equal(failed.error.retry, scenario === "nonzero" ? "none" : "same_request");
  assert.deepEqual(state(), before);
  const rows = read("SELECT cancelled,claim,receipt,stage FROM requests");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cancelled, 0);
  assert.equal(rows[0].claim, null);
  assert.equal(rows[0].receipt, null);
  if (scenario !== "nonzero") assert.notEqual(rows[0].stage, null);
  service.close();
  const serviceReaped = reaped(journalPath);
  const transfer = JSON.stringify({ head, envelope, proposal, candidate: staged.handle.candidate_id, before });
  writeFileSync(transferPath, transfer, { mode: 0o600 });
  assert.equal(readFileSync(transferPath, "utf8"), transfer);
  process.stdout.write(JSON.stringify({ phase, scenario, observed: scenario === "nonzero" ?
    { kind: observed.kind, code: observed.code } : observed, elapsed_ms: Math.round(elapsed),
    failure: failed.error.status, retry: failed.error.retry, state_unchanged: true,
    probe_reaped: probeReaped, service_reaped: serviceReaped }) + "\n");
} else {
  const saved = JSON.parse(readFileSync(transferPath, "utf8"));
  await enableNativeWorkerSupervision(journalPath);
  let service = new TurnService(storePath, createNativeFixtureExecutor());
  assert.deepEqual(state(), saved.before);
  let envelope = saved.envelope;
  let candidate = saved.candidate;
  if (scenario === "nonzero") {
    envelope = { ...saved.envelope, request_id: saved.envelope.request_id + "-fresh" };
    const proposal = { ...saved.proposal, request_id: envelope.request_id };
    const staged = take(service.prepareTurn(saved.head, envelope, proposal));
    assert.equal(staged.kind, "prepared");
    candidate = staged.handle.candidate_id;
  }
  const committed = take(await service.commitTurn(saved.head, envelope, candidate));
  assert.equal(committed.receipt.in_fiction_result, "success");
  assert.equal(committed.receipt.time_cost, 1);
  const after = state();
  assert.equal(after.checkpoints.length, saved.before.checkpoints.length + 1);
  assert.ok(after.checkpoints.every((checkpoint) => checkpoint.published === 1 && checkpoint.claim === null));
  service.close();
  service = new TurnService(storePath, createNativeFixtureExecutor());
  assert.deepEqual(take(await service.commitTurn(saved.head, envelope, candidate)), committed);
  assert.deepEqual(state(), after);
  service.close();
  process.stdout.write(JSON.stringify({ phase, scenario, retry_request: scenario === "nonzero" ? "fresh" : "same",
    committed: true, receipt_replayed: true, service_reaped: reaped(journalPath) }) + "\n");
}
