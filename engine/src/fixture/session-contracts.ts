import { GenericBehaviorStep, GenericExamination } from "../turn/generic-remix-contracts.ts";
import { z } from "zod";
import { NativeRelocation, NativeRelocationEvent } from "../native/relocation-contract.ts";
import { HeadExpectation, RequestIdentity, TurnEnvelope } from "../contracts.ts";
import { CompilationInput, CompilationProposal, ModelInterpretation } from "../policy/directive-contracts.ts";
import { startupRecord } from "../native/checkpoint.ts";
import { Offer, OfferAccept, RuleDefinition, RuleStep } from "../world/rule-contracts.ts";
import { BridgeAction, BridgeReceipt, BridgeScene, pedestalAnchor } from "../turn/bridge-contracts.ts";
import { ContextRetrieval, GroundedClaim, maxGroundedClaims, ReadExplanation } from "./read-contracts.ts";
import { OpeningPresentationAction, OpeningPresentationContext } from "../turn/presentation-contracts.ts";
import { GenericRemixContext, RemixEntityAction, RemixFactAction, RemixInteractAction, RemixNavigateAction,
  RemixRuleAction, ScenePresentationAction, isGenericRemixEditorAction } from "../turn/generic-remix-contracts.ts";
import { GenericNativeInspection } from "../turn/z5-inspector.ts";
import { roomTracking } from "./room-tracking.ts";

