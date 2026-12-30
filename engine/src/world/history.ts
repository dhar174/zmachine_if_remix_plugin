
import { z } from "zod";
import { canonicalDigest, canonicalJson } from "../contracts.ts";
import type { CanonicalValue, Json } from "../contracts.ts";
import type { DurableReceipt, TurnImage } from "../turn/contracts.ts";
import type { TurnBudget } from "../turn/limits.ts";
import { isNativeStory, nativePayload } from "../native/checkpoint.ts";
import { nativeInventoryPlanningEntities, projectRelocation, relocationDeclaredEffects, relocationEffects } from "../native/relocation.ts";
import { previewPolicy } from "../policy/policy-resolver.ts";
import { hasRelocationEvent, NativeRelocationEvent } from "../native/relocation-contract.ts";
import { isGenericNative } from "../native/generic.ts";
import { nativeReceiptMatches } from "../native/profiles.ts";
import { operationTime, proposalOperations } from "../policy/resolver-contracts.ts";
import type { ResolverProposal } from "../policy/resolver-contracts.ts";
import { remixStateRef, validWorld } from "./model.ts";
import { runWorldPlan, WorldOperationError } from "./operations.ts";
import { isBridgeAction, pedestalRegion } from "../turn/bridge-contracts.ts";
import { bridgeImageValid, bridgeReceipt, bridgeTransition, sameFrozenNative } from "../turn/extension-bridge.ts";
import { OpeningPresentationEvent, openingPresentationCapability, openingPresentationFields } from "../turn/presentation-contracts.ts";
import { GenericRemixEvent, GenericRemixPlanningSnapshot, isGenericRemixAction, isGenericRemixEditorAction } from "../turn/generic-remix-contracts.ts";
import { applyGenericRemixTransition, genericRemixCapabilityFor,
  historicalGenericRemixNativeAdvanceConsistent, resolveGenericRemixReplayMode } from "../turn/generic-remix.ts";
import { genericOpeningView } from "../turn/execution.ts";
import { canPinSpoolThread, isSpoolThreadAction, releaseSpoolThreadAfterNative } from "../turn/spool-thread.ts";
import { interactionAnchorDigest, interactionEventBody, interactionFacts, interactionTime, isInteractiveRemix,
  planGenericRemixInteraction } from "../turn/generic-remix-interactions.ts";

const same = (left: CanonicalValue, right: CanonicalValue) => canonicalJson(left) === canonicalJson(right);
const prefix = <T extends CanonicalValue>(old: T[], next: T[]) => same(old, next.slice(0, old.length));

// These are the current native and legacy fixture events that can accompany
// an unchanged world. A world-changing turn uses the overlay route exclusively.
const legacyEvent = z.discriminatedUnion("kind", [
  NativeRelocationEvent,
  z.strictObject({ kind: z.literal("assignment"), field: z.string() }),
  z.strictObject({ kind: z.literal("inventory_transfer"), item: z.string() }),
  z.strictObject({ kind: z.literal("native_attempt"), counter: z.int().nonnegative(), draw: z.int().nonnegative() }),
  z.strictObject({ kind: z.literal("native_timer"), event: z.literal("chime"), turn: z.int().nonnegative() }),
  z.strictObject({ kind: z.literal("native_ending"), outcome: z.literal("won") }),
]);

type WorldTurn = { proposal: ResolverProposal; mode: "PLAY" | "EDITOR"; durableDigest?: string | undefined };

export function receiptWorldTurn(record: DurableReceipt | null | undefined, durableDigest?: string): WorldTurn | undefined {
  if (record?.world_proposal) {
    return { proposal: record.world_proposal, mode: record.receipt.visibility === "owner" ? "EDITOR" : "PLAY", durableDigest };
  }
}

type GenericRemixTurn = {
  proposal: ResolverProposal;
  anchor: Pick<GenericRemixPlanningSnapshot, "location_scope" | "anchor_id" | "persists_on_revisit" | "native_room_name">;
};

