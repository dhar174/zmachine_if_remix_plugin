import assert from "node:assert/strict";
import { test } from "node:test";
import { createSmokePhaseTracker } from "./issue-101-smoke-phase.mjs";

test("keeps successful phase results and gives the native failure an exact phase and cause", async () => {
  const tracker = createSmokePhaseTracker();
  const failure = new Error("synthetic deadline elapsed");
  let output;
  await assert.rejects(async () => {
    output = await tracker.run("preflight", () => ({ ready: true }));
    await tracker.run("native_bootstrap", async () => { throw failure; });
    await tracker.run("native_commit", () => assert.fail("must not run after failed bootstrap"));
  }, (error) => error.message === "Supervisor smoke phase failed: native_bootstrap" && error.cause === failure);
  assert.deepEqual(output, { ready: true });
  const receipt = tracker.receipt();
  assert.deepEqual(receipt.map(({ phase, outcome }) => [phase, outcome]), [
    ["preflight", "passed"], ["native_bootstrap", "failed"],
  ]);
  assert.ok(receipt.every(({ elapsed_ms }) => Number.isInteger(elapsed_ms) && elapsed_ms >= 0));
  assert.doesNotMatch(JSON.stringify(receipt), /deadline|ready/);
  receipt[0].outcome = "failed";
  assert.equal(tracker.receipt()[0].outcome, "passed");
});

test("records a synchronous driver failure instead of emitting an apparent pass", async () => {
  const tracker = createSmokePhaseTracker();
  await assert.rejects(tracker.run("concurrency", () => { throw new Error("synthetic invalid result"); }), /concurrency/);
  assert.deepEqual(tracker.receipt().map(({ phase, outcome }) => [phase, outcome]), [["concurrency", "failed"]]);
});
