import { z } from "zod";
import { canonicalDigest, canonicalJson } from "../contracts.ts";
import type { DurableReceipt, TurnImage } from "../turn/contracts.ts";
import { worldView } from "../world/model.ts";
import { worldNoteProof } from "../world/projection.ts";
import { maxGroundedClaims } from "./read-contracts.ts";
import type { inspectionQuery, GroundedClaim, NarrationCheck } from "./read-contracts.ts";
import type { receiptView } from "./session-contracts.ts";

import { GenericBehaviorStep, GenericExamination, GenericOffer, GenericRemixEvent, GenericSpeechRecord, PlayerVisibleBelief, PlayerVisibleFact, genericRemixLimits } from "../turn/generic-remix-contracts.ts";
import type { Json } from "../contracts.ts";

const interactionBody = z.object({
  kind: z.literal("remix.interaction-commit"),
  event: GenericRemixEvent,
  examination: GenericExamination.optional(),
  changes: z.array(z.object({
    id: GenericBehaviorStep.shape.result_id,
    field: GenericBehaviorStep.shape.effect,
    origin: z.object({ kind: z.enum(["action", "proposal", "rule"]), ruleId: GenericBehaviorStep.shape.rule_id.optional() }),
    before: z.json(),
    after: z.json(),
  })).max(3 + genericRemixLimits.maxProposedEffects + genericRemixLimits.maxDerivedEffects),
});

export function committedInteraction(record: DurableReceipt, rows: readonly Json[]) {
  if (record.generic_remix?.semantics !== "interactive-v1" && record.generic_remix?.semantics !== "interactive-v2") return;
  const evidence = interactionBody.safeParse(rows[0]);
  const eventId = record.receipt.event_ids[0];
  if (evidence.success && eventId) return { ...evidence.data, eventId };
}

type Claim = z.infer<typeof GroundedClaim>;
type Receipt = z.infer<typeof receiptView>;
type Request = Extract<z.infer<typeof inspectionQuery>, { kind: "narration" }>;

function chunkCodePoints(text: string, maxUnits: number): string[] {
  if (text.length === 0) return [];
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxUnits, text.length);
    if (end < text.length) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff && end - 1 > start) end -= 1;
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

export function groundedReceipt(record: DurableReceipt, transition: { image: TurnImage; worldChanged: boolean; events?: readonly Json[] }) {
  const receipt = record.receipt;
  const generatedScene = record.bridge?.transition === "bridge.generate" ? record.bridge.scene : undefined;
  const world = transition.worldChanged || generatedScene ? transition.image.snapshot.world : undefined;
  const view = world && worldView(world);
  const notes = world && view ? receipt.narration_facts.flatMap((text) => worldNoteProof(text, world, receipt.revision, view) ?? []) : [];
  const evidence_id = "receipt:" + canonicalDigest([receipt.session_id, receipt.branch_id, receipt.generation_id, receipt.request_id]);
  const outcome: Claim[] = receipt.in_fiction_result === "unresolved" ? [] :
    [{ evidence_id, claim: { kind: "outcome", result: receipt.in_fiction_result } }];
  const priority = new Map<string, Claim>();
  for (const op of record.generic_remix?.proposal.operations ?? []) {
    if (op.kind === "remix.navigate") {
      const navClaim = {
        evidence_id,
        claim: { kind: "remix.navigate", transition: op.transition,
          ...(op.target_id ? { target_id: op.target_id } : {}) },
      } satisfies Claim;
      priority.set(canonicalJson(navClaim), navClaim);
    }
  }
  const interaction = receipt.visibility === "player" && committedInteraction(record, transition.events ?? []);
  if (interaction && (interaction.event.kind === "remix.interact" || interaction.event.kind === "remix.navigate")) {
    const { event, eventId, changes, examination } = interaction;
    const add = (claim: Claim["claim"], evidence = eventId) => {
      const entry = { evidence_id: evidence, claim };
      priority.set(canonicalJson(entry), entry);
    };
    if (event.kind === "remix.interact") {
      add({ kind: "remix.interact", verb: event.verb, ...(event.target_id ? { target_id: event.target_id } : {}) });
    }
    if (examination) {
      add({ kind: "remix.examination", timing: examination.timing, target: examination.target });
      for (const fact of examination.facts.slice(0, 16)) {
        add({ kind: "remix.observed_fact", timing: examination.timing, fact });
      }
    }
    for (const change of changes) {
      const beforeFact = PlayerVisibleFact.safeParse(change.before);
      const afterFact = PlayerVisibleFact.safeParse(change.after);
      if (change.origin.kind === "rule" && (beforeFact.success || afterFact.success)) {
        add({ kind: "remix.fact.changed", before: beforeFact.success ? beforeFact.data : null,
          after: afterFact.success ? afterFact.data : null }, change.id);
      }
      const belief = PlayerVisibleBelief.safeParse(change.after);
      if (belief.success && belief.data.actor_id === "remix:player") {
        add({ kind: "remix.belief.recorded", belief: belief.data }, change.id);
      }
      const offer = GenericOffer.safeParse(change.after);
      if (change.before === null && offer.success && offer.data.anchor_id === event.anchor_id &&
          offer.data.status === "open" && offer.data.recipient_id === "remix:player" &&
          offer.data.created_at_revision === receipt.revision) {
        add({ kind: "remix.offer.created", offer: offer.data }, change.id);
      }
      if (event.kind === "remix.interact" && (event.verb === "offer.accept" || event.verb === "offer.decline") &&
          offer.success && offer.data.id === event.offer_id && offer.data.recipient_id === "remix:player" &&
          offer.data.resolved_at_revision === receipt.revision) {
        add({ kind: "remix.offer.resolved", offer: offer.data }, change.id);
      }
      const speech = GenericSpeechRecord.safeParse(change.after);
      if (event.kind === "remix.interact" && speech.success && speech.data.id === event.speech_id) {
        add({ kind: "speech", speaker: speech.data.speaker_id, text: speech.data.text }, change.id);
      }
      const item = z.object({ id: z.string(), kind: z.literal("item"), location_id: z.string() });
      const from = item.safeParse(change.before);
      const to = item.safeParse(change.after);
      if (from.success && to.success && change.field.field === "inventory:holder") {
        add({ kind: "inventory.transfer", item: to.data.id, from: from.data.location_id, to: to.data.location_id }, change.id);
      }
    }
  }
  if (receipt.visibility === "player" && receipt.native_output.length > 0 &&
      (receipt.in_fiction_result === "unresolved" || record.generic_remix !== undefined)) {
    for (const text of receipt.native_output) {
      for (const chunk of chunkCodePoints(text, 4096)) {
        const nativeClaim = { evidence_id, claim: { kind: "native.output", text: chunk } } satisfies Claim;
        priority.set(canonicalJson(nativeClaim), nativeClaim);
      }
    }
  }
  const distinct = new Map<string, Claim>(priority);
  for (const note of notes) distinct.set(canonicalJson(note), note);
  if (generatedScene && view) {
    const room = view.entities.get(generatedScene.room_id);
    if (room?.kind === "location") {
      const created = { evidence_id: room.source,
        claim: { kind: "overlay.create", entity: room.id, entity_kind: "location", label: room.label } } satisfies Claim;
      distinct.set(canonicalJson(created), created);
    }
  }
  // grounded_claims is a deduplicated allowlist for narration checks, never a verbatim reconstruction source
  // (receipt.native_output is the authoritative archive). Report claimsOmitted when the 64-claim cap drops tail claims.
  const allClaims = [...outcome, ...distinct.values()];
  const claims = allClaims.slice(0, maxGroundedClaims);
  const claimsOmitted = Math.max(0, allClaims.length - claims.length);
  return { claims, claimsOmitted, notes: notes.map(({ claim }) => canonicalJson(claim)) };
}

