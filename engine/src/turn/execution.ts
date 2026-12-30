import { randomUUID } from "node:crypto";
import { z } from "zod";
import { relocationCapability } from "../native/relocation-contract.ts";
import { CombinedCheckpoint, DirectiveBundle, HeadExpectation, Revision, canonicalDigest, canonicalJson } from "../contracts.ts";
import type { Json } from "../contracts.ts";
import type { Result } from "../ports.ts";
import type { EffectPlan, ResolverProposal, ResolverSnapshot } from "../policy/resolver-contracts.ts";
import { effectKey } from "../policy/resolver-effects.ts";
import { TurnImage, failure, limits, ok } from "./contracts.ts";
import { remixStateRef, validWorld } from "../world/model.ts";
import { worldTransitionValid } from "../world/history.ts";
import type { TurnBudget } from "./limits.ts";
import { runWorldPlan, WorldOperationError } from "../world/operations.ts";
import type { Execution, TurnExecutor } from "./contracts.ts";
import { isBridgeAction, pedestalCapability, pedestalRegion } from "./bridge-contracts.ts";
import { bridgeImageValid, bridgeTransition } from "./extension-bridge.ts";
import { isGenericNative, genericView } from "../native/generic.ts";
import { nativePayload } from "../native/checkpoint.ts";
import { mergeOpeningPresentation, openingPresentationCapability } from "./presentation-contracts.ts";
import type { OpeningPresentationState } from "./presentation-contracts.ts";
import { GenericRemixPlanningSnapshot, GenericRemixState, isGenericRemixAction, isGenericRemixEditorAction } from "./generic-remix-contracts.ts";
import { applyGenericRemixTransition, genericRemixCapabilityFor, genericRemixImageValid,
  genericRemixNativeAdvanceConsistent } from "./generic-remix.ts";

import { releaseSpoolThreadAfterNative } from "./spool-thread.ts";
import { interactionAnchorDigest, interactionEffects, interactionEventBody, interactionFacts, interactionTime,
  isInteractiveRemix, planGenericRemixInteraction } from "./generic-remix-interactions.ts";

export function supported(plan: EffectPlan): boolean {
  const { operations } = plan;
  const first = operations[0];
  if (first && isBridgeAction(first.operation)) {
    return operations.length === 1 && plan.route === "bridged" && plan.time === "none" &&
      !plan.world_mode && !plan.amendment && first.capability_ids.includes(pedestalCapability);
  }
  if (first?.operation.kind === "native.relocate") {
    return operations.length === 1 && plan.route === "native" && plan.time === "none" &&
      !plan.world_mode && !plan.amendment && first.capability_ids.includes(relocationCapability);
  }
  if (first?.operation.kind === "presentation.opening") {
    return operations.length === 1 && plan.route === "remix" && plan.time === "none" &&
      !plan.world_mode && !plan.amendment && first.capability_ids.includes(openingPresentationCapability);
  }
  if (first && isGenericRemixAction(first.operation)) {
    const action = first.operation;
    const expectedTime = action.kind === "remix.navigate" && action.transition === "interact" ? "overlay" : "none";
    const timeSupported = action.kind === "remix.interact" ? plan.time !== "native" : plan.time === expectedTime;
    return operations.length === 1 && plan.route === "remix" && timeSupported &&
      !plan.world_mode && !plan.amendment && first.capability_ids.includes(genericRemixCapabilityFor(first.operation));
  }
  if (plan.world_mode) return plan.route === "remix" && operations.length <= limits.operations;
  return operations.length <= limits.operations && operations.every(({ operation, effects }) => {
    if (operation.kind === "inventory.transfer") {
      const { item, from, to } = operation;
      return [item, from, to].every((id) => id.startsWith("remix:")) && effects.length === 3 &&
        effects.every(({ entity_id, field, change }) => change === "write" &&
          (entity_id === item ? field === "inventory:holder" :
            (entity_id === from || entity_id === to) && field === "inventory:contents"));
    }
    return operation.kind === "native.line" || operation.kind === "native.character" ||
      operation.kind === "remix.assign" || operation.kind === "inspect.entity";
  });
}

