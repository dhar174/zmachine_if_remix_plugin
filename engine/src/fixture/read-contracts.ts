import { z } from "zod";
import { RequestIdentity, canonicalJson } from "../contracts.ts";
import { WorldNote } from "../world/projection.ts";
import { GenericExamination, GenericOffer, PlayerVisibleBelief, PlayerVisibleFact } from "../turn/generic-remix-contracts.ts";

export const contextLimits = Object.freeze({ bytes: 16 * 1024, facts: 32, memories: 16, recent: 10, recentEvents: 32, protections: 128 });
export const maxGroundedClaims = 64; // World effects, receipt outcome, remix navigation, and chunked native output claims.
export const maxTranscriptBytes = 32 * 1024;
const version = z.literal("1.0.0");
const id = z.string().min(1).max(256);
const field = z.string().min(1).max(256);
const safeInt = z.int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const revision = safeInt;
export const contextEntity = id.regex(/^(native|remix):[A-Za-z0-9._:-]+$/u);

const provenance = { source_id: id, from_revision: revision, until_revision: revision.nullable() };
export const ContextFact = z.strictObject({ ...provenance, id, entity_id: contextEntity, field, value: z.json() });
export const ContextMemory = z.discriminatedUnion("kind", [
  z.strictObject({ ...provenance, kind: z.literal("speech"), room_id: contextEntity, speaker_id: contextEntity,
    text: z.string().max(2048) }),
  z.strictObject({ ...provenance, kind: z.literal("observation"), actor_id: contextEntity, fact: ContextFact }),
  z.strictObject({ ...provenance, kind: z.literal("belief"), actor_id: contextEntity, evidence_id: id, topic: id.optional() }),
]);

const receiptKey = RequestIdentity.pick({ generation_id: true, request_id: true }).shape;
export const ContextRetrieval = z.strictObject({
  version,
  scene: z.strictObject({ id: contextEntity, owner: z.enum(["native", "remix"]) }).nullable(),
  capability_ids: z.array(id).max(32),
  focus: z.enum(["VISIBLE", "UNRESOLVED"]).optional(),
  facts: z.array(ContextFact).max(contextLimits.facts),
  memories: z.array(ContextMemory).max(contextLimits.memories),
  recent: z.array(z.strictObject({ ...receiptKey, revision, event_ids: z.array(id).max(contextLimits.recentEvents) })).max(contextLimits.recent),
  protections: z.array(id).max(contextLimits.protections),
  protections_withheld: z.boolean().optional(),
  limited: z.boolean(),
});

export const ReadExplanation = z.strictObject({ code: id,
  rule_ids: z.array(id).max(16), capability_ids: z.array(id).max(16), evidence_ids: z.array(id).max(16) });

const result = z.enum(["success", "failure"]);
const supportedClaim = z.discriminatedUnion("kind", [
  ...WorldNote.options,
  z.strictObject({ kind: z.literal("remix.offer.created"), offer: GenericOffer }),
  z.strictObject({ kind: z.literal("remix.examination"), timing: z.literal("before_effects"), target: GenericExamination.shape.target }),
  z.strictObject({ kind: z.literal("remix.observed_fact"), timing: z.literal("before_effects"), fact: PlayerVisibleFact }),
  z.strictObject({ kind: z.literal("remix.fact.changed"), before: PlayerVisibleFact.nullable(), after: PlayerVisibleFact.nullable() }),
  z.strictObject({ kind: z.literal("remix.belief.recorded"), belief: PlayerVisibleBelief }),
  z.strictObject({ kind: z.literal("remix.offer.resolved"), offer: GenericOffer }),
  z.strictObject({ kind: z.literal("outcome"), result }),
  z.strictObject({ kind: z.literal("native.output"), text: z.string().min(1).max(4096) }),
  z.strictObject({ kind: z.literal("remix.navigate"), transition: z.enum(["enter", "move", "return", "take", "drop", "interact"]),
    target_id: z.string().min(1).max(256).optional() }),
  z.strictObject({ kind: z.literal("remix.interact"),
    verb: z.enum(["examine", "use", "give", "talk", "offer.accept", "offer.decline", "feature"]),
    target_id: z.string().min(1).max(256).optional(),
    summary: z.string().min(1).max(512).optional() }),
]);
const submittedClaim = z.discriminatedUnion("kind", [
  ...supportedClaim.options,
  z.strictObject({ kind: z.literal("promise"), actor_id: contextEntity, text: z.string().min(1).max(2048) }),
  z.strictObject({ kind: z.literal("knowledge"), actor_id: contextEntity, text: z.string().min(1).max(2048) }),
]);
export const GroundedClaim = z.strictObject({ evidence_id: id, claim: supportedClaim });
export const NarrationCheck = z.strictObject({
  status: z.enum(["GROUNDED", "FALLBACK", "UNRESOLVED"]),
  defects: z.array(z.strictObject({ index: z.int().nonnegative(), code: z.literal("UNSUPPORTED_CLAIM") })).max(16),
  fallback: z.strictObject({
    summary: z.string(),
    native_output: z.array(z.string()),
    claims: z.array(GroundedClaim).max(maxGroundedClaims),
    claims_omitted: z.int().nonnegative().optional(),
  }),
});

