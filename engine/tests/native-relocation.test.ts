import assert from "node:assert/strict";
import { test } from "node:test";
import { OwnerId } from "../src/contracts.ts";
import { capture, checkpointView, nativeIdentity, nativePayload, nativeStory, objects, openStory, priorInspectionAdapter,
  priorRelocationAdapter, priorSupervisorAdapter, priorWorkerTransportAdapter, send, storyBytes, validateCheckpoint } from "../src/native/checkpoint.ts";
import { createNativeFixtureExecutor, openNativeFixture } from "../src/native/executor.ts";
import { nativeEntities } from "../src/native/profiles.ts";
import { applyRelocation, brassKeyRelocation, nativeInventoryMatches, nativeInventoryTransitionConsistent, observeRelocation, relocationCoverage } from "../src/native/relocation.ts";
import { take } from "./turn-fixture.ts";

const heldKey = () => {
  const vm = openStory(storyBytes());
  vm.start();
  send(vm, { kind: "line", text: "seed 42" });
  send(vm, { kind: "line", text: "take brass key" });
  return vm;
};

void test("#29 observes runtime relocation and rejects a parser drop with extra effects", () => {
  const adapter = heldKey();
  const before = capture(adapter);
  const parser = heldKey();
  send(parser, { kind: "line", text: "drop brass key" });
  const parserDrop = capture(parser);
  assert.equal(checkpointView(parserDrop).holder, 27);
  assert.equal(nativeInventoryTransitionConsistent(before, parserDrop), true);
  const extra = observeRelocation(before, parserDrop, brassKeyRelocation);
  assert.equal(extra.ok, false);
  if (!extra.ok) assert.equal(extra.error.status, "VALIDATION_FAILED");
  applyRelocation(adapter.__g1bInternals().vm, before, brassKeyRelocation);
  const after = capture(adapter);
  const observed = take(observeRelocation(before, after, brassKeyRelocation));
  assert.equal(observed.time_cost, 0);
  assert.deepEqual(checkpointView(after), { ...checkpointView(before), holder: 27 });
});

void test("#29 requires agreement between a key parent and both container lists", () => {
  assert.equal(nativeInventoryMatches(21, new Map([[21, [30]], [27, [21, 31]]])), true);
  assert.equal(nativeInventoryMatches(21, new Map([[21, []], [27, [21, 31]]])), false);
  assert.equal(nativeInventoryMatches(21, new Map([[21, [30]], [27, [21, 30, 31]]])), false);
});

void test("#29 rejects an unsupported key holder at the codec-valid restore boundary", async () => {
  const owner = OwnerId.parse("owner:native-relocation");
  const image = take(await openNativeFixture(owner));
  const adapter = openStory(storyBytes());
  adapter.start();
  send(adapter, { kind: "line", text: "seed 42" });
  const vm = adapter.__g1bInternals().vm as ReturnType<typeof adapter.__g1bInternals>["vm"] & { remove_obj(item: number): void };
  vm.remove_obj(objects.key);
  const checkpoint = capture(adapter);
  validateCheckpoint(checkpoint);
  assert.equal(checkpointView(checkpoint).holder, 0);
  const unsupported = {
    ...image, native: { ...nativePayload.parse(image.native), checkpoint },
    snapshot: { ...image.snapshot, entities: [...image.snapshot.entities.filter(({ origin }) => origin === "remix"),
      ...nativeEntities(nativeStory, checkpoint)] },
  };
  assert.equal(createNativeFixtureExecutor().verifyRestore(image).ok, true);
  assert.equal(createNativeFixtureExecutor().verifyRestore(unsupported).ok, false);
});

void test("#29 fails closed at mismatched builds and character input", async () => {
  const image = take(await openNativeFixture(OwnerId.parse("owner:native-relocation")));
  const adapter = heldKey();
  const native = { ...nativePayload.parse(image.native), checkpoint: capture(adapter) };
  assert.equal(relocationCoverage({ ...image, native }, brassKeyRelocation).ok, true);
  for (const adapterBuild of [priorWorkerTransportAdapter, priorSupervisorAdapter]) {
    const priorTransport = { ...image, native, checkpoint: { ...image.checkpoint, adapter_build: adapterBuild } };
    assert.equal(relocationCoverage(priorTransport, brassKeyRelocation, "history").ok, true);
  }
  for (const mismatch of [
    { story_sha256: "f".repeat(64) },
    { runtime_build: "f".repeat(64) },
    { adapter_build: "f".repeat(64) },
    { adapter_build: priorInspectionAdapter },
    { adapter_build: priorRelocationAdapter },
    { adapter_build: priorWorkerTransportAdapter },
    { adapter_build: priorSupervisorAdapter },
    { checkpoint_format: "format:other" },
  ]) {
    const denied = relocationCoverage({ ...image, native, checkpoint: { ...image.checkpoint, ...mismatch } }, brassKeyRelocation);
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.error.status, "CAPABILITY_MISSING");
  }
  assert.equal(image.checkpoint.adapter_build, nativeIdentity().adapter_build);
  send(adapter, { kind: "line", text: "menu" });
  const character = capture(adapter);
  assert.equal(checkpointView(character).pending.kind, "character");
  assert.equal(relocationCoverage({ ...image, native: { ...native, checkpoint: character } }, brassKeyRelocation).ok, false);

  const executor = createNativeFixtureExecutor();
  for (const adapterBuild of [priorInspectionAdapter, priorSupervisorAdapter]) {
    const previous = { ...image, checkpoint: { ...image.checkpoint, adapter_build: adapterBuild } };
    assert.equal(executor.verifyRestore(previous).ok, true);
    assert.equal((await executor.recreateNative?.(previous, AbortSignal.timeout(5_000)))?.ok, true);
  }
});