const invalidEffect = () => failure("VALIDATION_FAILED", "Observed effects or postconditions differ from the verified turn.");

/** The generic checkpoint's unchanged opening prompt, or undefined when it is not a supported opening. */
export function genericOpeningView(image: TurnImage) {
  try {
    if (!isGenericNative(image.checkpoint)) return undefined;
    const payload = nativePayload.parse(image.native);
    const view = genericView(payload.checkpoint);
    return "generic" in payload.opening && view.pending.kind !== "halted" && view.observation.input === null ? view : undefined;
  } catch { return undefined; }
}

/** True before the first native input of a generic Modified branch. A draft has no presentation yet. */
export function isGenericOpeningActive(image: TurnImage): boolean {
  if (!genericOpeningView(image)) return false;
  return image.opening_presentation === undefined ? image.checkpoint.revision === 0 : image.opening_presentation.active;
}

export function executeOpeningPresentation(before: TurnImage, plan: EffectPlan, proposal: ResolverProposal): Result<Execution> {
  const first = plan.operations[0];
  const action = first?.operation;
  if (!first || action?.kind !== "presentation.opening" || !supported(plan) ||
      plan.proposal_digest !== canonicalDigest(proposal) || canonicalJson(plan.head) !== canonicalJson(before.snapshot.head) ||
      proposal.operations.length !== 1 || canonicalJson(proposal.operations[0]!) !== canonicalJson(action) ||
      !isGenericOpeningActive(before)) return invalidEffect();
  const next = mergeOpeningPresentation(before.opening_presentation, action);
  if (!next) return invalidEffect();
  return ok({ native: before.native, pending: before.checkpoint.native_state.pending_input, entities: before.snapshot.entities,
    effects: first.effects, time_cost: 0, outcome: "success", output: [], facts: [], opening_presentation: next,
    events: [{ kind: "presentation.opening", ...(next.name !== undefined ? { name: next.name } : {}),
      ...(next.description !== undefined ? { description: next.description } : {}) }] });
}

export function executeGenericRemix(before: TurnImage, plan: EffectPlan, proposal: ResolverProposal,
  anchor: Pick<GenericRemixPlanningSnapshot, "location_scope" | "anchor_id" | "persists_on_revisit" | "native_room_name">): Result<Execution> {
  const first = plan.operations[0];
  const action = first?.operation;
  if (!first || !action || !isGenericRemixAction(action) || !supported(plan) ||
      plan.proposal_digest !== canonicalDigest(proposal) || canonicalJson(plan.head) !== canonicalJson(before.snapshot.head) ||
      proposal.operations.length !== 1 || canonicalJson(proposal.operations[0]!) !== canonicalJson(action) ||
      proposal.mode !== (isGenericRemixEditorAction(action) ? "EDITOR" : "PLAY")) return invalidEffect();
  if (isInteractiveRemix(action)) {
    if (proposal.interaction_anchor_digest !== interactionAnchorDigest(before, anchor)) return invalidEffect();
    const next = planGenericRemixInteraction(before, action, { requestId: proposal.request_id, mode: proposal.mode, anchor });
    if (!next.ok) return next;
    const candidate = next.value;
    const effects = interactionEffects(candidate);
    if (plan.time !== interactionTime(candidate) ||
        canonicalJson(effects.map(effectKey).sort()) !== canonicalJson(first.effects.map(effectKey).sort())) return invalidEffect();
    return ok({
      native: before.native, pending: before.checkpoint.native_state.pending_input, entities: before.snapshot.entities,
      effects, time_cost: 0, outcome: candidate.outcome, output: [], facts: interactionFacts(candidate),
      ...(candidate.nextState ? { generic_remix: candidate.nextState } : {}),
      events: [z.json().parse(JSON.parse(JSON.stringify(interactionEventBody(candidate))))],
      event_ids: [candidate.eventId],
    });
  }
  const next = applyGenericRemixTransition(before, action, anchor, plan.proposal_digest);
  if (!next.ok) return next;
  return ok({
    native: before.native, pending: before.checkpoint.native_state.pending_input, entities: before.snapshot.entities,
    effects: first.effects, time_cost: next.value.time_cost, outcome: next.value.outcome,
    output: next.value.output, facts: next.value.facts,
    ...(next.value.nextState ? { generic_remix: next.value.nextState } : {}),
    events: [z.json().parse(JSON.parse(JSON.stringify(next.value.event)))],
  });
}
const fits = (value: string, max: number) => Buffer.byteLength(value) <= max;
const presentValue = (surface: ResolverSnapshot["entities"][number]["surfaces"][number], value: Json) =>
  ({ ...surface, fact: { state: "present" as const, value, evidence_id: surface.fact.evidence_id } });

