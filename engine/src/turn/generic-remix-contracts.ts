import { z } from "zod";
import { HeadExpectation } from "../contracts.ts";

const version = z.literal("1.0.0");
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const trimmed = (max: number) => z.string().min(1).max(max).refine((value) => value === value.trim());

export const genericSceneCapability = "capability:generic-scene-presentation-v1";
export const genericRemixWorldCapability = "capability:generic-remix-world-v1";
export const genericRemixPlayer = "remix:player";

export const NativeRoomId = z.string().regex(/^native:[a-f0-9]{64}:room:[1-9][0-9]*$/u);
export type NativeRoomId = z.infer<typeof NativeRoomId>;

export const RemixEntityId = z.string().regex(/^remix:[A-Za-z0-9._:-]{1,180}$/u)
  .refine((id) => id !== genericRemixPlayer && id !== "remix:opening", { message: "Reserved remix entity identifier." });
export type RemixEntityId = z.infer<typeof RemixEntityId>;

export const GenericAnchorId = z.union([NativeRoomId, RemixEntityId, z.literal("checkpoint")]);
export type GenericAnchorId = z.infer<typeof GenericAnchorId>;

export const GenericLocationId = z.union([NativeRoomId, RemixEntityId, z.literal(genericRemixPlayer), z.literal("checkpoint")]);
export type GenericLocationId = z.infer<typeof GenericLocationId>;

export const GenericFactId = z.string().regex(/^fact:[A-Za-z0-9._:-]{1,180}$/u);
export const GenericCapsuleId = z.string().regex(/^capsule:[a-f0-9]{64}$/u);

const nameText = trimmed(256);
const bodyText = trimmed(2048);
const shortLabel = trimmed(128);
const factField = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/u);
const factActionField = z.string().max(128).regex(/^[a-z][a-z0-9_-]*:[A-Za-z0-9._:-]+$/u,
  "A fact field must be a namespaced identifier, such as clue:door.");

export const ScenePresentationEntry = z.strictObject({
  name: nameText.optional(),
  description: bodyText.optional(),
  notes: bodyText.optional(),
  updated_at_revision: z.int().nonnegative(),
}).refine((entry) => entry.name !== undefined || entry.description !== undefined || entry.notes !== undefined, {
  message: "Scene presentation entry must carry a name, description, or notes.",
});
export type ScenePresentationEntry = z.infer<typeof ScenePresentationEntry>;

export const GenericRemixEntity = z.discriminatedUnion("kind", [
  z.strictObject({
    id: RemixEntityId,
    kind: z.literal("item"),
    label: nameText,
    description: bodyText.optional(),
    location_id: GenericLocationId,
  }),
  z.strictObject({
    id: RemixEntityId,
    kind: z.literal("character"),
    label: nameText,
    description: bodyText.optional(),
    location_id: z.union([NativeRoomId, RemixEntityId, z.literal("checkpoint")]),
  }),
  z.strictObject({
    id: RemixEntityId,
    kind: z.literal("location"),
    label: nameText,
    description: bodyText,
    anchor_id: GenericAnchorId,
    exit_label: shortLabel,
  }),
]);
export type GenericRemixEntity = z.infer<typeof GenericRemixEntity>;

export const GenericRemixFact = z.strictObject({
  id: GenericFactId,
  subject_id: z.union([NativeRoomId, RemixEntityId, z.literal("checkpoint")]),
  field: factField,
  value: bodyText,
  visibility: z.enum(["player", "owner"]),
});
export type GenericRemixFact = z.infer<typeof GenericRemixFact>;

export const GenericOverlayRoom = z.strictObject({
  room_id: RemixEntityId,
  native_anchor_id: z.union([NativeRoomId, z.literal("checkpoint")]),
  capsule_id: GenericCapsuleId,
  native_payload_sha256: digest,
  pending: z.enum(["line", "character"]),
});
export type GenericOverlayRoom = z.infer<typeof GenericOverlayRoom>;

const SuspendedCheckpoint = z.strictObject({
  presentation: ScenePresentationEntry.optional(),
  entities: z.array(GenericRemixEntity).max(256),
  facts: z.array(GenericRemixFact).max(512),
}).refine((entry) => entry.presentation !== undefined || entry.entities.length > 0 || entry.facts.length > 0);

/**
 * Strictly additive Option B+ persistent state in `TurnImage.generic_remix`.
 * Future v2 optional fields (e.g. `native_entities`) can extend `GenericRemixState`
 * cleanly without invalidating Option B+ saves or changing digests when omitted.
 */
