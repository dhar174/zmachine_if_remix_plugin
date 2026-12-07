import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const driver = fileURLToPath(new URL("./issue-101-supervisor-concurrency-smoke.mjs", import.meta.url));

test("contention harness preserves a reused scratch directory before loading the service", () => {
  const tempRoot = realpathSync(tmpdir());
  const scratch = mkdtempSync(join(tempRoot, "zirp-101-scratch-guard-"));
  assert.equal(dirname(realpathSync(scratch)), tempRoot);
  const sentinel = join(scratch, "zirp-101-concurrent-supervisor.sqlite-wal");
  try {
    writeFileSync(sentinel, "existing synthetic sentinel", { flag: "wx" });
    const run = spawnSync(process.execPath, [driver, join(scratch, "missing-package"), scratch],
      { encoding: "utf8", timeout: 5_000 });
    assert.ifError(run.error);
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /scratch directory must be empty/);
    assert.equal(run.stdout, "");
    assert.equal(readFileSync(sentinel, "utf8"), "existing synthetic sentinel");
    assert.deepEqual(readdirSync(scratch), ["zirp-101-concurrent-supervisor.sqlite-wal"]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