function nextPolicy(before: TurnImage, plan: EffectPlan) {
  const { policy, applicability, history } = before.snapshot;
  if (!plan.amendment) return { policy, applicability, history };
  const { active_rules: rules, compiled, preferences } = plan.amendment;
  const { bundle } = compiled;
  const { generation_rules, invariants } = bundle.policy_amendment;
  // Initial subset approval still binds the compiled assignment and its source.
  // Publishing that assignment alone leaves the draft's policy snapshot intact.
  if (compiled.kind === "subset" && bundle.sources.every(({ origin }) => origin === "initial") &&
      bundle.world_patch.length > 0 && generation_rules.length === 0 && invariants.length === 0 &&
      bundle.preferences.length === 0 && bundle.unresolved.length === 0) {
    return { policy, applicability, history };
  }
  const sources = new Map(policy.sources.map((source) => [source.id, source]));
  for (const source of bundle.sources) {
    const prior = sources.get(source.id);
    if (prior && canonicalDigest(prior) !== canonicalDigest(source)) throw new Error("Amendment source ID already used.");
    sources.set(source.id, source);
  }
  const next = DirectiveBundle.parse({ ...policy, revision: policy.revision + 1, sources: [...sources.values()],
    world_patch: [], preferences, unresolved: [...policy.unresolved, ...bundle.unresolved], policy_amendment: { ...policy.policy_amendment,
      generation_rules: rules.flatMap(({ kind, ...rule }) => kind === "permission" ? [rule] : []),
      invariants: rules.flatMap(({ kind, ...rule }) => kind === "invariant" ? [rule] : []),
    } });
  return { policy: next, applicability: plan.amendment.applicability,
    history: [...history, ...compiled.lineage.map(({ old_rule }) => ({ id: old_rule.id, supersedes: old_rule.supersedes }))] };
}

export function executeWorld(before: TurnImage, plan: EffectPlan, budget?: TurnBudget): Result<Execution> {
  try {
    const result = runWorldPlan(before.snapshot, plan, { budget });
    if (!result || canonicalDigest(result.ruleSteps) !== canonicalDigest([...(plan.rule_steps ?? [])])) return invalidEffect();
    const effects = [...new Map([...plan.operations, ...result.ruleSteps]
      .flatMap(({ effects }) => effects.map((effect) => [effectKey(effect), effect] as const))).values()];
    return ok({ ...result, effects, entities: before.snapshot.entities, native: before.native,
      pending: before.checkpoint.native_state.pending_input, time_cost: 0, outcome: "success", output: [] });
  } catch (error) {
    if (error instanceof WorldOperationError) return failure(error.status, error.message);
    throw error;
  }
}

export function executeBridge(before: TurnImage, plan: EffectPlan, proposal: ResolverProposal): Result<Execution> {
  const first = plan.operations[0];
  if (!first || !isBridgeAction(first.operation) || !supported(plan) ||
      plan.proposal_digest !== canonicalDigest(proposal) ||
      canonicalJson(plan.head) !== canonicalJson(before.snapshot.head) ||
      proposal.operations.length !== 1 || canonicalJson(proposal.operations[0]!) !== canonicalJson(first.operation)) return invalidEffect();
  const next = bridgeTransition(before, proposal, plan.proposal_digest, proposal.mode, first.operation);
  if (!next) return failure("CAPABILITY_MISSING", "The pedestal connection is unavailable at this boundary.");
  return ok({ ...next, effects: first.effects, entities: before.snapshot.entities, native: before.native,
    pending: before.checkpoint.native_state.pending_input, time_cost: 0, outcome: "success", output: [], facts: [] });
}