export const GenericRemixState = z.strictObject({
  version,
  rooms: z.record(NativeRoomId, ScenePresentationEntry)
    .refine((rooms) => Object.keys(rooms).length <= 128, { message: "Exceeded edited room presentation limit." }),
  checkpoint_presentation: ScenePresentationEntry.optional(),
  checkpoint_suspended: z.literal(true).optional(),
  suspended_checkpoints: z.array(SuspendedCheckpoint).max(128).optional(),
  last_verified_room: NativeRoomId.optional(),
  provisional_room: NativeRoomId.optional(),
  dynamic_rooms: z.array(z.int().min(1).max(65535)).max(128),
  entities: z.array(GenericRemixEntity).max(256),
  facts: z.array(GenericRemixFact).max(512),
  active_overlay_room: GenericOverlayRoom.optional(),
}).refine((state) => state.entities.length + (state.suspended_checkpoints ?? []).reduce((sum, entry) => sum + entry.entities.length, 0) <= 256 &&
  state.facts.length + (state.suspended_checkpoints ?? []).reduce((sum, entry) => sum + entry.facts.length, 0) <= 512,
{ message: "Exceeded the total generic remix entity or fact limit." });
export type GenericRemixState = z.infer<typeof GenericRemixState>;

// --- Actions exposed to model and host ---

export const ScenePresentationAction = z.strictObject({
  kind: z.literal("presentation.scene"),
  name: nameText.optional(),
  description: bodyText.optional(),
  notes: bodyText.optional(),
  clear: z.literal(true).optional(),
}).refine((value) => value.clear === true || value.name !== undefined || value.description !== undefined || value.notes !== undefined, {
  message: "Provide a trimmed scene name, description, notes, or set clear: true.",
});
export type ScenePresentationAction = z.infer<typeof ScenePresentationAction>;

export const RemixEntityAction = z.strictObject({
  kind: z.literal("remix.entity"),
  op: z.enum(["add", "update", "remove"]),
  entity_id: RemixEntityId.optional(),
  entity_kind: z.enum(["item", "character", "location"]).optional(),
  label: nameText.optional(),
  description: bodyText.optional(),
  exit_label: shortLabel.optional(),
  holder: z.enum(["room", "player"]).optional(),
}).refine((value) => {
  if (value.op === "add") {
    if (!value.entity_kind || !value.label) return false;
    if (value.entity_kind === "location" && (!value.description || value.holder !== undefined)) return false;
    if (value.entity_kind === "character" && value.holder !== undefined) return false;
    if (value.entity_kind !== "location" && value.exit_label !== undefined) return false;
    return true;
  }
  if (!value.entity_id || value.entity_kind !== undefined) return false;
  if (value.op === "remove") return value.label === undefined && value.description === undefined && value.exit_label === undefined && value.holder === undefined;
  return value.label !== undefined || value.description !== undefined || value.exit_label !== undefined || value.holder !== undefined;
}, { message: "Invalid remix.entity arguments for the selected operation." });
export type RemixEntityAction = z.infer<typeof RemixEntityAction>;

export const RemixFactAction = z.strictObject({
  kind: z.literal("remix.fact"),
  op: z.enum(["set", "remove"]),
  subject: z.union([z.literal("room"), RemixEntityId]).default("room"),
  field: factActionField,
  value: bodyText.optional(),
  visibility: z.enum(["player", "owner"]).optional(),
}).refine((value) => value.op === "remove" ? value.value === undefined && value.visibility === undefined : value.value !== undefined, {
  message: "Invalid remix.fact arguments for set or remove.",
});
export type RemixFactAction = z.infer<typeof RemixFactAction>;

export const RemixNavigateAction = z.strictObject({
  kind: z.literal("remix.navigate"),
  transition: z.enum(["enter", "move", "return", "take", "drop", "interact"]),
  target_id: RemixEntityId.optional(),
  text: bodyText.optional(),
}).refine((value) => {
  if (value.transition === "return") return value.target_id === undefined;
  if (value.transition === "interact") return value.target_id !== undefined || value.text !== undefined;
  return value.target_id !== undefined;
}, { message: "Invalid remix.navigate arguments for the selected transition." });
export type RemixNavigateAction = z.infer<typeof RemixNavigateAction>;

export const GenericRemixAction = z.union([ScenePresentationAction, RemixEntityAction, RemixFactAction, RemixNavigateAction]);
export type GenericRemixAction = z.infer<typeof GenericRemixAction>;

