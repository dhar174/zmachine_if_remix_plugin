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
export const GenericSpeechId = z.string().regex(/^speech:[A-Za-z0-9._:-]{1,180}$/u);
export const GenericBeliefId = z.string().regex(/^belief:[A-Za-z0-9._:-]{1,180}$/u);
export const GenericOfferId = z.string().regex(/^offer:[A-Za-z0-9._:-]{1,180}$/u);
export const GenericRuleId = z.string().regex(/^behavior:[A-Za-z0-9._:-]{1,180}$/u);
export const GenericTopicId = z.string().regex(/^topic:[A-Za-z0-9._:-]{1,180}$/u);
export const GenericEventRef = z.string().regex(/^(?:event|world-event|request):[A-Za-z0-9._:-]{1,180}$/u);
export const NativeEntityRef = z.string().regex(/^native:[A-Za-z0-9._:-]{1,180}$/u);
export const GenericActorId = z.union([RemixEntityId, z.literal(genericRemixPlayer)]);
export type GenericActorId = z.infer<typeof GenericActorId>;
export const GenericTargetId = z.union([RemixEntityId, NativeEntityRef]);
export type GenericTargetId = z.infer<typeof GenericTargetId>;

export const genericRemixLimits = Object.freeze({
  speechLog: 256,
  beliefs: 256,
  relationships: 128,
  offers: 64,
  rules: 32,
  maxProposedEffects: 8,
  maxDerivedEffects: 32,
  ruleDepth: 8,
  ruleEvaluations: 128,
});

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

const genericRemixFactFields = {
  id: GenericFactId,
  subject_id: z.union([NativeRoomId, RemixEntityId, z.literal("checkpoint")]),
  field: factField,
  value: bodyText,
};
export const GenericRemixFact = z.strictObject({
  ...genericRemixFactFields,
  visibility: z.enum(["player", "owner"]),
});
export type GenericRemixFact = z.infer<typeof GenericRemixFact>;

export const PlayerVisibleFact = z.strictObject({
  ...genericRemixFactFields,
  visibility: z.literal("player"),
});
export type PlayerVisibleFact = z.infer<typeof PlayerVisibleFact>;

export const GenericOverlayRoom = z.strictObject({
  room_id: RemixEntityId,
  native_anchor_id: z.union([NativeRoomId, z.literal("checkpoint")]),
  capsule_id: GenericCapsuleId,
  native_payload_sha256: digest,
  pending: z.enum(["line", "character"]),
});
export type GenericOverlayRoom = z.infer<typeof GenericOverlayRoom>;

export const GenericSpeechRecord = z.strictObject({
  id: GenericSpeechId,
  revision: z.int().nonnegative(),
  anchor_id: GenericAnchorId,
  speaker_id: GenericActorId,
  addressee_id: GenericActorId.optional(),
  text: bodyText,
  witness_ids: z.array(GenericActorId).min(1).max(64),
  topic: GenericTopicId.optional(),
});
export type GenericSpeechRecord = z.infer<typeof GenericSpeechRecord>;

const genericBeliefFields = {
  id: GenericBeliefId,
  actor_id: GenericActorId,
  topic: GenericTopicId,
  summary: bodyText,
  source_event_id: GenericEventRef,
  from_revision: z.int().nonnegative(),
  confidence: z.enum(["certain", "rumor", "uncertain"]).optional(),
};
export const GenericBelief = z.strictObject({
  ...genericBeliefFields,
  visibility: z.enum(["player", "owner"]),
});
export type GenericBelief = z.infer<typeof GenericBelief>;

export const PlayerVisibleBelief = z.strictObject({
  ...genericBeliefFields,
  visibility: z.literal("player"),
});
export type PlayerVisibleBelief = z.infer<typeof PlayerVisibleBelief>;

export const OwnerOnlyBelief = z.strictObject({
  ...genericBeliefFields,
  visibility: z.literal("owner"),
});
export type OwnerOnlyBelief = z.infer<typeof OwnerOnlyBelief>;

