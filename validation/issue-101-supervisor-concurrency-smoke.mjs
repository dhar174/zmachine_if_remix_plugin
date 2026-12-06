// Two synthetic owners use the same request ID while one owned worker is suspended.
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

const journalPath = "/tmp/zirp-101-concurrent-supervisor.sqlite";
const storePath = "/tmp/zirp-101-concurrent-service.sqlite";
const take = (result) => { assert.ok(result.ok, JSON.stringify(result.error)); return result.value; };
const read = (path, query, ...parameters) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare(query).all(...parameters); } finally { db.close(); }
};
const docker = (...args) => spawnSync("/usr/bin/docker", ["--config", "/nonexistent/zirp-docker-config",
  "--host", "unix:///var/run/docker.sock", ...args], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 2_000 });
const branch = (head) => JSON.stringify([head.owner_id, head.session_id, head.branch_id]);
const currentHead = (head) => read(storePath, "SELECT checkpoint FROM heads WHERE branch=?", branch(head))[0]?.checkpoint;
const checkpoints = () => read(storePath, "SELECT id,digest,published,claim FROM checkpoints ORDER BY id");

await enableNativeWorkerSupervision(journalPath);
const initial = [];
for (const suffix of ["one", "two"]) initial.push(take(await openNativeFixture(OwnerId.parse("owner:supervisor-concurrent-" + suffix))));
let service = new TurnService(storePath, createNativeFixtureExecutor());
for (const image of initial) take(service.initialize(image));
const requests = initial.map((image) => {
  const head = image.snapshot.head;
  const input = { kind: "line", text: "take brass key" };
  const envelope = { ...head, version: "1.0.0", request_id: "request:shared-supervisor-id", intent: "play", input };
  const proposal = { ...head, version: envelope.version, request_id: envelope.request_id, mode: "PLAY",
    operations: [{ kind: "native.line", text: input.text }],
    declared_effects: take(coveredInput(image.checkpoint.story_sha256, nativePayload.parse(image.native).checkpoint, input)),
    amendment: null };
  const staged = take(service.prepareTurn(head, envelope, proposal));
  assert.equal(staged.kind, "prepared");
  return { head, envelope, candidate: staged.handle.candidate_id };
});
assert.notEqual(requests[0].head.owner_id, requests[1].head.owner_id);
assert.notEqual(requests[0].candidate, requests[1].candidate);
const before = checkpoints();
const settled = [false, false];
const turns = requests.map((request, index) => service.commitTurn(request.head, request.envelope, request.candidate)
  .then((result) => { settled[index] = true; return { index, result }; }));
const observationStart = performance.now();
let active;
while (!settled.some(Boolean) && performance.now() - observationStart < 4_500) {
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
assert.ok(active, "Neither owned worker container was observed running before settlement.");
const suspended = docker("kill", "--signal", "STOP", active.container);
assert.ifError(suspended.error);
assert.equal(suspended.status, 0, suspended.stderr);
assert.equal(suspended.stderr, "");
assert.equal(suspended.stdout.trim(), active.container);
const first = await Promise.race(turns);
assert.equal(first.result.ok, true, "The healthy owner must commit while the other turn is pending.");
const failedIndex = first.index === 0 ? 1 : 0;
assert.equal(settled[failedIndex], false);
const failed = await turns[failedIndex];
assert.equal(failed.result.ok, false);
assert.equal(failed.result.error.status, "ABORTED");
assert.equal(failed.result.error.retry, "same_request");
assert.equal(currentHead(requests[failedIndex].head), initial[failedIndex].checkpoint.checkpoint_id);
assert.equal(currentHead(requests[first.index].head), first.result.value.receipt.post_checkpoint);
const middle = checkpoints();
assert.equal(middle.length, before.length + 1);
assert.ok(middle.every((checkpoint) => checkpoint.published === 1 && checkpoint.claim === null));
const storedRequests = read(storePath, "SELECT id,claim,receipt,stage,cancelled FROM requests");
assert.equal(storedRequests.length, 2);
const failedRecord = storedRequests.find((row) => JSON.parse(row.id).owner_id === requests[failedIndex].head.owner_id);
assert.equal(failedRecord.claim, null);
assert.equal(failedRecord.receipt, null);
assert.notEqual(failedRecord.stage, null);
assert.equal(failedRecord.cancelled, 0);
assert.equal(read(storePath, "SELECT id FROM events WHERE request=?", failedRecord.id).length, 0);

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
service.close();

service = new TurnService(storePath, createNativeFixtureExecutor());
const healthyRequest = requests[first.index];
assert.deepEqual(take(await service.commitTurn(healthyRequest.head, healthyRequest.envelope, healthyRequest.candidate)), first.result.value);
const retry = requests[failedIndex];
const committed = take(await service.commitTurn(retry.head, retry.envelope, retry.candidate));
assert.equal(committed.receipt.in_fiction_result, "success");
assert.equal(committed.receipt.time_cost, 1);
const after = checkpoints();
assert.equal(after.length, before.length + 2);
assert.ok(after.every((checkpoint) => checkpoint.published === 1 && checkpoint.claim === null));
service.close();
service = new TurnService(storePath, createNativeFixtureExecutor());
assert.deepEqual(take(await service.commitTurn(healthyRequest.head, healthyRequest.envelope, healthyRequest.candidate)), first.result.value);
assert.deepEqual(take(await service.commitTurn(retry.head, retry.envelope, retry.candidate)), committed);
assert.deepEqual(checkpoints(), after);
service.close();
process.stdout.write(JSON.stringify({ shared_request_id: true, healthy_committed_while_other_pending: true,
  failed_owner_unchanged: true, failed_retry_committed_once: true, both_receipts_replayed: true, worker_removed: true }) + "\n");
