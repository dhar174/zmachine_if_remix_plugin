// Interrupt one owned disposable worker container and verify persisted identical retry.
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
const journalPath = "/tmp/zirp-101-kill-supervisor.sqlite";
const storePath = "/tmp/zirp-101-kill-service.sqlite";
const owner = OwnerId.parse("owner:supervisor-kill-smoke");
const fault = process.argv[2] ?? "kill";
assert.ok(fault === "kill" || fault === "timeout");
await enableNativeWorkerSupervision(journalPath);
const initial = take(await openNativeFixture(owner));
const head = initial.snapshot.head;
const input = { kind: "line", text: "take brass key" };
const envelope = { ...head, version: "1.0.0", request_id: "request:supervisor-kill-smoke", intent: "play", input };
const proposal = { ...head, version: envelope.version, request_id: envelope.request_id, mode: "PLAY",
  operations: [{ kind: "native.line", text: input.text }],
  declared_effects: take(coveredInput(initial.checkpoint.story_sha256, nativePayload.parse(initial.native).checkpoint, input)),
  amendment: null };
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
const staged = take(service.prepareTurn(head, envelope, proposal));
assert.equal(staged.kind, "prepared");
const before = state();
let settled = false;
const pending = service.commitTurn(head, envelope, staged.handle.candidate_id).finally(() => { settled = true; });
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
const killStart = performance.now();
const interrupted = docker("kill", "--signal", fault === "kill" ? "KILL" : "STOP", active.container);
assert.ifError(interrupted.error);
assert.equal(interrupted.status, 0, interrupted.stderr);
assert.equal(interrupted.stderr, "");
assert.equal(interrupted.stdout.trim(), active.container);
const failed = await pending;
const responseMs = performance.now() - observationStart;
assert.equal(failed.ok, false);
assert.equal(failed.error.status, "ABORTED");
assert.equal(failed.error.retry, "same_request");
if (fault === "timeout") assert.ok(responseMs >= 4_500 && responseMs < 8_000);
assert.deepEqual(state(), before);
const requestRows = read(storePath, "SELECT cancelled,claim,receipt,stage FROM requests");
assert.equal(requestRows.length, 1);
assert.equal(requestRows[0].cancelled, 0);
assert.equal(requestRows[0].claim, null);
assert.equal(requestRows[0].receipt, null);
assert.notEqual(requestRows[0].stage, null);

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
const cleanupMs = performance.now() - killStart;
service.close();

service = new TurnService(storePath, createNativeFixtureExecutor());
assert.deepEqual(state(), before);
const committed = take(await service.commitTurn(head, envelope, staged.handle.candidate_id));
assert.equal(committed.receipt.in_fiction_result, "success");
assert.equal(committed.receipt.time_cost, 1);
const after = state();
assert.equal(after.checkpoints.length, before.checkpoints.length + 1);
assert.ok(after.checkpoints.every((checkpoint) => checkpoint.published === 1 && checkpoint.claim === null));
service.close();
service = new TurnService(storePath, createNativeFixtureExecutor());
assert.deepEqual(take(await service.commitTurn(head, envelope, staged.handle.candidate_id)), committed);
assert.deepEqual(state(), after);
service.close();
process.stdout.write(JSON.stringify({ injected_fault: fault, failure: "ABORTED", retry: "same_request",
  response_ms: Math.round(responseMs), state_unchanged: true, cleanup_ms: Math.round(cleanupMs),
  identical_retry_committed: true, receipt_replayed: true }) + "\n");