export const GenericRelationshipStance = z.enum(["hostile", "wary", "neutral", "friendly", "allied"]);
export type GenericRelationshipStance = z.infer<typeof GenericRelationshipStance>;

export const GenericRelationship = z.strictObject({
  actor_id: GenericActorId,
  target_id: GenericActorId,
  stance: GenericRelationshipStance,
  note: bodyText.optional(),
  updated_at_revision: z.int().nonnegative(),
}).refine((rel) => rel.actor_id !== rel.target_id, {
  message: "A relationship actor_id and target_id must be distinct.",
});
export type GenericRelationship = z.infer<typeof GenericRelationship>;

export const GenericOffer = z.strictObject({
  id: GenericOfferId,
  anchor_id: GenericAnchorId,
  giver_id: GenericActorId,
  recipient_id: GenericActorId,
  item_id: RemixEntityId.optional(),
  requested_item_id: RemixEntityId.optional(),
  description: bodyText,
  status: z.enum(["open", "accepted", "declined", "withdrawn"]),
  created_at_revision: z.int().nonnegative(),
  resolved_at_revision: z.int().nonnegative().optional(),
}).refine((offer) => offer.giver_id !== offer.recipient_id, {
  message: "An offer giver_id and recipient_id must be distinct.",
}).refine((offer) => offer.status === "open"
  ? offer.resolved_at_revision === undefined
  : offer.resolved_at_revision !== undefined && offer.resolved_at_revision >= offer.created_at_revision, {
  message: "Open offers must omit resolved_at_revision; resolved offers must set resolved_at_revision >= created_at_revision.",
});
export type GenericOffer = z.infer<typeof GenericOffer>;

export const GenericInteractVerb = z.enum([
  "examine", "use", "give", "talk", "offer.accept", "offer.decline", "feature",
]);
export type GenericInteractVerb = z.infer<typeof GenericInteractVerb>;

export const GenericRuleCondition = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("speech.contains"), text: shortLabel }),
  z.strictObject({ kind: z.literal("speech.topic"), topic: GenericTopicId }),
  z.strictObject({ kind: z.enum(["belief.known", "belief.unknown"]), actor_id: GenericActorId, topic: GenericTopicId }),
  z.strictObject({ kind: z.literal("item.held"), holder_id: GenericActorId, item_id: RemixEntityId }),
  z.strictObject({
    kind: z.literal("fact.equals"),
    subject_id: z.union([RemixEntityId, z.literal("current_anchor")]),
    field: factActionField,
    value: bodyText,
  }),
  z.strictObject({
    kind: z.literal("relationship.is"),
    actor_id: GenericActorId,
    target_id: GenericActorId,
    stance: GenericRelationshipStance,
  }),
]);
export type GenericRuleCondition = z.infer<typeof GenericRuleCondition>;

/** Strictly remix-owned state effects shared by declarative rules and bounded Hybrid Play proposals. */
export const GenericRuleEffect = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("fact.set"),
    subject_id: RemixEntityId,
    field: factActionField,
    value: bodyText,
    visibility: z.enum(["player", "owner"]).optional(),
  }),
  z.strictObject({
    kind: z.literal("fact.remove"),
    subject_id: RemixEntityId,
    field: factActionField,
  }),
  z.strictObject({
    kind: z.literal("belief.record"),
    actor_id: GenericActorId,
    topic: GenericTopicId,
    summary: bodyText,
    confidence: z.enum(["certain", "rumor", "uncertain"]).optional(),
  }),
  z.strictObject({
    kind: z.literal("relationship.set"),
    actor_id: GenericActorId,
    target_id: GenericActorId,
    stance: GenericRelationshipStance,
    note: bodyText.optional(),
  }).refine((eff) => eff.actor_id !== eff.target_id, {
    message: "A relationship.set effect actor_id and target_id must be distinct.",
  }),
  z.strictObject({
    kind: z.literal("offer.create"),
    giver_id: GenericActorId,
    recipient_id: GenericActorId,
    item_id: RemixEntityId.optional(),
    requested_item_id: RemixEntityId.optional(),
    description: bodyText,
  }).refine((eff) => eff.giver_id !== eff.recipient_id, {
    message: "An offer.create effect giver_id and recipient_id must be distinct.",
  }),
  z.strictObject({
    kind: z.literal("item.reveal"),
    item_id: RemixEntityId,
  }),
]);
export type GenericRuleEffect = z.infer<typeof GenericRuleEffect>;

