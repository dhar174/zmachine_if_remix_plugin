// Real-process journal contention only. No worker container or game state is created.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, writeSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { join, relative } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { SupervisorJournal, currentProcessIdentity, processGone } from "../engine/dist/native/supervisor-journal.js";

const directory = "/tmp/zirp-101-contenders";
const database = directory + "/journal.sqlite";
const gate = directory + "/go";
const lease = "a".repeat(32);
const digest = "b".repeat(64);
const image = "sha256:" + "c".repeat(64);
const target = "d".repeat(64); // Synthetic journal identifier; no container exists.
const tokens = { first: "1".repeat(32), second: "2".repeat(32), takeover: "3".repeat(32) };
const [mode] = process.argv.slice(2);

if (mode === "owner") {
  const journal = new SupervisorJournal(database);
  writeSync(1, JSON.stringify({ reserved: journal.reserve(lease, digest, digest, image), identity: currentProcessIdentity() }) + "\n");
  process.stdin.resume();
} else if (mode === "first" || mode === "second") {
  const journal = new SupervisorJournal(database);
  writeSync(1, JSON.stringify({ ready: true, identity: currentProcessIdentity() }) + "\n");
  const deadline = Date.now() + 5_000;
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  while (!existsSync(gate)) {
    if (Date.now() >= deadline) throw new Error("Contender gate did not open.");
    Atomics.wait(sleep, 0, 0, 1);
  }
  writeSync(1, JSON.stringify({ claimed: journal.claimRecovery(lease, tokens[mode]) }) + "\n");
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (command) => {
    if (command === "claim") writeSync(1, JSON.stringify({ result: journal.claimRecovery(lease, tokens[mode]) }) + "\n");
    else if (command === "finish") writeSync(1, JSON.stringify({ result: journal.finish(lease, tokens[mode]) }) + "\n");
    else if (command === "target") writeSync(1, JSON.stringify({ result: journal.recordRemovalTarget(lease, target, tokens[mode]) }) + "\n");
    else throw new Error("Unexpected command.");
  });
} else {
  assert.equal(mode, undefined);
  const compiledRoot = "/fixture/engine/dist";
  const entries = [];
  const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      assert.equal(entry.isSymbolicLink(), false);
      const file = join(directory, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) entries.push([relative(compiledRoot, file), sha(readFileSync(file))]);
      else throw new Error("Unexpected compiled entry.");
    }
  };
  visit(compiledRoot);
  const compiledTree = sha(Buffer.from(JSON.stringify(entries)));
  mkdirSync(directory);
  const children = new Set();
  const launch = (childMode) => {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", fileURLToPath(import.meta.url), childMode],
      { stdio: ["pipe", "pipe", "pipe"], env: {} });
    children.add(child);
    child.once("close", () => children.delete(child));
    let errors = "";
    child.stderr.setEncoding("utf8").on("data", (part) => { errors += part; });
    const lines = createInterface({ input: child.stdout });
    const iterator = lines[Symbol.asyncIterator]();
    const read = async () => {
      let timer;
      try {
        const next = await Promise.race([iterator.next(), new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Child response timed out.")), 5_000);
          timer.unref();
        })]);
        assert.equal(next.done, false, errors || "Child exited before its response.");
        assert.equal(errors, "");
        return JSON.parse(next.value);
      } finally { clearTimeout(timer); }
    };
    const request = async (command) => { const result = read(); child.stdin.write(command + "\n"); return result; };
    return { child, read, request };
  };
  const terminate = async (child) => {
    const closed = once(child, "close", { signal: AbortSignal.timeout(5_000) });
    assert.equal(child.kill("SIGKILL"), true);
    const [code, signal] = await closed;
    assert.equal(code, null);
    assert.equal(signal, "SIGKILL");
  };
  let journal;
  try {
    const owner = launch("owner");
    const ownerReady = await owner.read();
    assert.equal(ownerReady.reserved, true);
    const self = currentProcessIdentity();
    assert.equal(processGone(ownerReady.identity, self), false);
    await terminate(owner.child);
    assert.equal(processGone(ownerReady.identity, self), true);
    journal = new SupervisorJournal(database);

    const first = launch("first");
    const second = launch("second");
    const [firstReady, secondReady] = await Promise.all([first.read(), second.read()]);
    assert.equal(firstReady.ready, true);
    assert.equal(secondReady.ready, true);
    assert.notEqual(firstReady.identity.pid, secondReady.identity.pid);
    const firstClaim = first.read();
    const secondClaim = second.read();
    const start = performance.now();
    writeFileSync(gate, "go", { flag: "wx" });
    const [a, b] = await Promise.all([firstClaim, secondClaim]);
    const elapsed = Math.round(performance.now() - start);
    assert.equal(Number(a.claimed) + Number(b.claimed), 1);
    const winner = a.claimed ? first : second;
    const loser = a.claimed ? second : first;
    const winnerIdentity = a.claimed ? firstReady.identity : secondReady.identity;
    const winnerToken = a.claimed ? tokens.first : tokens.second;
    const loserToken = a.claimed ? tokens.second : tokens.first;
    const row = journal.get(lease);
    assert.equal(row.state, "removing");
    assert.deepEqual(JSON.parse(row.recovery), winnerIdentity);
    assert.equal(row.token, winnerToken);
    assert.equal(processGone(winnerIdentity, self), false);
    assert.equal((await loser.request("claim")).result, false);
    assert.equal((await loser.request("target")).result, false);
    assert.equal((await loser.request("finish")).result, false);
    assert.equal(journal.recordRemovalTarget(lease, target, loserToken), false);
    assert.equal(journal.finish(lease, loserToken), false);

    await terminate(winner.child);
    assert.equal(processGone(winnerIdentity, self), true);
    assert.equal(journal.claimRecovery(lease, tokens.takeover), true);
    assert.equal((await loser.request("claim")).result, false);
    assert.equal((await loser.request("target")).result, false);
    assert.equal((await loser.request("finish")).result, false);
    assert.equal(journal.recordRemovalTarget(lease, target, winnerToken), false);
    assert.equal(journal.finish(lease, winnerToken), false);
    assert.equal(journal.recordRemovalTarget(lease, target, tokens.takeover), true);
    assert.equal(journal.finish(lease, tokens.takeover), true);
    const finished = journal.get(lease);
    assert.equal(finished.state, "reaped");
    assert.equal(finished.confirmed, 1);
    assert.equal(finished.container, target);
    await terminate(loser.child);
    process.stdout.write(JSON.stringify({ node: process.versions.node, compiled_tree_sha256: compiledTree,
      simultaneous_claimants: 2, successful_claims: 1, elapsed_ms: elapsed,
      loser_fenced: true, dead_winner_taken_over: true, stale_tokens_fenced: true,
      synthetic_target_recorded: true, journal_finished: true, actual_worker_created: false }) + "\n");
  } finally {
    journal?.close();
    for (const child of children) child.kill("SIGKILL");
  }
}