export const TranscriptEntry = z.strictObject({
  revision,
  generation_id: RequestIdentity.shape.generation_id,
  request_id: RequestIdentity.shape.request_id.nullable(),
  kind: z.enum(["opening", "native", "remix_only"]),
  input: z.string().max(32000).nullable(),
  native_output: z.array(z.string().max(maxTranscriptBytes)).max(64),
  remix_events: z.array(z.string()).max(32),
  in_fiction_result: z.enum(["success", "failure", "unresolved"]).optional(),
  warnings: z.array(z.string()).max(32),
  partial: z.boolean().optional(),
});
export const NativeTranscript = z.strictObject({
  entries: z.array(TranscriptEntry).max(64),
  truncated: z.boolean(),
  next_from_revision: revision.nullable(),
  next_input_offset: safeInt.nullable().optional(),
  next_output_offset: safeInt.nullable().optional(),
  total_entries: z.int().nonnegative(),
  skipped_malformed: z.int().nonnegative().optional(),
  backfill_in_progress: z.boolean().optional(),
  backfill_indexed_entries: z.int().nonnegative().optional(),
  backfill_min_revision: revision.nullable().optional(),
}).refine((value) => Buffer.byteLength(canonicalJson(value), "utf8") <= maxTranscriptBytes, {
  message: "Transcript page exceeds 32 KiB cap.",
});

export const inspectionQuery = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("native_objects"), object_id: id.optional() }),
  z.strictObject({ kind: z.literal("facts") }),
  z.strictObject({ kind: z.literal("fact"), entity_id: contextEntity, field }),
  z.strictObject({ kind: z.literal("rules") }),
  z.strictObject({ kind: z.literal("rule"), rule_id: id }),
  z.strictObject({ kind: z.literal("knowledge"), actor_id: contextEntity }),
  z.strictObject({ kind: z.literal("offers") }),
  z.strictObject({ kind: z.literal("history"), limit: z.int().min(1).max(contextLimits.recent).optional() }),
  z.strictObject({ kind: z.literal("receipt"), ...receiptKey }),
  z.strictObject({ kind: z.literal("transcript"), from_revision: revision.optional(),
    input_offset: safeInt.optional(),
    output_offset: safeInt.optional(),
    limit: z.int().min(1).max(64).optional(), include_opening: z.boolean().optional() }),
  z.strictObject({ kind: z.literal("narration"), ...receiptKey,
    claims: z.array(z.strictObject({ evidence_id: id.nullable(), claim: submittedClaim })).max(16) }),
]);

const nativeKnownParent = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("known"), value: contextEntity.nullable() }),
  z.strictObject({ state: z.literal("unknown") }),
]);
const nativeUnknown = z.strictObject({ state: z.literal("unknown") });
const nativeDigest = z.string().regex(/^[a-f0-9]{64}$/u);
export const NativeInspection = z.strictObject({
  capability: z.strictObject({
    id: z.literal("capability:fixture-visible-object-inspection"),
    operation: z.literal("inspect.visible_objects"),
    identity: z.strictObject({ story_sha256: nativeDigest, runtime_build: nativeDigest,
      adapter_build: nativeDigest, checkpoint_format: id }),
    inspector_build: nativeDigest,
    supported_boundaries: z.array(z.enum(["line", "character"])).length(2),
    preconditions: z.array(id), read_set: z.array(id), write_set: z.array(id),
    dependent_effects: z.array(id), recovery: z.literal("unchanged checkpoint"), evidence: z.array(id),
  }),
  objects: z.array(z.strictObject({
    id: contextEntity, legacy_id: contextEntity, name: id, qualifier: id.nullable(),
    synonyms: z.array(z.string().min(1).max(16)).min(1).max(32).optional(),
    structural_parent: nativeKnownParent, mapped_attributes: z.record(z.string(), z.boolean()),
    semantic_role: nativeUnknown, unmapped_attributes: nativeUnknown, unmapped_properties: nativeUnknown,
  })).max(32),
});

export const FactSelection = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("PRESENT"), fact: ContextFact }),
  z.strictObject({ status: z.literal("ABSENT"), evidence_id: id }),
  z.strictObject({ status: z.literal("UNRESOLVED") }),
]);