function summary(receipt: Receipt, claims: Claim[]): string {
  const lines = [receipt.in_fiction_result === "success" ? "The action completed."
    : receipt.in_fiction_result === "failure" ? "The attempt failed."
      : receipt.native_output.length > 0 ? "The turn completed; inspect the native output for the in-fiction result."
        : "The turn completed; only the supported remix facts below are confirmed."];
  for (const { claim } of claims) {
    switch (claim.kind) {
      case "speech": lines.push(claim.speaker + " said: “" + claim.text + "”"); break;
      case "overlay.create": lines.push(claim.label + (receipt.bridge?.transition === "bridge.generate"
        ? " is ready beyond the pedestal." : " appeared in the scene.")); break;
      case "overlay.connect": lines.push("A passage connects " + claim.from + " to " + claim.to + "."); break;
      case "inventory.transfer": lines.push(claim.item + " changed hands."); break;
      case "offer.created": lines.push(claim.giver + " offered " + claim.item + "."); break;
      case "remix.offer.created": lines.push(claim.offer.description); break;
      case "remix.examination": lines.push(claim.target.description ?? claim.target.label); break;
      case "remix.observed_fact": lines.push(claim.fact.value); break;
      case "remix.fact.changed": if (claim.after) lines.push(claim.after.value); break;
      case "remix.belief.recorded": lines.push(claim.belief.summary); break;
      case "remix.offer.resolved": lines.push("The offer was " + claim.offer.status + "."); break;
      case "remix.navigate": lines.push("Remix action (" + claim.transition + (claim.target_id ? ": " + claim.target_id : "") + ") was recorded."); break;
      case "remix.interact": lines.push(claim.summary ?? ("Remix interaction (" + claim.verb + (claim.target_id ? ": " + claim.target_id : "") + ") was recorded.")); break;
      case "native.output":
      case "outcome": break;
    }
  }
  return lines.join("\n");
}

export function checkNarration(receipt: Receipt | undefined, proposed: Request["claims"]): z.infer<typeof NarrationCheck> {
  const allowed = receipt?.grounded_claims;
  if (!receipt || !allowed?.length) return { status: "UNRESOLVED", defects: [],
    fallback: { summary: "The committed evidence for that narration is unavailable.", native_output: receipt?.native_output ?? [], claims: [] } };
  const keys = new Set(allowed.map(canonicalJson));
  const defects = proposed.flatMap((entry, index) => keys.has(canonicalJson(entry)) ? [] : [{ index, code: "UNSUPPORTED_CLAIM" as const }]);
  return { status: proposed.length === 0 || defects.length > 0 ? "FALLBACK" : "GROUNDED", defects,
    fallback: {
      summary: summary(receipt, allowed),
      native_output: receipt.native_output,
      claims: allowed,
      ...(receipt.claims_omitted && receipt.claims_omitted > 0 ? { claims_omitted: receipt.claims_omitted } : {}),
    } };
}