const version = z.literal("1.0.0");
export const opaque = (prefix: string) => z.string().regex(new RegExp("^" + prefix + ":[0-9a-f-]{36}$", "u"));
export const digest = z.string().regex(/^[a-f0-9]{64}$/u);
export const sessionRef = HeadExpectation.pick({ session_id: true, branch_id: true });
export const publicHead = HeadExpectation.omit({ owner_id: true });
export const requestId = RequestIdentity.shape.request_id;
export const target = publicHead.extend({ request_id: requestId });
export const sourcePurpose = z.enum(["initial", "assignment", "amendment"]);
export const sourceRecord = z.strictObject({
  head: HeadExpectation, request_id: requestId, purpose: sourcePurpose,
  source: CompilationInput.shape.sources.element,
});
export const launchRecord = z.strictObject({
  owner: HeadExpectation.shape.owner_id, expires: z.number(), session: sessionRef.nullable(),
  profile: z.enum(["native-z5", "synthetic-rules"]).optional(),
});
export const compilationRecord = z.strictObject({ interpretation: ModelInterpretation, proposal: CompilationProposal });
const play = z.strictObject({ kind: z.literal("play"), input: TurnEnvelope.shape.input });
const directive = z.strictObject({ kind: z.literal("directive"), source_ref: opaque("source") });
const speech = z.strictObject({ kind: z.literal("overlay.speech"), text: z.string().min(1).max(2048) });
const install = z.strictObject({ kind: z.literal("rule.install"), mode: z.enum(["PLAY", "EDITOR"]), rule: RuleDefinition });
const overlayId = z.string().regex(/^remix:[A-Za-z0-9._:-]{1,194}$/u);
const label = z.string().min(1).max(256).refine((text) => text === text.trim());
const description = z.string().min(1).max(2048).refine((text) => text === text.trim());
const generate = z.strictObject({ kind: z.literal("overlay.generate"), entity: z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("character"), label, description }),
  z.strictObject({ kind: z.literal("item"), label, holder_id: overlayId }),
]) });
const inventory = z.strictObject({ kind: z.literal("overlay.inventory"), operation: z.enum(["take", "drop", "grant"]), item_id: overlayId });
export const requestAction = z.union([z.discriminatedUnion("kind", [
  play, directive, speech, install, generate, inventory, OfferAccept, NativeRelocation, ...BridgeAction.options,
  OpeningPresentationAction, ScenePresentationAction, RemixEntityAction, RemixFactAction, RemixRuleAction, RemixNavigateAction,
]), RemixInteractAction]);
export const adventurePlayAction = z.union([z.discriminatedUnion("kind", [play, RemixNavigateAction]), RemixInteractAction]);
export const playStyle = z.enum(["standard", "freestyle"]);
export const freestyleSelection = z.strictObject({ selection_id: z.uuid() });
export const freestylePrerequisite = z.strictObject({ request_id: requestId, outcome: z.enum(["success", "failure"]) });
export const freestyleStep = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("standalone"), action: adventurePlayAction }),
  z.strictObject({ kind: z.literal("dependent"), requires: freestylePrerequisite, action: adventurePlayAction }),
]);
export const preparedAction = z.union([z.discriminatedUnion("kind", [
  play, directive.extend({ interpretation: ModelInterpretation }), speech, install, generate, inventory, OfferAccept, NativeRelocation, ...BridgeAction.options,
  OpeningPresentationAction, ScenePresentationAction, RemixEntityAction, RemixFactAction, RemixRuleAction, RemixNavigateAction,
  z.strictObject({ kind: z.literal("mixed") }),
]), RemixInteractAction]);
export type OverlayAction = z.infer<typeof generate> | z.infer<typeof inventory>;
export function isEditorAction(action: z.infer<typeof requestAction> | { kind: "mixed" }): boolean {
  return action.kind === "directive" || action.kind === "bridge.author" || action.kind === "native.relocate" ||
    action.kind === "presentation.opening" || isGenericRemixEditorAction(action) ||
    action.kind === "rule.install" && action.mode === "EDITOR" ||
    action.kind === "overlay.inventory" && action.operation === "grant";
}
export const capture = target.extend({ purpose: sourcePurpose, text: z.string().min(1).max(4096) });
export const subset = z.strictObject({
  source_ref: opaque("source"), proposal_digest: digest,
  clause_ids: z.array(z.string().min(1).max(256)).min(1).max(128),
});
export const visibleFacts = z.array(z.strictObject({
  entity_id: z.string(), field: z.string(), value: z.string(), evidence_id: z.string(),
})).max(32);
export const publicRules = z.array(z.strictObject({
  id: z.string(), kind: z.enum(["invariant", "permission"]), source_id: z.string(), supersedes: z.array(z.string()),
})).max(128);
const nativeEntity = z.strictObject({ id: z.string(), name: z.string(), qualifier: z.string().nullable() });
const nativeContext = z.strictObject({
  version, opening: startupRecord,
  projection: z.strictObject({
    room: nativeEntity, inventory: z.array(nativeEntity), visible: z.array(nativeEntity), status_line: z.string(),
  }).nullable(),
});
export const fixtureContext = z.strictObject({
  head: publicHead, state: z.enum(["draft", "active"]), mode: z.enum(["PLAY", "EDITOR"]),
  story_sha256: digest, pending_input: z.enum(["line", "character", "halted"]).nullable(),
  operations: z.array(z.enum(["initial_directive", "play", "editor_assignment", "policy_amendment", "inspect",
    "overlay.speech", "overlay.generate", "overlay.inventory", "rule.install", "offer.accept",
    "bridge.author", "bridge.generate", "bridge.enter", "bridge.return", "native.inspect", "native.relocate",
    "presentation.opening", "presentation.scene", "remix.entity", "remix.fact", "remix.rule", "remix.navigate", "remix.interact"])),
  extension_anchor: z.literal(pedestalAnchor).optional(),
  bridge: BridgeScene.optional(),
  pending_offers: z.array(Offer.omit({ consumed_by: true })).max(32).optional(),
  behavior_rules: z.array(RuleDefinition).max(32).optional(),
  overlay_entities: z.array(z.strictObject({ id: z.string(), label: z.string(), kind: z.enum(["location", "character", "item"]) }))
    .max(64).optional(),
  clocks: z.strictObject({ native: z.int().nonnegative(), overlay: z.int().nonnegative() }).nullable(),
  facts: visibleFacts, rules: publicRules, native: nativeContext.optional(), restored_from: publicHead.optional(),
  retrieval: ContextRetrieval.optional(),
  adventure: z.strictObject({ version: z.enum(["original", "modified"]), generic: z.boolean(),
    freestyle: freestyleSelection.optional(), room_tracking: roomTracking.optional() }).optional(),
  presentation: z.strictObject({ show_original_alongside: z.boolean() }).optional(),
  native_latest: z.array(z.string()).max(2).optional(),
  opening_presentation: OpeningPresentationContext.optional(),
  native_inspection: GenericNativeInspection.optional(),
  native_vocabulary: z.array(z.string()).max(4096).optional(),
  generic_remix: GenericRemixContext.optional(),
});
export const compilerView = z.strictObject({
  source_ref: opaque("source"), source_id: z.string(), text: z.string(),
  purpose: sourcePurpose, request_id: requestId, context_digest: digest,
  fields: z.array(z.strictObject({ entity_id: z.string(), field: z.string() })),
  active_rules: CompilationInput.shape.active_rules, guards: CompilationInput.shape.guards,
  pedestal_policy: z.strictObject({
    region_id: z.string(),
    native_passage_reads: z.array(z.strictObject({ domain: z.enum(["topology", "progression"]), entity_ids: z.array(z.string()) })),
  }).optional(),
});
export const receiptView = z.strictObject({
  version, ...publicHead.pick({ session_id: true, branch_id: true, generation_id: true }).shape, request_id: requestId,
  status: z.literal("COMMITTED"), revision: z.int().nonnegative(), policy_revision: z.int().nonnegative(),
  native_output: z.array(z.string()), event_ids: z.array(z.string()), narration_facts: z.array(z.string()),
  native_relocation: NativeRelocationEvent.omit({ kind: true }).extend({
    pre_checkpoint: z.string(), post_checkpoint: z.string(),
  }).optional(),
  time_cost: z.int().nonnegative(), in_fiction_result: z.enum(["success", "failure", "unresolved"]), warnings: z.array(z.string()),
  rule_ids: z.array(z.string()), capability_ids: z.array(z.string()),
  grounded_claims: z.array(GroundedClaim).max(maxGroundedClaims).optional(),
  claims_omitted: z.int().nonnegative().optional(),
  why: ReadExplanation.optional(),
  behavior_steps: z.array(RuleStep).max(32).optional(),
  generic_behavior_steps: z.array(GenericBehaviorStep).max(32).optional(),
  generic_examination: GenericExamination.optional(),
  bridge: BridgeReceipt.optional(),
  opening_presentation: OpeningPresentationContext.optional(),
  generic_remix: GenericRemixContext.optional(),
});

