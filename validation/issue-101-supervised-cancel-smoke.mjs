// Synthetic owner cancellation while a supervised worker container is running.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { OwnerId } from "../engine/dist/contracts.js";
import { nativePayload } from "../engine/dist/native/checkpoint.js";
import { createNativeFixtureExecutor, enableNativeWorkerSupervision, openNativeFixture } from "../engine/dist/native/executor.js";
import { coveredInput } from "../engine/dist/native/profiles.js";
import { TurnService } from "../engine/dist/turn/service.js";

const take = (result) => { assert.ok(result.ok, JSON.stringify(result.error)); return result.value; };
const journalPath = "/tmp/zirp-101-cancel-supervisor.sqlite";
const storePath = "/tmp/zirp-101-cancel-service.sqlite";
const owner = OwnerId.parse("owner:supervisor-cancel-smoke");
await enableNativeWorkerSupervision(journalPath);
const initial = take(await openNativeFixture(owner));
const head = initial.snapshot.head;
const input = { kind: "line", text: "take brass key" };
const makeRequest = (id) => {
  const envelope = { ...head, version: "1.0.0", request_id: id, intent: "play", input };
  const proposal = { ...head, version: envelope.version, request_id: id, mode: "PLAY",
    operations: [{ kind: "native.line", text: input.text }],
    declared_effects: take(coveredInput(initial.checkpoint.story_sha256, nativePayload.parse(initial.native).checkpoint, input)),
    amendment: null };
  return { envelope, proposal };
};
const read = (path, query, ...parameters) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare(query).all(...parameters); } finally { db.close(); }
};
const state = () => ({
  heads: read(storePath, "SELECT branch,checkpoint FROM heads ORDER BY branch"),
  checkpoints: read(storePath, "SELECT id,digest,published,claim FROM checkpoints ORDER BY id"),
  events: read(storePath, "SELECT id,request,body FROM events ORDER BY id"),
});
const docker = (...args) => spawnSync("/usr/bin/docker", ["--config", "/nonexistent/zirp-docker-config",
  "--host", "unix:///var/run/docker.sock", ...args], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 2_000 });

let service = new TurnService(storePath, createNativeFixtureExecutor());
take(service.initialize(initial));
const request = makeRequest("request:supervisor-cancel-smoke");
const staged = take(service.prepareTurn(head, request.envelope, request.proposal));
assert.equal(staged.kind, "prepared");
const before = state();
let settled = false;
const pending = service.commitTurn(head, request.envelope, staged.handle.candidate_id).finally(() => { settled = true; });
const observationStart = performance.now();
let active;
while (!settled && performance.now() - observationStart < 4_500) {
  const rows = read(journalPath, "SELECT lease,container FROM launches WHERE state='running' AND container IS NOT NULL");
  for (const row of rows) {
    assert.match(row.lease, /^[a-f0-9]{32}$/u);
    assert.match(row.container, /^[a-f0-9]{64}$/u);
    const inspected = docker("inspect", "--format", '{{.State.Running}} {{.Name}} {{index .Config.Labels "org.zirp.role"}} {{index .Config.Labels "org.zirp.lease"}}', row.container);
    if (!inspected.error && inspected.status === 0 && inspected.stderr === "" &&
        inspected.stdout.trim() === `true /zirp-native-${row.lease} native-worker-v1 ${row.lease}`) {
      active = row;
      break;
    }
  }
  if (active) break;
  await delay(15);
}
assert.ok(active, "The worker container was not observed running before settlement.");
const cancellationStart = performance.now();
take(service.cancelTurn(head, request.envelope, staged.handle.candidate_id));
const cancelled = await pending;
assert.equal(cancelled.ok, false);
assert.equal(cancelled.error.status, "ABORTED");
assert.equal(cancelled.error.retry, "none");
assert.deepEqual(state(), before);
const requestRows = read(storePath, "SELECT cancelled,claim,receipt,stage FROM requests");
assert.equal(requestRows.length, 1);
assert.equal(requestRows[0].cancelled, 1);
assert.equal(requestRows[0].claim, null);
assert.equal(requestRows[0].receipt, null);
assert.equal(requestRows[0].stage, null);

let cleanup;
for (let tries = 0; tries < 200; tries++) {
  cleanup = read(journalPath, "SELECT state FROM launches WHERE lease=?", active.lease)[0]?.state;
  if (cleanup === "reaped") break;
  await delay(25);
}
assert.equal(cleanup, "reaped");
const remaining = docker("ps", "-a", "--no-trunc", "--filter", "id=" + active.container, "--format", "{{.ID}}");
assert.ifError(remaining.error);
assert.equal(remaining.status, 0, remaining.stderr);
assert.equal(remaining.stderr, "");
assert.equal(remaining.stdout.trim(), "");
const cleanupMs = performance.now() - cancellationStart;
service.close();

service = new TurnService(storePath, createNativeFixtureExecutor());
const cancelledReplay = await service.commitTurn(head, request.envelope, staged.handle.candidate_id);
assert.equal(cancelledReplay.ok, false);
assert.equal(cancelledReplay.error.status, "ABORTED");
assert.equal(cancelledReplay.error.retry, "none");
assert.deepEqual(state(), before);
const fresh = makeRequest("request:supervisor-after-cancel");
const freshStage = take(service.prepareTurn(head, fresh.envelope, fresh.proposal));
assert.equal(freshStage.kind, "prepared");
const committed = take(await service.commitTurn(head, fresh.envelope, freshStage.handle.candidate_id));
assert.equal(committed.receipt.in_fiction_result, "success");
assert.equal(committed.receipt.time_cost, 1);
service.close();
service = new TurnService(storePath, createNativeFixtureExecutor());
assert.deepEqual(take(await service.commitTurn(head, fresh.envelope, freshStage.handle.candidate_id)), committed);
service.close();
process.stdout.write(JSON.stringify({ cancellation: "ABORTED", retry: "none", worker_container_running: true,
  state_unchanged: true, cancelled_replay: true, cleanup_ms: Math.round(cleanupMs),
  fresh_request_committed: true, receipt_replayed: true }) + "\n");
