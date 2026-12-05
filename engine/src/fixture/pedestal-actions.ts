import { canonicalDigest } from "../contracts.ts";
import type { Result } from "../ports.ts";
import { entityId, objects } from "../native/checkpoint.ts";
import type { ResolverOperation } from "../policy/resolver-contracts.ts";
import { pedestalRegion } from "../turn/bridge-contracts.ts";
import { failure, ok } from "../turn/contracts.ts";
import type { TurnImage } from "../turn/contracts.ts";
import { activeFact, worldView } from "../world/model.ts";
import type { OverlayAction } from "./session-contracts.ts";

export const pedestalPolicy = {
  region_id: pedestalRegion,
  native_passage_reads: [
    { domain: "topology" as const, entity_ids: [objects.player, objects.vault, objects.pedestal].map(entityId) },
    { domain: "progression" as const, entity_ids: [entityId(objects.door), "native:fixture"] },
  ],
};

export function pedestalOperation(image: TurnImage, request: string, action: OverlayAction): Result<ResolverOperation> {
  const { bridge } = image.checkpoint;
  const { world, head } = image.snapshot;
  if (bridge?.owner !== "remix" || !world) {
    return failure("CAPABILITY_MISSING", "Enter the pedestal extension before generating or transferring an entity.");
  }
  const { entities, roomOf } = worldView(world);
  const room = bridge.room_id;
  if (action.kind === "overlay.generate") {
    const { entity: proposal } = action;
    const entity = "remix:generated-" + canonicalDigest([head.generation_id, request]);
    const common = { kind: "overlay.create" as const, entity, region: pedestalRegion, label: proposal.label };
    if (proposal.kind === "character") {
      return ok({ ...common, entity_kind: "character", room, description: proposal.description });
    }
    const holder = entities.get(proposal.holder_id);
    if (!holder || holder.kind === "item" || roomOf(holder.id) !== room) {
      return failure("CAPABILITY_MISSING", "The generated item needs a known room or character as its local holder.");
    }
    return ok({ ...common, entity_kind: "item", holder: holder.id, container: false });
  }

  const item = entities.get(action.item_id);
  if (item?.kind !== "item" || roomOf(item.id) !== room) {
    return failure("CAPABILITY_MISSING", "The item is unavailable in the active pedestal extension.");
  }
  const holder = activeFact(world, item.id, "inventory:holder")?.value;
  const from = action.operation === "take" ? room : action.operation === "drop" ? world.player : holder;
  const to = action.operation === "drop" ? room : world.player;
  if (!from || holder !== from || from === to) {
    return failure("NEEDS_CLARIFICATION", "The item is not available for this transfer from its current holder.");
  }
  return ok({ kind: "inventory.transfer", item: item.id, from, to });
}