export const GenericBehaviorRule = z.strictObject({
  version,
  id: GenericRuleId,
  owner_id: RemixEntityId,
  when: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("interact"), verb: GenericInteractVerb, target_id: RemixEntityId.optional(),
      with_target_id: RemixEntityId.optional() }),
    z.strictObject({ kind: z.literal("speech"), topic: GenericTopicId.optional() }),
    z.strictObject({ kind: z.literal("offer.accepted"), item_id: RemixEntityId.optional() }),
  ]),
  conditions: z.array(GenericRuleCondition).max(8),
  effects: z.array(GenericRuleEffect).min(1).max(8),
});
export type GenericBehaviorRule = z.infer<typeof GenericBehaviorRule>;

const SuspendedCheckpoint = z.strictObject({
  presentation: ScenePresentationEntry.optional(),
  entities: z.array(GenericRemixEntity).max(256),
  facts: z.array(GenericRemixFact).max(512),
  speech_log: z.array(GenericSpeechRecord).max(genericRemixLimits.speechLog).optional(),
  beliefs: z.array(GenericBelief).max(genericRemixLimits.beliefs).optional(),
  relationships: z.array(GenericRelationship).max(genericRemixLimits.relationships).optional(),
  offers: z.array(GenericOffer).max(genericRemixLimits.offers).optional(),
  rules: z.array(GenericBehaviorRule).max(genericRemixLimits.rules).optional(),
}).refine((entry) => entry.presentation !== undefined || entry.entities.length > 0 || entry.facts.length > 0 ||
  (entry.speech_log?.length ?? 0) > 0 || (entry.beliefs?.length ?? 0) > 0 || (entry.relationships?.length ?? 0) > 0 ||
  (entry.offers?.length ?? 0) > 0 || (entry.rules?.length ?? 0) > 0);