export function buildImage(before: TurnImage, execution: Execution, plan: EffectPlan, executor: TurnExecutor,
  budget?: TurnBudget, proposal?: ResolverProposal,
  genericRemixAnchor?: Pick<GenericRemixPlanningSnapshot, "location_scope" | "anchor_id" | "persists_on_revisit" | "native_room_name">): Result<TurnImage> {
  const first = plan.operations[0]?.operation;
  const crossing = first !== undefined && isBridgeAction(first);
  const opening = first?.kind === "presentation.opening";
  const genericRemixOp = first !== undefined && isGenericRemixAction(first);
  const runNative = plan.time === "native" || first?.kind === "native.relocate";
  if (opening) {
    if (!proposal) return invalidEffect();
    const verified = executeOpeningPresentation(before, plan, proposal);
    if (!verified.ok) return verified;
    if (canonicalJson(z.json().parse(execution)) !== canonicalJson(z.json().parse(verified.value))) return invalidEffect();
  } else if (execution.opening_presentation !== undefined) return invalidEffect();
  if (genericRemixOp) {
    if (!proposal || !genericRemixAnchor) return invalidEffect();
    const verified = executeGenericRemix(before, plan, proposal, genericRemixAnchor);
    if (!verified.ok) return verified;
    if (canonicalJson(z.json().parse(execution)) !== canonicalJson(z.json().parse(verified.value))) return invalidEffect();
  } else if (execution.generic_remix !== undefined && !(runNative && isGenericNative(before.checkpoint))) {
    return invalidEffect();
  }
  if (crossing) {
    if (!proposal) return invalidEffect();
    const verified = executeBridge(before, plan, proposal);
    if (!verified.ok) return verified;
    if (canonicalJson(z.json().parse(execution)) !== canonicalJson(z.json().parse(verified.value))) return invalidEffect();
  } else if (execution.bridge) return invalidEffect();
  else if (plan.world_mode) {
    const verified = executeWorld(before, plan, budget);
    if (!verified.ok) return verified;
    if (canonicalDigest(z.json().parse(execution)) !== canonicalDigest(z.json().parse(verified.value))) return invalidEffect();
  } else if (execution.world !== undefined) return invalidEffect();
  if (runNative && isGenericNative(before.checkpoint)) {
    const expectedRemix = releaseSpoolThreadAfterNative(before.generic_remix, { checkpoint: before.checkpoint, native: execution.native });
    if (!genericRemixNativeAdvanceConsistent(expectedRemix, execution.generic_remix)) return invalidEffect();
  }
  if (!Number.isSafeInteger(execution.time_cost) || execution.time_cost < 0 ||
      (plan.time !== "native" && execution.time_cost !== 0) || execution.events.length > limits.events ||
      !fits(JSON.stringify([execution.output, execution.facts]), limits.output_bytes)) {
    return failure("ABORTED", "The isolated turn exceeded its execution or output budget.");
  }
  const expected = new Set([...plan.operations, ...(plan.rule_steps ?? [])].flatMap(({ effects }) => effects.map(effectKey)));
  const observed = execution.effects.map(effectKey);
  if (new Set(observed).size !== observed.length || observed.some((key) => !expected.has(key))) return invalidEffect();
  // Native adapters account for hidden fixture state as well as exposed native surfaces.
  if (runNative) {
    const verified = executor.verifyNative(structuredClone(before), structuredClone(execution), structuredClone(plan));
    if (!verified.ok) return verified;
  } else if (canonicalDigest(execution.native) !== canonicalDigest(before.native) ||
      canonicalDigest(execution.pending) !== canonicalDigest(before.checkpoint.native_state.pending_input) || execution.output.length) {
    return invalidEffect();
  }
  const indexed = new Map(execution.entities.map((entity) => [entity.id, entity]));
  if (indexed.size !== execution.entities.length || indexed.size !== before.snapshot.entities.length) return invalidEffect();
  const assignments = new Map<string, Json>();
  const state = new Map(before.snapshot.entities.map((entity) => [entity.id, entity]));
  for (const { operation } of plan.world_mode ? [] : plan.operations) {
    if (operation.kind === "remix.assign") assignments.set(canonicalJson([operation.entity_id, operation.field]), operation.value);
    if (operation.kind === "inventory.transfer") {
      const { item, from, to } = operation;
      assignments.set(canonicalJson([item, "inventory:holder"]), to);
      for (const carrier of [from, to]) {
        const fact = state.get(carrier)?.surfaces.find(({ field }) => field === "inventory:contents")?.fact;
        if (fact?.state !== "present" || !Array.isArray(fact.value)) return invalidEffect();
        const contents = carrier === from ? fact.value.filter((value) => value !== item) : [...fact.value, item];
        assignments.set(canonicalJson([carrier, "inventory:contents"]), contents);
      }
    }
  }
  let verifiedWrites = 0;
  for (const entity of before.snapshot.entities) {
    const proposed = indexed.get(entity.id);
    if (!proposed || proposed.surfaces.length !== entity.surfaces.length ||
        canonicalDigest({ ...proposed, surfaces: [] }) !== canonicalDigest({ ...entity, surfaces: [] })) return invalidEffect();
    const fields = new Map(proposed.surfaces.map((surface) => [surface.field, surface]));
    for (const surface of entity.surfaces) {
      const after = fields.get(surface.field);
      if (!after) return invalidEffect();
      const key = canonicalJson([entity.id, surface.field]);
      const assignment = assignments.get(key);
      const write = effectKey({ entity_id: entity.id, field: surface.field, change: "write" });
      if (assignment !== undefined) {
        if (surface.owner !== "remix" || canonicalDigest(after) !== canonicalDigest(presentValue(surface, assignment)) ||
            !observed.includes(write)) return invalidEffect();
        verifiedWrites++;
      } else if (canonicalDigest(after) !== canonicalDigest(surface)) {
        if (!runNative || surface.owner !== "native" || !observed.includes(write) ||
            canonicalDigest({ ...after, fact: surface.fact }) !== canonicalDigest(surface)) return invalidEffect();
      }
    }
  }
  if (verifiedWrites !== assignments.size) return invalidEffect();
  let rules: ReturnType<typeof nextPolicy>;
  try { rules = nextPolicy(before, plan); } catch { return invalidEffect(); }
  const revision = Revision.parse(before.checkpoint.revision + 1);
  const head = HeadExpectation.parse({ ...before.snapshot.head, expected_revision: revision,
    expected_policy_revision: rules.policy.revision });
  const nativeDigest = canonicalDigest(execution.native);
  const world = execution.world ?? before.snapshot.world;
  const openingPresentation: OpeningPresentationState | undefined = opening ? execution.opening_presentation
    : runNative && before.opening_presentation
      ? { ...before.opening_presentation, active: false } : before.opening_presentation;
  const genericRemix: GenericRemixState | undefined = genericRemixOp || (runNative && isGenericNative(before.checkpoint))
    ? execution.generic_remix : before.generic_remix;
  const remixPolicyClock = genericRemixOp && first?.kind === "remix.navigate"
    ? (first.transition === "enter" || first.transition === "move" ? "native_paused"
      : first.transition === "return" ? "native_running" : before.checkpoint.clocks.policy)
    : undefined;
  const bridge = execution.bridge ?? before.checkpoint.bridge;
  const regions = execution.bridge && !before.checkpoint.bridge && !before.snapshot.regions.includes(pedestalRegion)
    ? [...before.snapshot.regions, pedestalRegion] : before.snapshot.regions;
  const checkpoint = CombinedCheckpoint.parse({
    ...before.checkpoint, revision, policy_revision: rules.policy.revision, checkpoint_id: "checkpoint:" + randomUUID(),
    native_state: { pending_input: execution.pending, payload_ref: "blob:" + nativeDigest, payload_sha256: nativeDigest },
    remix_state_ref: remixStateRef(execution.entities, world, openingPresentation, genericRemix),
    policy_ref: "blob:" + canonicalDigest(rules), history_ref: "history:" + randomUUID(),
    ...(bridge ? { bridge } : {}),
    clocks: { ...before.checkpoint.clocks, native: before.checkpoint.clocks.native + (runNative ? execution.time_cost : 0),
      overlay: before.checkpoint.clocks.overlay + (plan.time === "overlay" ? 1 : 0),
      policy: bridge ? bridge.owner === "remix" ? "native_paused" : "native_running"
        : remixPolicyClock ?? before.checkpoint.clocks.policy },
  });
  const candidate = TurnImage.parse({ checkpoint, native: execution.native, amendment: plan.amendment?.compiled ?? null,
    ...(openingPresentation ? { opening_presentation: openingPresentation } : {}),
    ...(genericRemix ? { generic_remix: genericRemix } : {}),
    snapshot: { ...before.snapshot, ...rules, head, regions, entities: execution.entities, native: null, guard_evidence: [],
      ...(world ? { world } : {}),
      clock: { overlay_turn: checkpoint.clocks.overlay, native_running: checkpoint.clocks.policy === "native_running" },
      editor_authority: null, compiler_context: null },
  });
  const valid = validateImage(candidate, executor);
  const worldTurn = proposal && (crossing || plan.world_mode && (bridge?.owner === "remix" || world?.version === "2.0.0")) ?
    { proposal, mode: proposal.mode, durableDigest: plan.proposal_digest } : undefined;
  if (valid.ok && !worldTransitionValid(before, candidate, execution.events, plan.request_id, worldTurn, budget,
      genericRemixOp && proposal && genericRemixAnchor ? { proposal, anchor: genericRemixAnchor } : undefined)) return invalidEffect();
  return valid.ok ? ok(candidate) : valid;
}

