import assert from "node:assert/strict";
import { getActiveResourcesInfo } from "node:process";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { OwnerId } from "../src/contracts.ts";
import { createNativeFixtureExecutor, openNativeFixture } from "../src/native/executor.ts";
import { take } from "./turn-fixture.ts";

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