/**
 * Strictly additive Option A persistent state in `TurnImage.generic_remix`.
 * Optional interactive collections (`speech_log`, `beliefs`, `relationships`, `offers`, `rules`)
 * extend `GenericRemixState` cleanly without invalidating existing v1.0.0 saves or changing digests when omitted.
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
  speech_log: z.array(GenericSpeechRecord).max(genericRemixLimits.speechLog).optional(),
  beliefs: z.array(GenericBelief).max(genericRemixLimits.beliefs).optional(),
  relationships: z.array(GenericRelationship).max(genericRemixLimits.relationships).optional(),
  offers: z.array(GenericOffer).max(genericRemixLimits.offers).optional(),
  rules: z.array(GenericBehaviorRule).max(genericRemixLimits.rules).optional(),
}).refine((state) => {
  const archived = state.suspended_checkpoints ?? [];
  return state.entities.length + archived.reduce((sum, entry) => sum + entry.entities.length, 0) <= 256 &&
    state.facts.length + archived.reduce((sum, entry) => sum + entry.facts.length, 0) <= 512 &&
    (state.speech_log?.length ?? 0) + archived.reduce((sum, entry) => sum + (entry.speech_log?.length ?? 0), 0) <= genericRemixLimits.speechLog &&
    (state.beliefs?.length ?? 0) + archived.reduce((sum, entry) => sum + (entry.beliefs?.length ?? 0), 0) <= genericRemixLimits.beliefs &&
    (state.relationships?.length ?? 0) + archived.reduce((sum, entry) => sum + (entry.relationships?.length ?? 0), 0) <= genericRemixLimits.relationships &&
    (state.offers?.length ?? 0) + archived.reduce((sum, entry) => sum + (entry.offers?.length ?? 0), 0) <= genericRemixLimits.offers &&
    (state.rules?.length ?? 0) + archived.reduce((sum, entry) => sum + (entry.rules?.length ?? 0), 0) <= genericRemixLimits.rules;
}, { message: "Exceeded a generic remix collection limit." }).refine((state) => {
  const archived = state.suspended_checkpoints ?? [];
  const uniqueAcross = <T>(active: readonly T[] | undefined, pick: (entry: typeof archived[number]) => readonly T[] | undefined, key: (item: T) => string) => {
    const seen = new Set<string>();
    for (const item of active ?? []) {
      const k = key(item);
      if (seen.has(k)) return false;
      seen.add(k);
    }
    for (const entry of archived) {
      for (const item of pick(entry) ?? []) {
        const k = key(item);
        if (seen.has(k)) return false;
        seen.add(k);
      }
    }
    return true;
  };
  return uniqueAcross(state.speech_log, (e) => e.speech_log, (item) => item.id) &&
    uniqueAcross(state.beliefs, (e) => e.beliefs, (item) => item.id) &&
    uniqueAcross(state.offers, (e) => e.offers, (item) => item.id) &&
    uniqueAcross(state.rules, (e) => e.rules, (item) => item.id) &&
    uniqueAcross(state.relationships, (e) => e.relationships, (rel) => `${rel.actor_id}\0${rel.target_id}`);
}, { message: "Duplicate identifier in generic remix interactive collections." });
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

export const RemixRuleAction = z.strictObject({
  kind: z.literal("remix.rule"),
  op: z.enum(["install", "remove"]),
  rule: GenericBehaviorRule.optional(),
  rule_id: GenericRuleId.optional(),
}).refine((value) => value.op === "install"
  ? value.rule !== undefined && value.rule_id === undefined
  : value.rule === undefined && value.rule_id !== undefined, {
  message: "Invalid remix.rule arguments for install or remove.",
}).meta({ oneOf: [
  { properties: { op: { const: "install" } }, required: ["rule"], not: { required: ["rule_id"] } },
  { properties: { op: { const: "remove" } }, required: ["rule_id"], not: { required: ["rule"] } },
] });
export type RemixRuleAction = z.infer<typeof RemixRuleAction>;

const proposedEffectsField = z.array(GenericRuleEffect).max(genericRemixLimits.maxProposedEffects).optional();
// Zod cannot export refinements to JSON Schema. Keep the predicate and advertised constraint together.
function targetSelection(first: string, second: string, required: boolean) {
  return {
    accepts: (value: Partial<Record<string, unknown>>) => {
      const left = value[first] !== undefined;
      const right = value[second] !== undefined;
      return required ? left !== right : !(left && right);
    },
    schema: required ? { oneOf: [{ required: [first] }, { required: [second] }] }
      : { not: { required: [first, second] } },
  };
}

const target = targetSelection("target_id", "target_query", true);
const withTarget = targetSelection("with_target_id", "with_target_query", false);
const givenItem = targetSelection("item_id", "item_query", true);
const recipient = targetSelection("recipient_id", "recipient_query", true);
const featureTarget = targetSelection("target_id", "target_query", false);

export const RemixInteractAction = z.discriminatedUnion("verb", [
  z.strictObject({
    kind: z.literal("remix.interact"),
    verb: z.literal("examine"),
    target_id: GenericTargetId.optional(),
    target_query: shortLabel.optional(),
  }).refine(target.accepts, { message: "examine requires exactly one of target_id or target_query." }).meta(target.schema),
  z.strictObject({
    kind: z.literal("remix.interact"),
    verb: z.literal("use"),
    target_id: GenericTargetId.optional(),
    target_query: shortLabel.optional(),
    with_target_id: GenericTargetId.optional(),
    with_target_query: shortLabel.optional(),
    proposed_effects: proposedEffectsField,
  }).refine((v) => target.accepts(v) && withTarget.accepts(v), {
    message: "use requires exactly one of target_id or target_query, and at most one of with_target_id or with_target_query.",
  }).meta({ allOf: [target.schema, withTarget.schema] }),
  z.strictObject({
    kind: z.literal("remix.interact"),
    verb: z.literal("give"),
    item_id: GenericTargetId.optional(),
    item_query: shortLabel.optional(),
    recipient_id: GenericTargetId.optional(),
    recipient_query: shortLabel.optional(),
    proposed_effects: proposedEffectsField,
  }).refine((v) => givenItem.accepts(v) && recipient.accepts(v), {
    message: "give requires exactly one of item_id/item_query and exactly one of recipient_id/recipient_query.",
  }).meta({ allOf: [givenItem.schema, recipient.schema] }),
  z.strictObject({
    kind: z.literal("remix.interact"),
    verb: z.literal("talk"),
    target_id: GenericTargetId.optional(),
    target_query: shortLabel.optional(),
    text: bodyText,
    topic: GenericTopicId.optional(),
    proposed_effects: proposedEffectsField,
  }).refine(target.accepts, { message: "talk requires exactly one of target_id or target_query." }).meta(target.schema),
  z.strictObject({
    kind: z.literal("remix.interact"),
    verb: z.literal("offer.accept"),
    offer_id: GenericOfferId,
  }),
  z.strictObject({
    kind: z.literal("remix.interact"),
    verb: z.literal("offer.decline"),
    offer_id: GenericOfferId,
  }),
  z.strictObject({
    kind: z.literal("remix.interact"),
    verb: z.literal("feature"),
    feature: shortLabel,
    target_id: GenericTargetId.optional(),
    target_query: shortLabel.optional(),
    text: bodyText.optional(),
    proposed_effects: proposedEffectsField,
  }).refine(featureTarget.accepts, {
    message: "feature accepts at most one of target_id or target_query.",
  }).meta(featureTarget.schema),
]);
export type RemixInteractAction = z.infer<typeof RemixInteractAction>;

export const GenericRemixAction = z.union([
  ScenePresentationAction, RemixEntityAction, RemixFactAction, RemixRuleAction, RemixNavigateAction, RemixInteractAction,
]);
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
  z.strictObject({
    kind: z.literal("remix.rule"),
    op: z.enum(["install", "remove"]),
    scope: z.enum(["native_room", "overlay_room", "checkpoint"]),
    anchor_id: GenericAnchorId,
    rule_id: GenericRuleId,
    owner_id: RemixEntityId.optional(),
  }),
  z.strictObject({
    kind: z.literal("remix.interact"),
    verb: GenericInteractVerb,
    feature: shortLabel.optional(),
    anchor_id: GenericAnchorId,
    target_id: RemixEntityId.optional(),
    with_target_id: RemixEntityId.optional(),
    offer_id: GenericOfferId.optional(),
    speech_id: GenericSpeechId.optional(),
    witness_ids: z.array(GenericActorId).max(64).optional(),
    applied_effects: z.int().nonnegative(),
  }),
]);
export type GenericRemixEvent = z.infer<typeof GenericRemixEvent>;

export const GenericExamination = z.strictObject({
  timing: z.literal("before_effects"),
  target: z.strictObject({ id: RemixEntityId, kind: z.enum(["item", "character", "location"]),
    label: nameText, description: bodyText.optional() }),
  facts: z.array(PlayerVisibleFact).max(512),
});

export const GenericBehaviorStep = z.strictObject({
  rule_id: GenericRuleId,
  event_id: GenericEventRef,
  result_id: GenericEventRef,
  effect: z.strictObject({ entity_id: GenericActorId, field: z.string().min(1).max(256), change: z.literal("write") }),
});

const genericRemixContextBaseFields = {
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
    holder_id: RemixEntityId.optional(),
    description: bodyText.optional(),
    exit_label: shortLabel.optional(),
  })).max(256),
  remix_inventory: z.array(z.strictObject({
    id: RemixEntityId,
    label: nameText,
    description: bodyText.optional(),
  })).max(256),
  pending_offers: z.array(GenericOffer).max(genericRemixLimits.offers).optional(),
  recent_speech: z.array(GenericSpeechRecord).max(32).optional(),
  visible_beliefs: z.array(PlayerVisibleBelief).max(64).optional(),
  relationships: z.array(GenericRelationship).max(64).optional(),
  available_interactions: z.array(z.strictObject({
    entity_id: RemixEntityId,
    label: nameText,
    kind: z.enum(["item", "character", "location"]),
    verbs: z.array(z.enum(["examine", "take", "drop", "use", "give", "talk", "offer.accept", "offer.decline", "feature"])).min(1).max(10),
  })).max(64).optional(),
};

/** Play-safe remix context projection: strictly player-visible facts and beliefs, no owner-only secrets. */
export const GenericPlayRemixContext = z.strictObject({
  ...genericRemixContextBaseFields,
  room_facts: z.array(PlayerVisibleFact).max(512),
});
export type GenericPlayRemixContext = z.infer<typeof GenericPlayRemixContext>;

