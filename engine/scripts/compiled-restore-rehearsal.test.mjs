import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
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

test("supervised rehearsal stops if the compiled fixture cannot start that profile", async () => {
  await withScratch(async (scratch) => {
    assert.equal(existsSync(join(root, "engine/native-worker-image.json")), false);
    const ready = () => assert.fail("The service started without the supervised worker image pin.");
    await assert.rejects(runCompiledRestore(root, scratch, ready, { supervisedNative: true }),
      /Compiled fixture exited before readiness/u);
  });
});
