// Two synthetic owners use the same request ID while one owned worker is suspended.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const [packageRoot, scratchParent, fault] = process.argv.slice(2);
assert.ok((!packageRoot && !scratchParent) || (packageRoot && scratchParent), "Specify both the compiled package and scratch directory.");
assert.ok(fault === undefined || fault === "--fail-after-suspend", "Unknown synthetic fault.");
if (scratchParent) {
  const info = lstatSync(scratchParent);
  assert.ok(info.isDirectory(), "The supplied scratch path must be a real directory.");
  if (typeof process.getuid === "function") {
    assert.ok(info.uid === process.getuid() && (info.mode & 0o077) === 0, "The supplied scratch directory must be private and owned.");
  }
  assert.equal(readdirSync(scratchParent).length, 0, "The supplied scratch directory must be empty.");
}
const compiled = packageRoot
  ? pathToFileURL(resolve(packageRoot, "engine/dist") + sep)
  : new URL("../engine/dist/", import.meta.url);
const load = (file) => import(new URL(file, compiled));
const [{ OwnerId }, { nativePayload }, { createNativeFixtureExecutor, enableNativeWorkerSupervision, openNativeFixture },
  { coveredInput }, { TurnService }] = await Promise.all([
  load("contracts.js"), load("native/checkpoint.js"), load("native/executor.js"), load("native/profiles.js"), load("turn/service.js"),
]);
const scratchDirectory = mkdtempSync(join(scratchParent ?? tmpdir(), "zirp-101-concurrent-"));
const journalPath = join(scratchDirectory, "zirp-101-concurrent-supervisor.sqlite");
const storePath = join(scratchDirectory, "zirp-101-concurrent-service.sqlite");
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

let service;
const inFlight = [];
const closeService = () => {
  const open = service;
  service = undefined;
  open?.close();
};

async function exercise() {
  await enableNativeWorkerSupervision(journalPath);
  const initial = [];
  for (const suffix of ["one", "two"]) initial.push(take(await openNativeFixture(OwnerId.parse("owner:supervisor-concurrent-" + suffix))));
  service = new TurnService(storePath, createNativeFixtureExecutor());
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
  const startTurn = (index) => {
    const request = requests[index];
    const turn = service.commitTurn(request.head, request.envelope, request.candidate)
      .then((result) => { settled[index] = true; return { index, result }; });
    inFlight.push(turn);
    return turn;
  };
  // Start only the faulted owner until its running lease is identified and suspended.
  const interruptedTurn = startTurn(0);
  const observationStart = performance.now();
  let active;
  while (!settled[0] && performance.now() - observationStart < 4_500) {
    const rows = read(journalPath, "SELECT lease,container FROM launches WHERE state='running' AND container IS NOT NULL");
    assert.ok(rows.length < 2, "Only the first synthetic owner may have a running worker before suspension.");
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
  assert.ok(active, "The first owner's worker must be observed running before suspension.");
  const claimed = read(storePath, "SELECT id FROM requests WHERE claim IS NOT NULL");
  assert.equal(claimed.length, 1);
  assert.equal(JSON.parse(claimed[0].id).owner_id, requests[0].head.owner_id);
  const suspended = docker("kill", "--signal", "STOP", active.container);
  assert.ifError(suspended.error);
  assert.equal(suspended.status, 0, suspended.stderr);
  assert.equal(suspended.stderr, "");
  assert.equal(suspended.stdout.trim(), active.container);
  if (fault) throw new Error("Injected post-suspension test failure.");
  const healthyTurn = startTurn(1);
  const first = await Promise.race([interruptedTurn, healthyTurn]);
  assert.equal(first.index, 1);
  assert.equal(first.result.ok, true, "The healthy owner must commit while the other turn is pending.");
  const failedIndex = 0;
  assert.equal(settled[failedIndex], false);
  const failed = await interruptedTurn;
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
  closeService();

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
  closeService();
  service = new TurnService(storePath, createNativeFixtureExecutor());
  assert.deepEqual(take(await service.commitTurn(healthyRequest.head, healthyRequest.envelope, healthyRequest.candidate)), first.result.value);
  assert.deepEqual(take(await service.commitTurn(retry.head, retry.envelope, retry.candidate)), committed);
  assert.deepEqual(checkpoints(), after);
  closeService();
  return { shared_request_id: true, healthy_committed_while_other_pending: true,
    suspended_worker_bound_to_first_owner: true, failed_owner_unchanged: true, failed_retry_committed_once: true,
    both_receipts_replayed: true, worker_removed: true };
}

async function removeOwnedScratch() {
  let reaped = 0;
  if (existsSync(journalPath)) {
    for (let tries = 0; tries < 200; tries++) {
      const [{ total, incomplete }] = read(journalPath,
        "SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE state != 'reaped' OR confirmed != 1) AS incomplete FROM launches");
      if (incomplete === 0) {
        reaped = total;
        break;
      }
      if (tries === 199) throw new Error("Worker cleanup unconfirmed. Retain this owned scratch directory for recovery: " + scratchDirectory);
      await delay(25);
    }
  }
  rmSync(scratchDirectory, { recursive: true, force: true });
  assert.equal(existsSync(scratchDirectory), false);
  return reaped;
}

let result;
let reaped;
try {
  result = await exercise();
} finally {
  await Promise.allSettled(inFlight);
  try {
    closeService();
  } finally {
    reaped = await removeOwnedScratch();
    if (fault) process.stderr.write(JSON.stringify({ confirmed_worker_reaps: reaped, scratch_removed: true }) + "\n");
  }
}
process.stdout.write(JSON.stringify({ ...result, confirmed_worker_reaps: reaped, scratch_removed: true }) + "\n");