export function worldTransitionValid(previous: TurnImage | undefined, image: TurnImage,
  rows: readonly Json[], request: DurableReceipt["receipt"]["request_id"] | undefined, turn?: WorldTurn, budget?: TurnBudget,
  genericRemix?: GenericRemixTurn): boolean {
  const world = image.snapshot.world;
  const prior = previous?.snapshot.world;
  const nextBridge = image.checkpoint.bridge;
  const priorBridge = previous?.checkpoint.bridge;
  const operations = turn?.proposal.operations;
  const action = operations?.[0];
  if (image.snapshot.extension_anchor || !bridgeImageValid(image)) return false;
  if (genericRemix && genericRemix.proposal.operations.length !== 1) return false;
  if (action && isBridgeAction(action)) {
    if (!previous || !turn || !nextBridge || !world || operations?.length !== 1 || !request ||
        turn.proposal.amendment || image.amendment || (budget && budget.remaining() <= 0)) return false;
    const { proposal, mode, durableDigest } = turn;
    const { head } = previous.snapshot;
    const digest = canonicalDigest(proposal);
    const old = previous.checkpoint;
    const next = image.checkpoint;
    if (proposal.owner_id !== head.owner_id || proposal.mode !== mode || proposal.request_id !== request ||
        proposal.expected_revision !== old.revision || proposal.expected_policy_revision !== old.policy_revision ||
        next.revision !== old.revision + 1 || next.policy_revision !== old.policy_revision ||
        next.policy_ref !== old.policy_ref || next.clocks.overlay !== old.clocks.overlay ||
        !sameFrozenNative(previous, image) || !same(previous.snapshot.entities, image.snapshot.entities) ||
        !same(previous.snapshot.policy, image.snapshot.policy) || !same(previous.snapshot.history, image.snapshot.history) ||
        !same(previous.snapshot.applicability, image.snapshot.applicability) ||
        !same(previous.snapshot.world_dependencies ?? [], image.snapshot.world_dependencies ?? [])) return false;
    if (durableDigest !== undefined && (digest !== durableDigest || proposal.session_id !== head.session_id ||
        proposal.branch_id !== head.branch_id || proposal.generation_id !== head.generation_id)) return false;
    const regions = !priorBridge && !previous.snapshot.regions.includes(pedestalRegion)
      ? [...previous.snapshot.regions, pedestalRegion] : previous.snapshot.regions;
    const replay = bridgeTransition(previous, proposal, digest, mode, action);
    return replay !== undefined && same(replay.bridge, nextBridge) && same(replay.world, world) &&
      same(replay.events, [...rows]) && same(image.snapshot.regions, regions) &&
      image.checkpoint.remix_state_ref === remixStateRef(image.snapshot.entities, world) &&
      validWorld(world, next.revision, regions, image.snapshot.entities.map(({ id }) => id)) &&
      (!budget || budget.remaining() > 0);
  }
  if (operations?.some(isBridgeAction) || rows.some((row) =>
    row !== null && typeof row === "object" && !Array.isArray(row) && typeof row.kind === "string" && isBridgeAction({ kind: row.kind }))) return false;
  if (!same(priorBridge ?? null, nextBridge ?? null)) return false;
  const paused = priorBridge?.owner === "remix";
  const overlayDelta = previous ? image.checkpoint.clocks.overlay - previous.checkpoint.clocks.overlay : 0;
  if (priorBridge && previous) {
    if (paused ? !sameFrozenNative(previous, image) : overlayDelta !== 0) return false;
  }
  if (!world) return !prior && turn === undefined;
  if (previous && !prior) return false;
  const { checkpoint, snapshot } = image;
  const revision = checkpoint.revision;
  if (checkpoint.remix_state_ref !== remixStateRef(snapshot.entities, world) ||
      !validWorld(world, revision, snapshot.regions, snapshot.entities.map(({ id }) => id))) return false;
  if (!prior) return turn === undefined && world.version === "1.0.0" && world.events.length === 1 &&
    rows.every((row) => legacyEvent.safeParse(row).success);
  if (!prefix(prior.events, world.events) ||
      !same(previous?.snapshot.world_dependencies ?? [], snapshot.world_dependencies ?? [])) return false;
  const delta = world.events.slice(prior.events.length);
  if (delta.length === 0) return turn === undefined && same(prior, world) && (!paused || overlayDelta === 0) && rows.every((row) => {
    const parsed = legacyEvent.safeParse(row);
    return parsed.success && (!paused || parsed.data.kind === "assignment");
  });
  if (!request || priorBridge?.owner === "native" || !same(delta, [...rows]) ||
      delta.some((entry) => entry.kind === "seed" || entry.revision !== revision || entry.request !== request)) return false;

  if (world.version === "2.0.0" || paused) {
    const first = delta[0];
    if (!turn || !previous || !first || first.kind === "seed" || previous.checkpoint.revision + 1 !== revision) return false;
    const { proposal, mode, durableDigest } = turn;
    const { head } = previous.snapshot;
    const digest = canonicalDigest(proposal);
    if (proposal.owner_id !== head.owner_id || proposal.mode !== mode || proposal.request_id !== request ||
        proposal.expected_revision !== head.expected_revision || proposal.expected_policy_revision !== head.expected_policy_revision ||
        !same(proposal.amendment?.compiled ?? null, image.amendment) || digest !== first.proposal) return false;
    if (durableDigest !== undefined && (digest !== durableDigest || proposal.session_id !== head.session_id ||
        proposal.branch_id !== head.branch_id || proposal.generation_id !== head.generation_id)) return false;
    const planned = proposalOperations(proposal);
    if (paused) {
      const time = operationTime(mode, planned);
      if (time === "native" || overlayDelta !== (time === "overlay" ? 1 : 0)) return false;
    }
    // Portable relocation changes storage scope. Recompute fictional event IDs using the original producing generation.
    const originalHead = { ...head, generation_id: proposal.generation_id };
    try {
      const replay = runWorldPlan({ ...previous.snapshot, head: originalHead }, {
        head: originalHead, world_mode: mode, request_id: request, proposal_digest: digest,
        operations: planned.map((operation) => ({ operation })),
      }, { budget });
      return replay !== undefined && same(replay.events, delta) && same(replay.world, world);
    } catch (error) {
      if (error instanceof WorldOperationError) return false;
      throw error;
    }
  }
  if (prior.version === "2.0.0" || turn) return false;
  if (world.player !== prior.player ||
      !prefix(prior.entities, world.entities) || !prefix(prior.exits, world.exits) ||
      !prefix(prior.beliefs, world.beliefs) || world.facts.length < prior.facts.length) return false;
  const newFacts = world.facts.slice(prior.facts.length);
  for (const [index, entry] of prior.facts.entries()) {
    const next = world.facts[index];
    if (!next || !same(entry, { ...next, until: entry.until })) return false;
    if (entry.until !== next.until &&
        (entry.until !== null || next.until !== revision ||
          !newFacts.some((fact) => fact.subject === entry.subject && fact.field === entry.field && fact.from === revision))) return false;
  }
  const sources = new Set(delta.map(({ id }) => id));
  return [...world.entities.slice(prior.entities.length), ...world.exits.slice(prior.exits.length),
    ...world.beliefs.slice(prior.beliefs.length), ...newFacts].every(({ source }) => sources.has(source));
}