/** Full remix context projection: Play uses `visible_beliefs` (player-only); authorized Editor may also receive `owner_beliefs`. */
export const GenericRemixContext = z.strictObject({
  ...genericRemixContextBaseFields,
  room_facts: z.array(GenericRemixFact).max(512),
  scene_features: z.array(z.strictObject({ id: shortLabel, description: bodyText })).max(8).optional(),
  owner_beliefs: z.array(OwnerOnlyBelief).max(64).optional(),
});
export type GenericRemixContext = z.infer<typeof GenericRemixContext>;

export const GenericInteractionSemantics = z.enum(["interactive-v1", "interactive-v2"]);
export type GenericInteractionSemantics = z.infer<typeof GenericInteractionSemantics>;

export const GenericRemixPlanningSnapshot = z.strictObject({
  eligible: z.boolean(),
  interaction_semantics: GenericInteractionSemantics.optional(),
  interaction_anchor_digest: digest.optional(),
  spool_thread_ready: z.literal(true).optional(),
  location_scope: z.enum(["native_room", "overlay_room", "checkpoint"]),
  anchor_id: GenericAnchorId,
  persists_on_revisit: z.boolean(),
  native_room_name: z.string().max(256).optional(),
  state: GenericRemixState.optional(),
});
export type GenericRemixPlanningSnapshot = z.infer<typeof GenericRemixPlanningSnapshot>;

export const GenericRemixDiffPreview = z.strictObject({
  action_kind: z.enum(["presentation.scene", "remix.entity", "remix.fact", "remix.rule"]),
  location_scope: z.enum(["native_room", "overlay_room", "checkpoint"]),
  anchor_id: GenericAnchorId,
  persists_on_revisit: z.boolean(),
  native_room_name: z.string().max(256).optional(),
  prior: z.json(),
  proposed: z.json(),
});
export type GenericRemixDiffPreview = z.infer<typeof GenericRemixDiffPreview>;

export function isGenericRemixEditorAction<T extends { kind: string }>(action: T):
  action is T & (ScenePresentationAction | RemixEntityAction | RemixFactAction | RemixRuleAction) {
  return action.kind === "presentation.scene" || action.kind === "remix.entity" ||
    action.kind === "remix.fact" || action.kind === "remix.rule";
}

export function isGenericRemixAction<T extends { kind: string }>(action: T): action is T & GenericRemixAction {
  return isGenericRemixEditorAction(action) || action.kind === "remix.navigate" || action.kind === "remix.interact";
}

export type GenericRemixAnchorHead = Pick<z.infer<typeof HeadExpectation>, "session_id" | "branch_id" | "generation_id">;
