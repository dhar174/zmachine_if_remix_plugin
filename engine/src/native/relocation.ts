import { z } from "zod";
import { canonicalDigest } from "../contracts.ts";
import type { Json } from "../contracts.ts";
import { ResolverSnapshot } from "../policy/resolver-contracts.ts";
import type { EffectRef, EntityProjection } from "../policy/resolver-contracts.ts";
import { failure, ok } from "../turn/contracts.ts";
import type { TurnImage } from "../turn/contracts.ts";
import { checkpointView, entityId, nativeIdentity, nativePayload, nativeStory, objects, priorRelocationAdapter,
  priorSupervisorAdapter, priorWorkerTransportAdapter, storyBytes, validateCheckpoint } from "./checkpoint.ts";
import { relocationCapability } from "./relocation-contract.ts";
import type { NativeRelocation } from "./relocation-contract.ts";

const { key, player, chamber, door } = objects;
const inventoryHolders = [player, chamber, objects.gallery, objects.vault];
const umemChunk = Buffer.from("UMem");
let pinnedObjectTable: number | undefined;
const objectId = (number: number) => `native:${nativeStory}:${number}`;
export const brassKeyRelocation: NativeRelocation = {
  kind: "native.relocate", item_id: objectId(key), destination_id: objectId(chamber),
};
const missing = () => failure("CAPABILITY_MISSING", "This fixture supports moving the held brass key to the Probe Chamber floor at its line prompt.");
const invalid = () => failure("VALIDATION_FAILED", "The native relocation changed state outside its verified footprint.");
const envelope = z.looseObject({
  integrity: z.json(),
  payload: z.looseObject({ quetzalB64: z.string() }),
});

function decode(checkpoint: Json) {
  validateCheckpoint(checkpoint, nativeStory);
  const value = envelope.parse(checkpoint);
  const quetzal = Buffer.from(value.payload.quetzalB64, "base64");
  // validateCheckpoint has already checked chunk bounds and the unique UMem.
  let offset = 12;
  while (!quetzal.subarray(offset, offset + 4).equals(umemChunk)) {
    const length = quetzal.readUInt32BE(offset + 4);
    offset += 8 + length + length % 2;
  }
  const memory = offset + 8;
  const length = quetzal.readUInt32BE(offset + 4);
  const objectTable = pinnedObjectTable ??= storyBytes().readUInt16BE(10);
  const table = memory + objectTable + 126;
  if (quetzal.readUInt16BE(memory + 10) !== objectTable || objectTable + 126 + objects.pedestal * 14 > length) {
    throw new Error("The native object table is outside its verified memory region.");
  }
  const link = (object: number, field: "parent" | "sibling" | "child") =>
    table + (object - 1) * 14 + ({ parent: 6, sibling: 8, child: 10 })[field];
  const withoutQuetzal = { ...value, integrity: null, payload: { ...value.payload, quetzalB64: null } };
  return { quetzal, link, withoutQuetzal };
}

function children(native: ReturnType<typeof decode>, parent: number): number[] | undefined {
  const { quetzal, link } = native;
  const value = (object: number, field: Parameters<typeof link>[1]) => quetzal.readUInt16BE(link(object, field));
  const seen = new Set<number>();
  for (let object = value(parent, "child"); object !== 0; object = value(object, "sibling")) {
    if (object > objects.pedestal || seen.has(object) || value(object, "parent") !== parent) return;
    seen.add(object);
  }
  return [...seen];
}

export function nativeInventoryMatches(holder: number, contents: ReadonlyMap<number, readonly number[]>) {
  return contents.has(holder) && [...contents].every(([container, entries]) =>
    entries.includes(key) === (container === holder));
}

function inventoryMembership(checkpoint: Json, native = decode(checkpoint)) {
  const contents = new Map<number, number[]>();
  const { holder } = checkpointView(checkpoint);
  for (const container of inventoryHolders) {
    const entries = children(native, container);
    if (!entries) return;
    contents.set(container, entries);
  }
  if (nativeInventoryMatches(holder, contents)) return { holder, contents };
}