function nativeRelocationAllowed(previous: TurnImage, record: DurableReceipt, event: z.infer<typeof NativeRelocationEvent>) {
  const operation = { kind: "native.relocate" as const, item_id: event.item_id, destination_id: event.to_id };
  const native = projectRelocation(previous, operation, "history");
  if (!native.ok) return false;
  const entities = nativeInventoryPlanningEntities(previous.snapshot.entities,
    nativePayload.parse(previous.native).checkpoint, relocationEffects);
  if (!entities.ok) return false;
  // A portable receipt carries prior provenance. Revalidate its policy
  // footprint without creating or reusing a historical browser approval.
  const { head } = previous.snapshot;
  const observed = previewPolicy({ ...previous.snapshot, mode: "EDITOR", entities: entities.value, native: native.value }, {
    ...head, version: "1.0.0", request_id: record.receipt.request_id, mode: "EDITOR",
    operations: [operation], declared_effects: relocationDeclaredEffects, amendment: null,
  });
  return observed.ok && observed.preview.route === "native" && observed.preview.time === "none";
}

function interactiveTransitionValid(previous: TurnImage | undefined, image: TurnImage, rows: readonly Json[],
  record: DurableReceipt, durableDigest?: string): boolean {
  const gr = record.generic_remix;
  const action = gr?.proposal.operations[0];
  if (!previous || !gr || !action || !isInteractiveRemix(action) ||
      (gr.semantics !== "interactive-v1" && gr.semantics !== "interactive-v2") ||
      !isGenericNative(previous.checkpoint) || !isGenericNative(image.checkpoint) ||
      gr.proposal.operations.length !== 1 || gr.proposal.amendment || image.amendment !== null ||
      record.bridge || record.world_proposal || record.input !== undefined || rows.length !== 1) return false;

  const { receipt } = record;
  const { proposal, anchor } = gr;
  const anchorDigest = interactionAnchorDigest(previous, anchor);
  if (proposal.interaction_anchor_digest !== anchorDigest) return false;
  const { head } = previous.snapshot;
  const old = previous.checkpoint;
  const next = image.checkpoint;
  const digest = canonicalDigest(proposal);
  const mode = action.kind === "remix.rule" ? "EDITOR" : "PLAY";
  if (receipt.request_id !== proposal.request_id || receipt.visibility !== (mode === "EDITOR" ? "owner" : "player") ||
      proposal.mode !== mode || (durableDigest !== undefined && durableDigest !== digest) ||
      receipt.owner_id !== head.owner_id || receipt.session_id !== head.session_id || receipt.branch_id !== head.branch_id ||
      receipt.generation_id !== head.generation_id || receipt.pre_checkpoint !== old.checkpoint_id ||
      receipt.post_checkpoint !== next.checkpoint_id || receipt.revision !== next.revision ||
      receipt.policy_revision !== next.policy_revision || next.policy_revision !== old.policy_revision ||
      next.revision !== old.revision + 1 || next.policy_ref !== old.policy_ref ||
      !same(previous.snapshot.policy, image.snapshot.policy) ||
      !same(previous.snapshot.history, image.snapshot.history) ||
      !same(previous.snapshot.applicability, image.snapshot.applicability) ||
      !same(previous.snapshot.regions, image.snapshot.regions) ||
      !same(previous.snapshot.entities, image.snapshot.entities) ||
      !same(previous.snapshot.world_dependencies ?? [], image.snapshot.world_dependencies ?? []) ||
      !sameFrozenNative(previous, image) ||
      !same(previous.opening_presentation ?? null, image.opening_presentation ?? null)) return false;

  // Verify historical policy without reviving the Editor grant. At publication
  // the service requires exact authority in addition to this policy decision.
  const policy = previewPolicy({
    ...previous.snapshot, mode, trigger: "player_attempt",
    generic_remix: { ...anchor, eligible: true, interaction_anchor_digest: anchorDigest, interaction_semantics: gr.semantics,
      ...(action.kind === "remix.interact" && isSpoolThreadAction(action) && canPinSpoolThread(previous)
        ? { spool_thread_ready: true as const } : {}),
      ...(previous.generic_remix ? { state: previous.generic_remix } : {}) },
  }, proposal);
  if (!policy.ok || !same(record.capability_ids, [...policy.preview.trace.capability_ids]) ||
      !same(record.rule_ids, [...policy.preview.trace.rule_ids])) return false;
  const replay = planGenericRemixInteraction(previous, action, { requestId: proposal.request_id, mode, anchor, semantics: gr.semantics });
  if (!replay.ok) return false;
  const candidate = replay.value;
  const time = interactionTime(candidate) === "overlay" ? 1 : 0;
  return next.clocks.overlay === old.clocks.overlay + time && next.clocks.policy === old.clocks.policy &&
    receipt.time_cost === time && receipt.native_output.length === 0 &&
    receipt.in_fiction_result === candidate.outcome && same(receipt.event_ids, [candidate.eventId]) &&
    same(receipt.warnings, policy.preview.trace.semantic.filter(({ outcome }) => outcome === "best_effort")
      .map(({ rule_id }) => "Best-effort judgment: " + rule_id)) &&
    same(receipt.narration_facts, interactionFacts(candidate)) &&
    same(image.generic_remix ?? null, candidate.nextState ?? null) &&
    next.remix_state_ref === remixStateRef(image.snapshot.entities, undefined, image.opening_presentation, candidate.nextState) &&
    same(rows[0]!, z.json().parse(JSON.parse(JSON.stringify(interactionEventBody(candidate)))));
}

