import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";

// Run only in the disposable Linux container described in the evidence report.
assert.equal(process.platform, "linux");
assert.equal(process.getuid(), 1000);
assert.deepEqual(Object.keys(networkInterfaces()), ["lo"]);
assert.equal(readFileSync("/sys/fs/cgroup/memory.max", "utf8").trim(), "201326592");
assert.equal(readFileSync("/sys/fs/cgroup/cpu.max", "utf8").trim(), "50000 100000");
assert.equal(readFileSync("/sys/fs/cgroup/memory.swap.max", "utf8").trim(), "0");
assert.equal(readFileSync("/sys/fs/cgroup/pids.max", "utf8").trim(), "64");
const status = readFileSync("/proc/self/status", "utf8");
assert.match(status, /^NoNewPrivs:\s+1$/m);
assert.match(status, /^CapEff:\s+0+$/m);
assert.match(status, /^CapBnd:\s+0+$/m);

const mounts = readFileSync("/proc/self/mountinfo", "utf8").trimEnd().split("\n");
function mountAt(path) {
  const mount = mounts.find((entry) => entry.split(" ")[4] === path);
  assert.ok(mount, `Missing mount ${path}`);
  return { options: mount.split(" ")[5].split(","), type: mount.split(" - ")[1].split(" ")[0] };
}

for (const path of ["/", "/fixture/engine", "/fixture/experiments", "/fixture/tests"]) {
  assert.ok(mountAt(path).options.includes("ro"), `Expected read-only mount ${path}`);
}
const temporary = mountAt("/tmp");
assert.equal(temporary.type, "tmpfs");
for (const option of ["rw", "nosuid", "nodev", "noexec"]) {
  assert.ok(temporary.options.includes(option), `Missing /tmp mount option ${option}`);
}

const root = "/fixture/engine/dist";
const workerPath = root + "/native/worker.js";
const originalSpawn = childProcess.spawn;
const temporaryDirectory = mkdtempSync("/tmp/zirp-101-probe-");
const limitsPath = join(temporaryDirectory, "worker-limits");
let interceptWorker = false;
let workerExit;
let workerKillRequests = 0;
let service;

function oomKills() {
  const events = readFileSync("/sys/fs/cgroup/memory.events", "utf8");
  const match = /^oom_kill (\d+)$/m.exec(events);
  assert.ok(match, "Missing cgroup OOM kill counter");
  return Number(match[1]);
}

function take(result) {
  assert.ok(result.ok, JSON.stringify(result.error));
  return result.value;
}

function readStore(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return {
      head: db.prepare("SELECT checkpoint FROM heads").get().checkpoint,
      images: db.prepare("SELECT id, digest, published FROM checkpoints ORDER BY id").all(),
      requests: db.prepare("SELECT receipt, claim FROM requests").all(),
      events: db.prepare("SELECT count(*) AS count FROM events").get().count,
    };
  } finally {
    db.close();
  }
}

// One test-only CPU workload exceeds the worker's one-second hard limit.
// Production execution, SQLite publication, and retry use their normal paths.
childProcess.spawn = (command, args, options) => {
  if (!interceptWorker || command !== process.execPath || args?.at(-1) !== workerPath) {
    return originalSpawn(command, args, options);
  }
  interceptWorker = false;
  const workload = "const until = Date.now() + 6000; while (Date.now() < until) {}";
  const worker = originalSpawn("/bin/sh", [
    "-c", 'ulimit -t 1 && /bin/cat /proc/self/limits > "$1" && shift && exec "$@"',
    "fixture-cpu-probe", limitsPath, command,
    ...args.slice(0, -1), "--import=data:text/javascript," + encodeURIComponent(workload), workerPath,
  ], options);
  const kill = worker.kill.bind(worker);
  worker.kill = (signal) => {
    workerKillRequests += 1;
    return kill(signal);
  };
  worker.once("close", (code, signal) => { workerExit = { code, signal }; });
  return worker;
};
syncBuiltinESMExports();