function openingPresentationValid(image: TurnImage): boolean {
  const presentation = image.opening_presentation;
  if (!presentation) return true;
  const { checkpoint, snapshot } = image;
  if (!isGenericNative(checkpoint) || snapshot.entities.length > 0 || snapshot.world !== undefined ||
      checkpoint.bridge !== undefined || checkpoint.clocks.native !== 0) {
    return false;
  }
  return !presentation.active || Boolean(genericOpeningView(image));
}

export function validateImage(image: TurnImage, executor: TurnExecutor): Result<void> {
  const { checkpoint, snapshot, native } = image;
  if (!fits(canonicalJson(image), limits.checkpoint_bytes)) return failure("ABORTED", "Checkpoint exceeds the size limit.");
  const digest = canonicalDigest(native);
  const rules = { policy: snapshot.policy, applicability: snapshot.applicability, history: snapshot.history };
  if (checkpoint.story_sha256 !== snapshot.story_sha256 || checkpoint.story_sha256 !== snapshot.policy.story_sha256 ||
      checkpoint.revision !== snapshot.head.expected_revision || checkpoint.policy_revision !== snapshot.head.expected_policy_revision ||
      checkpoint.policy_revision !== snapshot.policy.revision || checkpoint.owner_id !== snapshot.head.owner_id ||
      checkpoint.session_id !== snapshot.head.session_id || checkpoint.branch_id !== snapshot.head.branch_id ||
      checkpoint.generation_id !== snapshot.head.generation_id || checkpoint.native_state.payload_sha256 !== digest ||
      checkpoint.native_state.payload_ref !== "blob:" + digest ||
      checkpoint.remix_state_ref !== remixStateRef(snapshot.entities, snapshot.world, image.opening_presentation, image.generic_remix) ||
      (snapshot.world && !validWorld(snapshot.world, checkpoint.revision, snapshot.regions, snapshot.entities.map(({ id }) => id))) ||
      checkpoint.policy_ref !== "blob:" + canonicalDigest(rules) ||
      snapshot.clock.overlay_turn !== checkpoint.clocks.overlay ||
      snapshot.clock.native_running !== (checkpoint.clocks.policy === "native_running") ||
      snapshot.editor_authority || snapshot.compiler_context || snapshot.native || snapshot.guard_evidence.length ||
      snapshot.opening_presentation || snapshot.generic_remix !== undefined ||
      !openingPresentationValid(image) || !genericRemixImageValid(image) ||
      snapshot.extension_anchor || !bridgeImageValid(image)) return invalidEffect();
  return executor.verifyRestore(structuredClone(image));
}

export const jsonEvent = z.json();
