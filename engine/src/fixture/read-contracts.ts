import { z } from "zod";
import { RequestIdentity } from "../contracts.ts";
import { WorldNote } from "../world/projection.ts";

export const contextLimits = Object.freeze({ bytes: 16 * 1024, facts: 32, memories: 16, recent: 10, recentEvents: 32, protections: 128 });
export const maxGroundedClaims = 33; // Up to 32 world effects and one receipt outcome.
const version = z.literal("1.0.0");
const id = z.string().min(1).max(256);
const field = z.string().min(1).max(256);
const revision = z.int().nonnegative();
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
  z.strictObject({ kind: z.literal("outcome"), result }),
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
  fallback: z.strictObject({ summary: z.string(), native_output: z.array(z.string()), claims: z.array(GroundedClaim).max(maxGroundedClaims) }),
});

export const inspectionQuery = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("facts") }),
  z.strictObject({ kind: z.literal("fact"), entity_id: contextEntity, field }),
  z.strictObject({ kind: z.literal("rules") }),
  z.strictObject({ kind: z.literal("rule"), rule_id: id }),
  z.strictObject({ kind: z.literal("knowledge"), actor_id: contextEntity }),
  z.strictObject({ kind: z.literal("offers") }),
  z.strictObject({ kind: z.literal("history"), limit: z.int().min(1).max(contextLimits.recent).optional() }),
  z.strictObject({ kind: z.literal("receipt"), ...receiptKey }),
  z.strictObject({ kind: z.literal("narration"), ...receiptKey,
    claims: z.array(z.strictObject({ evidence_id: id.nullable(), claim: submittedClaim })).max(16) }),
]);

export const FactSelection = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("PRESENT"), fact: ContextFact }),
  z.strictObject({ status: z.literal("ABSENT"), evidence_id: id }),
  z.strictObject({ status: z.literal("UNRESOLVED") }),
]);
