// Owned fixture only: race recovery starters while one claimant holds an actual worker.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { DockerWorkerSupervisor, confinedContainer } from "../engine/dist/native/supervisor-docker.js";
import { SupervisorJournal, currentProcessIdentity, processGone } from "../engine/dist/native/supervisor-journal.js";
import { payloadDigest } from "../engine/dist/native/supervisor-protocol.js";

const directory = "/tmp/zirp-101-worker-contenders";
const database = directory + "/journal.sqlite";
const startGate = directory + "/start";
const releaseGate = directory + "/release";
const claim = payloadDigest(Buffer.from("owned-worker-contender-claim"));
const payload = Buffer.from(JSON.stringify({ request: { kind: "bootstrap" } }));
const [mode, targetLease, targetContainer] = process.argv.slice(2);
const waitFile = (path) => {
  const deadline = Date.now() + 20_000;
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  while (!existsSync(path)) {
    if (Date.now() >= deadline) throw new Error("Test gate expired.");
    Atomics.wait(sleep, 0, 0, 10);
  }
};

if (mode === "owner") {
  const supervisor = await DockerWorkerSupervisor.start(database);
  const original = SupervisorJournal.prototype.attach;
  SupervisorJournal.prototype.attach = function (lease, container) {
    writeSync(1, JSON.stringify({ kind: "owner-window", lease, container }) + "\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20_000);
    return original.call(this, lease, container);
  };
  writeSync(1, JSON.stringify({ kind: "owner-ready", identity: currentProcessIdentity() }) + "\n");
  await once(process.stdin, "data", { signal: AbortSignal.timeout(10_000) });
  await supervisor.execute(payload, claim, AbortSignal.timeout(30_000));
  throw new Error("The owned coordinator was not interrupted.");
} else if (mode === "contender-a" || mode === "contender-b") {
  assert.match(targetLease ?? "", /^[a-f0-9]{32}$/u);
  assert.match(targetContainer ?? "", /^[a-f0-9]{64}$/u);
  const original = SupervisorJournal.prototype.recordRemovalTarget;
  SupervisorJournal.prototype.recordRemovalTarget = function (lease, container, token) {
    if (lease === targetLease && container === targetContainer && token) {
      const row = this.get(lease);
      assert.equal(row?.state, "removing");
      assert.equal(row.token, token);
      assert.deepEqual(JSON.parse(row.recovery), currentProcessIdentity());
      const otherToken = token === "f".repeat(32) ? "e".repeat(32) : "f".repeat(32);
      assert.equal(original.call(this, lease, container, otherToken), false);
      assert.equal(this.finish(lease, otherToken), false);
      writeSync(1, JSON.stringify({ kind: "winner-held", identity: currentProcessIdentity(), wrong_token_fenced: true }) + "\n");
      waitFile(releaseGate);
    }
    return original.call(this, lease, container, token);
  };
  writeSync(1, JSON.stringify({ kind: "ready", identity: currentProcessIdentity() }) + "\n");
  waitFile(startGate);
  try {
    await DockerWorkerSupervisor.start(database);
    writeSync(1, JSON.stringify({ kind: "winner-complete" }) + "\n");
  } catch (error) {
    // Negative journal checks below must call the real method, not the pause hook.
    SupervisorJournal.prototype.recordRemovalTarget = original;
    assert.equal(error.message, "Another supervisor retains an active worker.");
    const journal = new SupervisorJournal(database);
    try {
      const row = journal.get(targetLease);
      assert.equal(row?.state, "removing");
      assert.match(row.token ?? "", /^[a-f0-9]{32}$/u);
      const ownToken = row.token === "d".repeat(32) ? "c".repeat(32) : "d".repeat(32);
      assert.equal(journal.claimRecovery(targetLease, ownToken), false);
      assert.equal(journal.recordRemovalTarget(targetLease, targetContainer, ownToken), false);
      assert.equal(journal.finish(targetLease, ownToken), false);
      assert.equal(journal.recordRemovalTarget(targetLease, targetContainer, row.token), false);
      assert.equal(journal.finish(targetLease, row.token), false);
      writeSync(1, JSON.stringify({ kind: "loser-denied", claim_fenced: true, target_fenced: true, finish_fenced: true }) + "\n");
    } finally { journal.close(); }
  }
} else {
  assert.equal(mode, undefined);
  mkdirSync(directory);
  const pin = JSON.parse(readFileSync(new URL("../engine/native-worker-image.json", import.meta.url), "utf8"));
  assert.match(pin.image, /^sha256:[a-f0-9]{64}$/u);
  const docker = (...args) => {
    const result = spawnSync("/usr/bin/docker", ["--config", "/nonexistent/zirp-docker-config",
      "--host", "unix:///var/run/docker.sock", ...args], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 5_000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    return result.stdout.trim();
  };
  const children = new Set();
  const launch = (childMode, lease, container) => {
    const args = ["--disable-warning=ExperimentalWarning", fileURLToPath(import.meta.url), childMode];
    if (lease) args.push(lease, container);
    const child = spawn(process.execPath, args, { stdio: ["pipe", "pipe", "pipe"], env: {} });
    children.add(child);
    child.once("close", () => children.delete(child));
    let errors = "";
    child.stderr.setEncoding("utf8").on("data", (part) => { errors += part; });
    const iterator = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const read = async () => {
      let timer;
      try {
        const next = await Promise.race([iterator.next(), new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Child response timed out.")), 20_000);
          timer.unref();
        })]);
        assert.equal(next.done, false, errors || "Child exited before responding.");
        assert.equal(errors, "");
        return JSON.parse(next.value);
      } finally { clearTimeout(timer); }
    };
    return { child, read };
  };
  const terminate = async (child) => {
    const closed = once(child, "close", { signal: AbortSignal.timeout(5_000) });
    assert.equal(child.kill("SIGKILL"), true);
    const [code, signal] = await closed;
    assert.equal(code, null);
    assert.equal(signal, "SIGKILL");
  };
  const find = (lease) => docker("ps", "-a", "--no-trunc", "--filter", "name=^/zirp-native-" + lease + "$", "--format", "{{.ID}}");
  let journal;
  let failure;
  let receipt;
  try {
    const owner = launch("owner");
    const ready = await owner.read();
    assert.equal(ready.kind, "owner-ready");
    const windowPromise = owner.read();
    owner.child.stdin.write("go\n");
    const window = await windowPromise;
    assert.equal(window.kind, "owner-window");
    assert.match(window.lease, /^[a-f0-9]{32}$/u);
    assert.match(window.container, /^[a-f0-9]{64}$/u);
    journal = new SupervisorJournal(database);
    const initial = journal.get(window.lease);
    assert.equal(initial.state, "intent");
    assert.equal(initial.confirmed, 0);
    assert.equal(initial.container, null);
    assert.equal(initial.image, pin.image);
    assert.equal(initial.claim_digest, claim);
    assert.equal(find(window.lease), window.container);
    const [inspected] = JSON.parse(docker("inspect", window.container));
    assert.equal(confinedContainer(inspected, initial, window.container), true);
    await terminate(owner.child);
    assert.equal(processGone(ready.identity, currentProcessIdentity()), true);

    const first = launch("contender-a", window.lease, window.container);
    const second = launch("contender-b", window.lease, window.container);
    const [firstReady, secondReady] = await Promise.all([first.read(), second.read()]);
    assert.equal(firstReady.kind, "ready");
    assert.equal(secondReady.kind, "ready");
    assert.notEqual(firstReady.identity.pid, secondReady.identity.pid);
    const firstResult = first.read();
    const secondResult = second.read();
    const start = performance.now();
    writeFileSync(startGate, "go", { flag: "wx" });
    assert.equal(readFileSync(startGate, "utf8"), "go");
    const results = await Promise.all([firstResult, secondResult]);
    const held = results.findIndex((result) => result.kind === "winner-held");
    const denied = results.findIndex((result) => result.kind === "loser-denied");
    assert.ok(held >= 0 && denied >= 0 && held !== denied);
    assert.equal(results[held].wrong_token_fenced, true);
    assert.equal(results[denied].claim_fenced, true);
    assert.equal(results[denied].target_fenced, true);
    assert.equal(results[denied].finish_fenced, true);
    const winner = held === 0 ? first : second;
    const winnerIdentity = held === 0 ? firstReady.identity : secondReady.identity;
    assert.deepEqual(results[held].identity, winnerIdentity);
    const during = journal.get(window.lease);
    assert.equal(during.state, "removing");
    assert.equal(during.container, null);
    assert.deepEqual(JSON.parse(during.recovery), winnerIdentity);
    assert.equal(processGone(winnerIdentity, currentProcessIdentity()), false);
    assert.equal(find(window.lease), window.container);
    const [stillPresent] = JSON.parse(docker("inspect", window.container));
    assert.equal(confinedContainer(stillPresent, during, window.container), true);
    const afterDenial = Math.round(performance.now() - start);

    const completion = winner.read();
    writeFileSync(releaseGate, "go", { flag: "wx" });
    assert.equal(readFileSync(releaseGate, "utf8"), "go");
    assert.equal((await completion).kind, "winner-complete");
    assert.equal(find(window.lease), "");
    const finished = journal.get(window.lease);
    assert.equal(finished.state, "reaped");
    assert.equal(finished.confirmed, 1);
    assert.equal(finished.container, window.container);
    const rows = journal.rows();
    assert.ok(rows.length >= 3);
    assert.ok(rows.every((row) => row.state === "reaped" && row.confirmed === 1));
    receipt = { fixed_worker_image: pin.image, ready_contenders: 2, winning_claimants: 1,
      loser_refused: true, loser_claim_and_target_fenced: true, winner_wrong_token_fenced: true,
      owned_worker_survived_denial: true, normal_recovery_removed_worker: true,
      journal_confirmed_reaped: true, confirmed_reaped_rows: rows.length, elapsed_to_denial_ms: afterDenial };
  } catch (error) { failure = error; }
  finally {
    const cleanupErrors = [];
    for (const child of [...children]) {
      try {
        if (child.exitCode === null && child.signalCode === null) {
          const closed = once(child, "close", { signal: AbortSignal.timeout(5_000) });
          child.kill("SIGKILL");
          await closed;
        }
      } catch (error) { cleanupErrors.push(error); }
    }
    if (!journal && existsSync(database)) {
      try { journal = new SupervisorJournal(database); } catch (error) { cleanupErrors.push(error); }
    }
    if (journal) {
      try {
        for (const row of journal.rows()) {
          const id = find(row.lease);
          if (!id) continue;
          assert.match(id, /^[a-f0-9]{64}$/u);
          const [inspected] = JSON.parse(docker("inspect", id));
          assert.equal(row.image, pin.image);
          assert.equal(row.container === null || row.container === id, true);
          assert.equal(confinedContainer(inspected, row, id), true);
          assert.equal(docker("rm", "--force", id), id);
          assert.equal(find(row.lease), "");
          cleanupErrors.push(new Error("An owned worker required forced cleanup."));
        }
      } catch (error) { cleanupErrors.push(error); }
      journal.close();
    }
    if (cleanupErrors.length) failure = new AggregateError([...(failure ? [failure] : []), ...cleanupErrors], "Owned worker cleanup failed or was forced.");
  }
  if (failure) throw failure;
  process.stdout.write(JSON.stringify(receipt) + "\n");
}
