import { z } from "zod";
import { canonicalDigest } from "../contracts.ts";
import type { Json } from "../contracts.ts";
import type { EffectRef } from "../policy/resolver-contracts.ts";
import { failure, ok } from "../turn/contracts.ts";
import type { TurnImage } from "../turn/contracts.ts";
import { checkpointView, entityId, nativeIdentity, nativePayload, nativeStory, objects, validateCheckpoint } from "./checkpoint.ts";
import type { NativeRelocation } from "./relocation-contract.ts";

const { key, player, chamber, door } = objects;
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
  while (quetzal.toString("ascii", offset, offset + 4) !== "UMem") {
    const length = quetzal.readUInt32BE(offset + 4);
    offset += 8 + length + length % 2;
  }
  const memory = offset + 8;
  const table = memory + quetzal.readUInt16BE(memory + 10) + 126;
  const link = (object: number, field: "parent" | "sibling" | "child") =>
    table + (object - 1) * 14 + ({ parent: 6, sibling: 8, child: 10 })[field];
  const withoutQuetzal = { ...value, integrity: null, payload: { ...value.payload, quetzalB64: null } };
  return { quetzal, link, withoutQuetzal };
}

function eligibility(checkpoint: Json, operation: NativeRelocation) {
  if (operation.item_id !== brassKeyRelocation.item_id || operation.destination_id !== brassKeyRelocation.destination_id) return missing();
  try {
    const { quetzal, link } = decode(checkpoint);
    const value = (object: number, field: Parameters<typeof link>[1]) => quetzal.readUInt16BE(link(object, field));
    const before = checkpointView(checkpoint);
    if (before.pending.kind !== "line" || before.room !== chamber || before.holder !== player || !before.moved ||
        !before.locked || before.open || value(chamber, "parent") !== 0 || value(player, "child") !== key ||
        value(key, "child") !== 0 || value(key, "sibling") !== 0) return missing();
    const seen = new Set<number>();
    for (let object = value(chamber, "child"); object !== 0; object = value(object, "sibling")) {
      if (object > objects.pedestal || seen.has(object) || value(object, "parent") !== chamber) return missing();
      seen.add(object);
    }
    return seen.has(player) ? ok({ before, floorHead: value(chamber, "child") }) : missing();
  } catch { return invalid(); }
}

export function relocationCoverage(image: TurnImage, operation: NativeRelocation) {
  const { checkpoint } = image;
  const current = nativeIdentity();
  if (checkpoint.story_sha256 !== nativeStory || checkpoint.runtime_build !== current.runtime_build ||
      checkpoint.adapter_build !== current.adapter_build || checkpoint.checkpoint_format !== current.checkpoint_format ||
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
export const relocationEffects = [holderWrite];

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
