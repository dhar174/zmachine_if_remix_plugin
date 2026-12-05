import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getActiveResourcesInfo } from "node:process";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { OwnerId } from "../src/contracts.ts";
import { createNativeFixtureExecutor, nativeWorkerOptions, openNativeFixture } from "../src/native/executor.ts";
import { take } from "./turn-fixture.ts";

void test("native worker launch grants fixture reads and omits broader process permissions", () => {
  const worker = fileURLToPath(new URL("../src/native/worker.ts", import.meta.url));
  const fixture = fileURLToPath(new URL("../../tests/fixtures/zmachine/fixture.z5", import.meta.url));
  const other = join(tmpdir(), "zirp-unlisted-worker-path");
  const script = `const has = (scope, ref) => process.permission.has(scope, ref);
    console.log(JSON.stringify({ worker: has("fs.read", ${JSON.stringify(worker)}),
      fixture: has("fs.read", ${JSON.stringify(fixture)}), unlisted: has("fs.read", ${JSON.stringify(other)}),
      write: has("fs.write", ${JSON.stringify(other)}), child: has("child") }));`;
  const probe = spawnSync(process.execPath, [...nativeWorkerOptions, "--eval", script], { encoding: "utf8", env: {} });
  assert.ifError(probe.error);
  assert.equal(probe.status, 0, probe.stderr);
  assert.equal(probe.stderr, "");
  assert.deepEqual(JSON.parse(probe.stdout), { worker: true, fixture: true, unlisted: false, write: false, child: false });
});

void test("aborted native recreation leaves its image unchanged and a fresh recreation succeeds", async () => {
  const image = take(await openNativeFixture(OwnerId.parse("owner:fixture")));
  const before = structuredClone(image);
  const executor = createNativeFixtureExecutor();
  if (!executor.recreateNative) assert.fail("Native recreation is unavailable.");
  await nextTurn();
  const activeProcesses = () => getActiveResourcesInfo().filter((type) => type === "ProcessWrap").length;
  const beforeProcesses = activeProcesses();

  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  const rejected = await executor.recreateNative(image, alreadyAborted.signal);
  assert.ok(!rejected.ok);
  assert.equal(rejected.error.status, "ABORTED");
  assert.equal(rejected.error.retry, "same_request");
  assert.deepEqual(image, before);
  assert.equal(activeProcesses(), beforeProcesses);

  const cancelling = new AbortController();
  const pending = executor.recreateNative(image, cancelling.signal);
  assert.equal(activeProcesses(), beforeProcesses + 1);
  cancelling.abort();
  const interrupted = await pending;
  assert.ok(!interrupted.ok);
  assert.equal(interrupted.error.status, "ABORTED");
  assert.equal(interrupted.error.retry, "same_request");
  assert.deepEqual(image, before);
  await nextTurn();
  assert.ok(activeProcesses() <= beforeProcesses);

  take(await executor.recreateNative(image, AbortSignal.timeout(5_000)));
  assert.deepEqual(image, before);
  await nextTurn();
  assert.ok(activeProcesses() <= beforeProcesses);
});