try {
  const { openNativeFixture, createNativeFixtureExecutor } = await import(root + "/native/executor.js");
  const { nativePayload } = await import(root + "/native/checkpoint.js");
  const { coveredInput } = await import(root + "/native/profiles.js");
  const { TurnService } = await import(root + "/turn/service.js");

  const initial = take(await openNativeFixture("owner:container-probe"));
  const { story_sha256, adapter_build } = initial.checkpoint;
  assert.equal(story_sha256, "96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b");
  assert.equal(adapter_build, "dcd0848a105798679f43c542a8402ea4df28cd1b7ced4aea843f2251430b4e49");
  const head = initial.snapshot.head;
  const { owner_id, session_id, branch_id } = head;
  const access = { owner_id, session_id, branch_id };
  const input = { kind: "line", text: "take brass key" };
  const envelope = { ...head, version: "1.0.0", request_id: "request:isolated-cpu-fault", intent: "play", input };
  const proposal = {
    ...head, version: envelope.version, request_id: envelope.request_id, mode: "PLAY",
    operations: [{ kind: "native.line", text: input.text }],
    declared_effects: take(coveredInput(story_sha256, nativePayload.parse(initial.native).checkpoint, input)),
    amendment: null,
  };
  const path = join(temporaryDirectory, "coordinator.sqlite");
  service = new TurnService(path, createNativeFixtureExecutor());
  take(service.initialize(initial));
  const prepared = take(service.prepareTurn(access, envelope, proposal));
  assert.equal(prepared.kind, "prepared");
  const candidate = prepared.handle.candidate_id;
  const before = readStore(path);
  assert.equal(before.requests.length, 1);
  assert.equal(before.requests[0].receipt, null);
  assert.equal(before.requests[0].claim, null);

  interceptWorker = true;
  const oomBefore = oomKills();
  const started = performance.now();
  const failed = await service.commitTurn(access, envelope, candidate);
  const abortMilliseconds = Math.round(performance.now() - started);
  const oomDelta = oomKills() - oomBefore;
  assert.deepEqual(workerExit, { code: null, signal: "SIGKILL" });
  assert.match(readFileSync(limitsPath, "utf8"), /^Max cpu time\s+1\s+1\s+seconds\s*$/m);
  assert.ok(abortMilliseconds < 4_500, `Abort approached the five-second coordinator deadline: ${abortMilliseconds} ms`);
  assert.equal(workerKillRequests, 0);
  assert.equal(oomDelta, 0);
  assert.equal(failed.ok, false);
  assert.equal(failed.error.status, "ABORTED");
  assert.equal(failed.error.retry, "same_request");
  assert.deepEqual(readStore(path), before);

  service.close();
  service = new TurnService(path, createNativeFixtureExecutor());
  assert.deepEqual(readStore(path), before);
  const committed = take(await service.commitTurn(access, envelope, candidate));
  assert.equal(committed.receipt.in_fiction_result, "success");
  assert.equal(committed.receipt.time_cost, 1);
  assert.equal(committed.receipt.revision, initial.checkpoint.revision + 1);

  service.close();
  service = new TurnService(path, createNativeFixtureExecutor());
  assert.deepEqual(take(await service.commitTurn(access, envelope, candidate)), committed);
  const after = readStore(path);
  assert.equal(after.images.length, before.images.length + 1);
  assert.ok(after.images.every(({ published }) => published === 1));
  assert.equal(after.requests.filter(({ receipt }) => receipt !== null).length, 1);
  assert.equal(after.requests[0].claim, null);
  assert.equal(after.head, committed.receipt.post_checkpoint);

  console.log(JSON.stringify({
    node: process.version, adapter_build, story_sha256, worker_signal: workerExit.signal,
    worker_cpu_limit_seconds: 1, abort_milliseconds: abortMilliseconds,
    coordinator_kill_requests: workerKillRequests, cgroup_oom_kill_delta: oomDelta,
    rejected: failed.error.status, retry: failed.error.retry, reopened_before_retry: true,
    reopened_before_receipt_replay: true, published_on_retry: 1, unpublished_checkpoints: 0,
  }));
} finally {
  service?.close();
  childProcess.spawn = originalSpawn;
  syncBuiltinESMExports();
}