export function nativeInventoryConsistent(checkpoint: Json): boolean {
  try { return inventoryMembership(checkpoint) !== undefined; }
  catch { return false; }
}

export function nativeInventoryTransitionConsistent(before: Json, after: Json): boolean {
  try {
    const prior = inventoryMembership(before);
    const current = inventoryMembership(after);
    if (!prior || !current) return false;
    if (prior.holder === current.holder) return true;
    return [...prior.contents].every(([holder, entries]) => {
      const actual = current.contents.get(holder);
      return actual && canonicalDigest(entries.filter((entry) => entry !== key)) ===
        canonicalDigest(actual.filter((entry) => entry !== key));
    });
  } catch { return false; }
}

function eligibility(checkpoint: Json, operation: NativeRelocation) {
  if (operation.item_id !== brassKeyRelocation.item_id || operation.destination_id !== brassKeyRelocation.destination_id) return missing();
  try {
    const native = decode(checkpoint);
    const { quetzal, link } = native;
    const value = (object: number, field: Parameters<typeof link>[1]) => quetzal.readUInt16BE(link(object, field));
    const before = checkpointView(checkpoint);
    if (before.pending.kind !== "line" || before.room !== chamber || before.holder !== player || !before.moved ||
        !before.locked || before.open || value(chamber, "parent") !== 0 || value(player, "child") !== key ||
        value(key, "child") !== 0 || value(key, "sibling") !== 0) return missing();
    const inventory = inventoryMembership(checkpoint, native);
    if (!inventory) return invalid();
    const floor = inventory.contents.get(chamber);
    return floor?.includes(player) ? ok({ floorHead: floor[0]! }) : missing();
  } catch { return invalid(); }
}

type RelocationEvidence = "current" | "history";

export function relocationCoverage(image: TurnImage, operation: NativeRelocation, evidence: RelocationEvidence = "current") {
  const { checkpoint } = image;
  const current = nativeIdentity();
  const eligibleAdapter = checkpoint.adapter_build === current.adapter_build ||
    evidence === "history" && (checkpoint.adapter_build === priorRelocationAdapter || checkpoint.adapter_build === priorWorkerTransportAdapter ||
      checkpoint.adapter_build === priorSupervisorAdapter);
  if (checkpoint.story_sha256 !== nativeStory || checkpoint.runtime_build !== current.runtime_build ||
      !eligibleAdapter || checkpoint.checkpoint_format !== current.checkpoint_format ||
      checkpoint.native_state.pending_input.kind !== "line" || checkpoint.bridge?.owner === "remix") return missing();
  return eligibility(nativePayload.parse(image.native).checkpoint, operation);
}

export function applyRelocation(vm: { insert_obj(item: number, destination: number): void }, checkpoint: Json, operation: NativeRelocation) {
  if (!eligibility(checkpoint, operation).ok) throw new Error("Unsupported native relocation.");
  vm.insert_obj(key, chamber);
}

const holderWrite: EffectRef = { entity_id: entityId(key), field: "inventory:holder", change: "write" };
export const relocationPreconditions = [
  { name: "chamber", entity_id: entityId(player), field: "topology:location", equals: chamber },
  { name: "held_key", entity_id: entityId(key), field: "inventory:holder", equals: player },
  { name: "already_taken", entity_id: entityId(key), field: "progression:key-moved", equals: true },
  { name: "locked_gate", entity_id: entityId(door), field: "progression:locked", equals: true },
  { name: "closed_gate", entity_id: entityId(door), field: "progression:open", equals: false },
];
export const inventoryContentsEffects = (from: number, to: number): EffectRef[] =>
  [from, to].map((holder) => ({ entity_id: entityId(holder), field: "inventory:contents", change: "write" }));
