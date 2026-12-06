// Verify the journal's process-liveness fence with owned disposable child processes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { SupervisorJournal, currentProcessIdentity, processGone } from "../engine/dist/native/supervisor-journal.js";

const path = "/tmp/zirp-101-process-supervisor.sqlite";
const lease = "4".repeat(32);
const digest = "5".repeat(64);
const image = "sha256:" + "6".repeat(64);
const formerToken = "7".repeat(32);
const nextToken = "8".repeat(32);
const mode = process.argv[2];

if (mode === "owner" || mode === "claimant") {
  const journal = new SupervisorJournal(path);
  const result = mode === "owner" ? journal.reserve(lease, digest, digest, image) : journal.claimRecovery(lease, formerToken);
  process.stdout.write(JSON.stringify({ result, identity: currentProcessIdentity() }) + "\n");
  process.stdin.resume();
} else {
  const children = new Set();
  const launch = async (childMode) => {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", fileURLToPath(import.meta.url), childMode],
      { stdio: ["pipe", "pipe", "pipe"], env: {} });
    children.add(child);
    child.once("close", () => children.delete(child));
    let errors = "";
    child.stderr.setEncoding("utf8").on("data", (part) => { errors += part; });
    const lines = createInterface({ input: child.stdout });
    const [line] = await once(lines, "line", { signal: AbortSignal.timeout(5_000) });
    assert.equal(errors, "");
    return { child, identity: JSON.parse(line).identity, result: JSON.parse(line).result };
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
    const self = currentProcessIdentity();
    assert.equal(processGone(self, self), false);
    assert.equal(processGone({ ...self, namespace: "pid:[unrelated]" }, self), false);
    const owner = await launch("owner");
    assert.equal(owner.result, true);
    journal = new SupervisorJournal(path);
    assert.equal(processGone(owner.identity, self), false);
    assert.equal(journal.claimRecovery(lease, nextToken), false);
    await terminate(owner.child);
    assert.equal(processGone(owner.identity, self), true);
    const claimant = await launch("claimant");
    assert.equal(claimant.result, true);
    assert.equal(journal.claimRecovery(lease, nextToken), false);
    await terminate(claimant.child);
    assert.equal(processGone(claimant.identity, self), true);
    assert.equal(journal.claimRecovery(lease, nextToken), true);
    assert.equal(journal.finish(lease, formerToken), false);
    assert.equal(journal.finish(lease, nextToken), true);
    assert.equal(journal.get(lease)?.state, "reaped");
    process.stdout.write(JSON.stringify({ live_owner_fenced: true, dead_owner_recovered: true,
      live_claimant_fenced: true, dead_claimant_replaced: true, stale_token_rejected: true }) + "\n");
  } finally {
    journal?.close();
    for (const child of children) child.kill("SIGKILL");
  }
}