export function persistedTransitionValid(previous: TurnImage | undefined, image: TurnImage,
  rows: readonly Json[], record: DurableReceipt | null | undefined, durableDigest?: string): boolean {
  const prior = previous?.checkpoint;
  const current = image.checkpoint;
  if (prior && (isNativeStory(prior.story_sha256) || isNativeStory(current.story_sha256) || isGenericNative(prior) || isGenericNative(current)) &&
      (prior.story_sha256 !== current.story_sha256 || prior.runtime_build !== current.runtime_build ||
        prior.adapter_build !== current.adapter_build || prior.checkpoint_format !== current.checkpoint_format)) return false;
  if (!worldTransitionValid(previous, image, rows, record?.receipt.request_id, receiptWorldTurn(record, durableDigest), undefined,
      record?.generic_remix)) return false;
  if (!record && previous && isGenericNative(current)) {
    return rows.length === 0 && same(previous.native, image.native) && same(previous.checkpoint.clocks, current.clocks) &&
      prior?.policy_ref === current.policy_ref && same(previous.checkpoint.native_state, current.native_state) &&
      prior?.remix_state_ref === current.remix_state_ref &&
      same(previous.opening_presentation ?? null, image.opening_presentation ?? null) &&
      same(previous.generic_remix ?? null, image.generic_remix ?? null);
  }
  if (!record) return !hasRelocationEvent(rows) && (!image.checkpoint.bridge || previous !== undefined && sameFrozenNative(previous, image) &&
    previous.checkpoint.clocks.overlay === image.checkpoint.clocks.overlay);
  if (record.generic_native_advance && (!isGenericNative(current) || record.generic_remix ||
      record.capability_ids.includes(openingPresentationCapability))) return false;
  if (record.opening_presentation_semantics && (!isGenericNative(current) ||
      !record.capability_ids.includes(openingPresentationCapability))) return false;
  if (isGenericNative(current) && rows.length === 1 && OpeningPresentationEvent.safeParse(rows[0]).success) {
    const event = OpeningPresentationEvent.parse(rows[0]);
    const presentation = image.opening_presentation;
    if (!presentation?.active || !genericOpeningView(image) ||
        !same(openingPresentationFields(presentation), openingPresentationFields(event)) ||
        record.capability_ids.length !== 1 || record.capability_ids[0] !== openingPresentationCapability ||
        record.rule_ids.length > 0 || record.bridge || record.world_proposal || record.generic_remix ||
        record.receipt.visibility !== "owner" || record.receipt.in_fiction_result !== "success" ||
        record.receipt.time_cost !== 0 || record.receipt.native_output.length > 0 ||
        record.receipt.narration_facts.length > 0 || image.amendment !== null ||
        current.policy_revision !== 0 || current.clocks.native !== 0) return false;
    if (!record.opening_presentation_semantics &&
        (current.clocks.overlay !== 0 || current.clocks.policy !== "native_running")) return false;
    if (!previous) return current.revision === 1 && image.generic_remix === undefined &&
      current.clocks.overlay === 0 && current.clocks.policy === "native_running";
    return isGenericNative(previous.checkpoint) && previous.opening_presentation?.active === true &&
      current.revision === previous.checkpoint.revision + 1 &&
      same(previous.native, image.native) && same(previous.checkpoint.native_state, current.native_state) &&
      same(previous.checkpoint.clocks, current.clocks) && previous.checkpoint.policy_ref === current.policy_ref &&
      same(previous.generic_remix ?? null, image.generic_remix ?? null) &&
      !same(previous.opening_presentation, presentation);
  }
  const genericAction = record.generic_remix?.proposal.operations[0];
  if (record.generic_remix?.semantics === "interactive-v2" ||
      (genericAction && isInteractiveRemix(genericAction) &&
        (genericAction.kind !== "remix.navigate" || record.generic_remix?.semantics === "interactive-v1" ||
          record.generic_remix?.proposal.interaction_anchor_digest !== undefined))) {
    return interactiveTransitionValid(previous, image, rows, record, durableDigest);
  }
  if (isGenericNative(current) && rows.length === 1 && GenericRemixEvent.safeParse(rows[0]).success) {
    const gr = record.generic_remix;
    const action = gr?.proposal.operations[0];
    if (!gr || gr.proposal.operations.length !== 1 || !action || !isGenericRemixAction(action) ||
        record.bridge || record.world_proposal || record.rule_ids.length > 0 ||
        record.capability_ids.length !== 1 || record.capability_ids[0] !== genericRemixCapabilityFor(action) ||
        gr.proposal.request_id !== record.receipt.request_id || image.amendment !== null ||
        current.policy_revision !== 0 || current.clocks.native !== 0) return false;
    if (!gr.semantics && (previous?.generic_remix?.suspended_checkpoints?.length ||
        image.generic_remix?.suspended_checkpoints?.length)) return false;
    const editor = isGenericRemixEditorAction(action);
    const unresolvedInteraction = action.kind === "remix.navigate" && action.transition === "interact" &&
      record.receipt.in_fiction_result === "unresolved";
    if (record.receipt.visibility !== (editor ? "owner" : "player") || gr.proposal.mode !== (editor ? "EDITOR" : "PLAY") ||
        (record.receipt.in_fiction_result !== "success" && !unresolvedInteraction) || record.receipt.native_output.length > 0) return false;
    const simulatedBefore = previous ?? {
      checkpoint: {
        story_sha256: current.story_sha256,
        revision: 0,
        checkpoint_format: current.checkpoint_format,
        native_state: current.native_state,
        clocks: { policy: "native_running" as const },
      },
    };
    if (previous) {
      if (!isGenericNative(previous.checkpoint) || current.revision !== previous.checkpoint.revision + 1 ||
          !same(previous.native, image.native) || !same(previous.checkpoint.native_state, current.native_state) ||
          previous.checkpoint.policy_ref !== current.policy_ref) return false;
    } else if (current.revision !== 1 || action.kind === "remix.navigate") {
      return false;
    }
    const replayMode = resolveGenericRemixReplayMode(gr.semantics);
    const replay = applyGenericRemixTransition(simulatedBefore, action, gr.anchor, canonicalDigest(gr.proposal),
      replayMode.transitionSemantics);
    if (!replay.ok) return false;
    if (unresolvedInteraction && !same(record.receipt.narration_facts, replay.value.facts)) return false;
    const expectedOverlay = (previous?.checkpoint.clocks.overlay ?? 0) + (replay.value.time === "overlay" ? 1 : 0);
    const expectedPresentation = !replayMode.preservesOpeningOnOverlay && replay.value.time === "overlay" && previous?.opening_presentation
      ? { ...previous.opening_presentation, active: false } : previous?.opening_presentation;
    const nextPolicy = action.kind === "remix.navigate" && (action.transition === "enter" || action.transition === "move")
      ? "native_paused" : action.kind === "remix.navigate" && action.transition === "return"
        ? "native_running" : simulatedBefore.checkpoint.clocks.policy;
    return rows[0] !== undefined && same(rows[0], JSON.parse(JSON.stringify(replay.value.event)) as Json) &&
      same(image.generic_remix ?? null, replay.value.nextState ?? null) &&
      same(image.opening_presentation ?? null, expectedPresentation ?? null) &&
      current.clocks.overlay === expectedOverlay &&
      current.clocks.policy === nextPolicy &&
      record.receipt.time_cost === (replay.value.time === "overlay" ? 1 : 0);
  }
  if (isGenericNative(current)) {
    if (record.capability_ids.includes(openingPresentationCapability) || record.generic_remix !== undefined) return false;
    if (!record.generic_native_advance && (previous?.generic_remix?.suspended_checkpoints?.length ||
        image.generic_remix?.suspended_checkpoints?.length)) return false;
    const expectedPresentation = previous?.opening_presentation
      ? { ...previous.opening_presentation, active: false } : undefined;
    if (!same(image.opening_presentation ?? null, expectedPresentation ?? null)) return false;
    const released = record.generic_native_advance === "preserve-v3";
    const priorRemix = released ? releaseSpoolThreadAfterNative(previous?.generic_remix, image) : previous?.generic_remix;
    if ((released && priorRemix === previous?.generic_remix) ||
        !historicalGenericRemixNativeAdvanceConsistent(priorRemix, image.generic_remix,
          record.generic_native_advance === "preserve-v3" ? "preserve-v2" : record.generic_native_advance)) return false;
  }
  if (!nativeReceiptMatches(previous, image, record, rows)) return false;
  const relocation = NativeRelocationEvent.safeParse(rows[0]);
  if (relocation.success && (!previous || !nativeRelocationAllowed(previous, record, relocation.data))) return false;
  const first = record.world_proposal?.operations[0];
  const transition = first && isBridgeAction(first) ? first.kind : undefined;
  const expected = bridgeReceipt(previous, image, transition);
  if (!same(expected ?? null, record.bridge ?? null)) return false;
  if (!expected) return true;
  return record.receipt.time_cost === expected.clocks.native_delta + expected.clocks.overlay_delta &&
    (previous?.checkpoint.bridge?.owner !== "remix" || record.receipt.native_output.length === 0) &&
    (!transition || record.receipt.native_output.length === 0 && record.receipt.narration_facts.length === 0 &&
      record.receipt.in_fiction_result === "success");
}
