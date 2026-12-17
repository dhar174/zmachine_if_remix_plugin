import type { z } from "zod";
import { canonicalDigest, canonicalJson } from "../contracts.ts";
import type { DurableReceipt, TurnImage } from "../turn/contracts.ts";
import { worldView } from "../world/model.ts";
import { worldNoteProof } from "../world/projection.ts";
import { maxGroundedClaims } from "./read-contracts.ts";
import type { inspectionQuery, GroundedClaim, NarrationCheck } from "./read-contracts.ts";
import type { receiptView } from "./session-contracts.ts";

type Claim = z.infer<typeof GroundedClaim>;
type Receipt = z.infer<typeof receiptView>;
type Request = Extract<z.infer<typeof inspectionQuery>, { kind: "narration" }>;

export function groundedReceipt(record: DurableReceipt, transition: { image: TurnImage; worldChanged: boolean }) {
  const receipt = record.receipt;
  const generatedScene = record.bridge?.transition === "bridge.generate" ? record.bridge.scene : undefined;
  const world = transition.worldChanged || generatedScene ? transition.image.snapshot.world : undefined;
  const view = world && worldView(world);
  const notes = world && view ? receipt.narration_facts.flatMap((text) => worldNoteProof(text, world, receipt.revision, view) ?? []) : [];
  const evidence_id = "receipt:" + canonicalDigest([receipt.session_id, receipt.branch_id, receipt.generation_id, receipt.request_id]);
  const outcome: Claim[] = receipt.in_fiction_result === "unresolved" ? [] :
    [{ evidence_id, claim: { kind: "outcome", result: receipt.in_fiction_result } }];
  const distinct = new Map<string, Claim>(notes.map((note) => [canonicalJson(note), note]));
  if (generatedScene && view) {
    const room = view.entities.get(generatedScene.room_id);
    if (room?.kind === "location") {
      const created = { evidence_id: room.source,
        claim: { kind: "overlay.create", entity: room.id, entity_kind: "location", label: room.label } } satisfies Claim;
      distinct.set(canonicalJson(created), created);
    }
  }
  const genericOp = record.generic_remix?.proposal.operations[0];
  if (genericOp?.kind === "remix.navigate") {
    const navClaim = {
      evidence_id,
      claim: { kind: "remix.navigate", transition: genericOp.transition,
        ...(genericOp.target_id ? { target_id: genericOp.target_id } : {}) },
    } satisfies Claim;
    distinct.set(canonicalJson(navClaim), navClaim);
  }
  if (receipt.visibility === "player" && receipt.native_output.length > 0 &&
      (receipt.in_fiction_result === "unresolved" || record.generic_remix !== undefined)) {
    for (const text of receipt.native_output) {
      const bounded = text.slice(0, 4096);
      if (bounded.length > 0) {
        const nativeClaim = { evidence_id, claim: { kind: "native.output", text: bounded } } satisfies Claim;
        distinct.set(canonicalJson(nativeClaim), nativeClaim);
      }
    }
  }
  const claims = [...outcome, ...distinct.values()].slice(0, maxGroundedClaims);
  return { claims, notes: notes.map(({ claim }) => canonicalJson(claim)) };
}

function summary(receipt: Receipt, claims: Claim[]): string {
  const lines = [receipt.in_fiction_result === "success" ? "The action completed."
    : receipt.in_fiction_result === "failure" ? "The attempt failed."
      : "The turn completed; inspect the native output for the in-fiction result."];
  for (const { claim } of claims) {
    switch (claim.kind) {
      case "speech": lines.push(claim.speaker + " said: “" + claim.text + "”"); break;
      case "overlay.create": lines.push(claim.label + (receipt.bridge?.transition === "bridge.generate"
        ? " is ready beyond the pedestal." : " appeared in the scene.")); break;
      case "overlay.connect": lines.push("A passage connects " + claim.from + " to " + claim.to + "."); break;
      case "inventory.transfer": lines.push(claim.item + " changed hands."); break;
      case "offer.created": lines.push(claim.giver + " offered " + claim.item + "."); break;
      case "remix.navigate": lines.push("Remix action (" + claim.transition + (claim.target_id ? ": " + claim.target_id : "") + ") was recorded."); break;
      case "native.output":
      case "outcome": break;
    }
  }
  return lines.join("\n");
}

export function checkNarration(receipt: Receipt | undefined, proposed: Request["claims"]): z.infer<typeof NarrationCheck> {
  const allowed = receipt?.grounded_claims;
  if (!receipt || !allowed?.length) return { status: "UNRESOLVED", defects: [],
    fallback: { summary: "The committed evidence for that narration is unavailable.", native_output: [], claims: [] } };
  const keys = new Set(allowed.map(canonicalJson));
  const defects = proposed.flatMap((entry, index) => keys.has(canonicalJson(entry)) ? [] : [{ index, code: "UNSUPPORTED_CLAIM" as const }]);
  return { status: proposed.length === 0 || defects.length > 0 ? "FALLBACK" : "GROUNDED", defects,
    fallback: { summary: summary(receipt, allowed), native_output: receipt.native_output, claims: allowed } };
}
