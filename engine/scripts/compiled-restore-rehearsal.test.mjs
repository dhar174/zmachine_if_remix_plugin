import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { runCompiledRestore } from "./compiled-restore-rehearsal.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

async function withScratch(run) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "zirp-32-compiled-test-")));
  assert.equal(dirname(scratch), realpathSync(tmpdir()));
  assert.ok(basename(scratch).startsWith("zirp-32-compiled-test-"));
  try {
    await run(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  assert.equal(existsSync(scratch), false);
}

test("compiled fixture uses separate browser approval and restores a character prompt", async () => {
  await withScratch(async (scratch) => {
    const result = await runCompiledRestore(root, scratch);
    assert.equal(result.save_and_restore, "passed");
    assert.equal(result.browser_approval, "passed");
    assert.equal(result.character_replay, "passed");
    assert.equal(result.stale_head_denied, true);
    assert.equal(Object.hasOwn(result, "native_relocation"), false);
    assert.equal(Object.hasOwn(result, "supervision"), false);
  });
});

test("compiled fixture and identity listeners close after a staged failure", async () => {
  await withScratch(async (scratch) => {
    await assert.rejects(runCompiledRestore(root, scratch, () => { throw new Error("intentional-startup-failure"); }),
      /intentional-startup-failure/u);
  });
});

test("supervised rehearsal forwards the opt-in and stops when startup exits", async () => {
  await withScratch(async (root) => {
    const stage = join(root, "test-service");
    const scratch = join(root, "scratch");
    mkdirSync(scratch);
    const entrypoint = join(stage, "engine/dist/mcp/start.js");
    mkdirSync(dirname(entrypoint), { recursive: true });
    writeFileSync(entrypoint, "process.exit(78);\n", { flag: "wx" });
    const ready = () => assert.fail("The staged service exited before readiness.");
    await assert.rejects(runCompiledRestore(stage, scratch, ready, { supervisedNative: true }),
      /Compiled fixture exited before readiness/u);
    const config = JSON.parse(readFileSync(join(scratch, "compiled-fixture.json"), "utf8"));
    assert.equal(config.native_worker_supervision, "docker-linux-v1");
  });
});

test("supervised rehearsal preserves a populated scratch directory", async () => {
  await withScratch(async (scratch) => {
    const config = join(scratch, "compiled-fixture.json");
    writeFileSync(config, "existing test data", { flag: "wx" });
    await assert.rejects(runCompiledRestore(root, scratch, undefined, { supervisedNative: true }),
      /Use an empty scratch directory/u);
    assert.equal(readFileSync(config, "utf8"), "existing test data");
  });
});