export const relocationEffects = [holderWrite, ...inventoryContentsEffects(player, chamber)];

export function nativeInventoryPlanningEntities(entities: EntityProjection[], checkpoint: Json, effects: EffectRef[]) {
  const holders = inventoryHolders.filter((holder) =>
    effects.some(({ entity_id, field }) => entity_id === entityId(holder) && field === "inventory:contents"));
  if (holders.length === 0) return ok(entities);
  try {
    const inventory = inventoryMembership(checkpoint);
    if (!inventory) return invalid();
    const projected = new Map(entities.map((entity) => [entity.id, entity]));
    for (const holder of holders) {
      const members = inventory.contents.get(holder)!;
      const id = entityId(holder);
      const evidence_id = "evidence:z5-fixture";
      const base = projected.get(id) ?? { id, origin: "native" as const, existence: "present" as const,
        region_ids: null, evidence_id, takeover_surfaces: null, surfaces: [] };
      projected.set(id, { ...base, surfaces: [...base.surfaces, {
        field: "inventory:contents", owner: "native", domain: "inventory", risk: "consequential",
        direct_assignment: false, coverage: "complete", dependencies: [],
        fact: { state: "present", value: members.filter((member) => member === key || member === objects.red || member === objects.blue)
          .map(objectId), evidence_id },
      }] });
    }
    return ok([...projected.values()]);
  } catch { return invalid(); }
}

export const relocationDeclaredEffects: EffectRef[] = [...relocationEffects,
  ...relocationPreconditions.map(({ entity_id, field }) => ({ entity_id, field, change: "read" as const }))];

export function projectRelocation(image: TurnImage, operation: NativeRelocation, evidence: RelocationEvidence = "current") {
  const scope = relocationCoverage(image, operation, evidence);
  if (!scope.ok) return scope;
  const identity = { ...nativeIdentity(nativeStory), adapter_build: image.checkpoint.adapter_build };
  const pending = image.checkpoint.native_state.pending_input;
  const capability = { id: relocationCapability, operation: operation.kind, boundary: pending,
    preconditions: relocationPreconditions.map(({ name }) => name), effects: relocationEffects,
    coverage: "supported", evidence: ["evidence:seeded-z5-brass-key-relocation"], recovery: "checkpoint" };
  return ok(ResolverSnapshot.shape.native.unwrap().parse({ identity, pending,
    manifest: { version: "1.0.0", ...identity, capabilities: [capability] },
    bindings: [{ capability_id: capability.id, operation_digest: canonicalDigest(operation),
      preconditions: relocationPreconditions, suppressed_surfaces: [] }],
  }));
}

export function observeRelocation(before: Json, after: Json, operation: NativeRelocation) {
  const state = eligibility(before, operation);
  if (!state.ok) return state;
  try {
    const original = decode(before);
    const observed = decode(after);
    const expected = original.quetzal;
    // This copy is only an independent postcondition. The worker mutates live
    // state through insert_obj and the coordinator never restores these bytes.
    expected.writeUInt16BE(0, original.link(player, "child"));
    expected.writeUInt16BE(key, original.link(chamber, "child"));
    expected.writeUInt16BE(chamber, original.link(key, "parent"));
    expected.writeUInt16BE(state.value.floorHead, original.link(key, "sibling"));
    if (!expected.equals(observed.quetzal) ||
        canonicalDigest(original.withoutQuetzal) !== canonicalDigest(observed.withoutQuetzal) ||
        checkpointView(after).holder !== chamber) return invalid();
    return ok({
      effects: relocationEffects, time_cost: 0, outcome: "success" as const, output: [],
      facts: ["The brass key moved from the player's possession to the Probe Chamber floor."],
      events: [{ kind: "native_relocation", item_id: operation.item_id,
        from_id: objectId(player), to_id: operation.destination_id }],
    });
  } catch { return invalid(); }
}