export const GenericRemixEvent = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("presentation.scene"),
    scope: z.enum(["native_room", "overlay_room", "checkpoint"]),
    anchor_id: GenericAnchorId,
    cleared: z.boolean().optional(),
    name: nameText.optional(),
    description: bodyText.optional(),
    notes: bodyText.optional(),
  }),
  z.strictObject({
    kind: z.literal("remix.entity"),
    op: z.enum(["add", "update", "remove"]),
    scope: z.enum(["native_room", "overlay_room", "checkpoint"]),
    anchor_id: GenericAnchorId,
    entity_id: RemixEntityId,
    entity_kind: z.enum(["item", "character", "location"]),
  }),
  z.strictObject({
    kind: z.literal("remix.fact"),
    op: z.enum(["set", "remove"]),
    scope: z.enum(["native_room", "overlay_room", "checkpoint"]),
    anchor_id: GenericAnchorId,
    subject_id: z.union([NativeRoomId, RemixEntityId, z.literal("checkpoint")]),
    field: factField,
    visibility: z.enum(["player", "owner"]).optional(),
  }),
  z.strictObject({
    kind: z.literal("remix.navigate"),
    transition: z.enum(["enter", "move", "return", "take", "drop", "interact"]),
    anchor_id: GenericAnchorId,
    target_id: RemixEntityId.optional(),
    room_id: RemixEntityId.optional(),
    capsule_id: GenericCapsuleId.optional(),
  }),
]);
export type GenericRemixEvent = z.infer<typeof GenericRemixEvent>;

export const GenericRemixContext = z.strictObject({
  location_scope: z.enum(["native_room", "overlay_room", "checkpoint"]),
  anchor_id: GenericAnchorId,
  persists_on_revisit: z.boolean(),
  limitation: z.string().min(1).max(512).optional(),
  scene_presentation: z.strictObject({
    owner: z.literal("remix"),
    name: nameText.optional(),
    description: bodyText.optional(),
    notes: bodyText.optional(),
  }).optional(),
  active_overlay_room: z.strictObject({
    room_id: RemixEntityId,
    label: nameText,
    description: bodyText,
    native_anchor_id: z.union([NativeRoomId, z.literal("checkpoint")]),
    capsule_id: GenericCapsuleId,
    native_paused: z.literal(true),
  }).optional(),
  room_entities: z.array(z.strictObject({
    id: RemixEntityId,
    kind: z.enum(["item", "character", "location"]),
    label: nameText,
    description: bodyText.optional(),
    exit_label: shortLabel.optional(),
  })).max(256),
  remix_inventory: z.array(z.strictObject({
    id: RemixEntityId,
    label: nameText,
    description: bodyText.optional(),
  })).max(256),
  room_facts: z.array(GenericRemixFact).max(512),
});
export type GenericRemixContext = z.infer<typeof GenericRemixContext>;

export const GenericRemixPlanningSnapshot = z.strictObject({
  eligible: z.boolean(),
  location_scope: z.enum(["native_room", "overlay_room", "checkpoint"]),
  anchor_id: GenericAnchorId,
  persists_on_revisit: z.boolean(),
  native_room_name: z.string().max(256).optional(),
  state: GenericRemixState.optional(),
});
export type GenericRemixPlanningSnapshot = z.infer<typeof GenericRemixPlanningSnapshot>;

export const GenericRemixDiffPreview = z.strictObject({
  action_kind: z.enum(["presentation.scene", "remix.entity", "remix.fact"]),
  location_scope: z.enum(["native_room", "overlay_room", "checkpoint"]),
  anchor_id: GenericAnchorId,
  persists_on_revisit: z.boolean(),
  native_room_name: z.string().max(256).optional(),
  prior: z.json(),
  proposed: z.json(),
});
export type GenericRemixDiffPreview = z.infer<typeof GenericRemixDiffPreview>;

export function isGenericRemixEditorAction<T extends { kind: string }>(action: T):
  action is T & (ScenePresentationAction | RemixEntityAction | RemixFactAction) {
  return action.kind === "presentation.scene" || action.kind === "remix.entity" || action.kind === "remix.fact";
}

export function isGenericRemixAction<T extends { kind: string }>(action: T): action is T & GenericRemixAction {
  return isGenericRemixEditorAction(action) || action.kind === "remix.navigate";
}

export type GenericRemixAnchorHead = Pick<z.infer<typeof HeadExpectation>, "session_id" | "branch_id" | "generation_id">;
