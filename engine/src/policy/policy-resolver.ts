import { canonicalDigest, canonicalJson } from "../contracts.ts";
import type { Json } from "../contracts.ts";
import { compileDirective, selectDirectiveSubset } from "./directive-compiler.ts";
import { operationTime, proposalOperations, ResolverProposal, ResolverSnapshot } from "./resolver-contracts.ts";
import type { ActiveRule, DecisionTrace, EffectPlan, EntityProjection, PolicyResolverPort, Resolution, ResolverOperation } from "./resolver-contracts.ts";
import { deriveFootprint, effectKey, ResolutionProblem } from "./resolver-effects.ts";
import type { Footprint, ResolvedEffect } from "./resolver-effects.ts";
import { validWorld } from "../world/model.ts";
import { evaluateWorldOperation, expandWorldDependencies, runWorldPlan, usesWorld, verifyWorldWrites,
  WorldOperationError } from "../world/operations.ts";
import type { Operation as WorldOperation } from "../world/operations.ts";
import { turnBudget } from "../turn/limits.ts";
import type { TurnBudget } from "../turn/limits.ts";
import { isBridgeAction, pedestalCapability, pedestalRegion } from "../turn/bridge-contracts.ts";
import type { BridgeAction } from "../turn/bridge-contracts.ts";
import { bridgeActionAllowed, extensionPlayer, extensionRoomId } from "../turn/extension-bridge.ts";
import { entityId, nativeStory, objects } from "../native/checkpoint.ts";
import { projectWorld } from "../world/projection.ts";
import { mergeOpeningPresentation, openingPresentationCapability, openingPresentationEffects } from "../turn/presentation-contracts.ts";
import { isGenericRemixAction, isGenericRemixEditorAction } from "../turn/generic-remix-contracts.ts";
import { applyGenericRemixTransition, genericRemixCapabilityFor, genericRemixEffects } from "../turn/generic-remix.ts";

import { deriveGenericRemixInteraction, interactionEffects, interactionInventoryDependencies, interactionPermissionDependencies, interactionTime, isInteractiveRemix } from "../turn/generic-remix-interactions.ts";
import type { GenericInteractionCandidate } from "../turn/generic-remix-interactions.ts";
import type { EffectRef } from "./resolver-contracts.ts";

const ordered = (ids: Iterable<string>) => [...new Set(ids)].sort();
const same = (left: Parameters<typeof canonicalJson>[0], right: Parameters<typeof canonicalJson>[0]) =>
  canonicalJson(left) === canonicalJson(right);
const invalid = (reason: string, message: string) => new ResolutionProblem("VALIDATION_FAILED", reason, message);

function committedRules(snapshot: ResolverSnapshot): ActiveRule[] {
  const { generation_rules, invariants } = snapshot.policy.policy_amendment;
  return [...generation_rules.map((rule) => ({ ...rule, kind: "permission" as const })),
    ...invariants.map((rule) => ({ ...rule, kind: "invariant" as const }))];
}

function matchesEffectEntity(effect: ResolvedEffect, id: string, qualifiedStory?: string): boolean {
  if (id === effect.entity.id) return true;
  if (!qualifiedStory || effect.entity.origin !== "native") return false;
  const legacy = /^native:object-([1-9][0-9]*)$/u.exec(effect.entity.id);
  return legacy !== null && id === `native:${qualifiedStory}:${legacy[1]}`;
}

function scopeMatch(rule: ActiveRule, effect: ResolvedEffect, qualifiedStory?: string): "yes" | "no" | "unknown" {
  const { scope } = rule;
  const { entity, surface } = effect;
  if (!scope.origins.includes(entity.origin) || !scope.domains.includes(surface.domain) ||
      (scope.entity_ids.length > 0 && !scope.entity_ids.some((id) => matchesEffectEntity(effect, id, qualifiedStory)))) return "no";
  if (!scope.region_ids.length) return "yes";
  if (entity.region_ids === null) return "unknown";
  return scope.region_ids.some((id) => entity.region_ids?.includes(id)) ? "yes" : "no";
}

function assertSnapshot(snapshot: ResolverSnapshot, rules: ActiveRule[]) {
  const unique = <T>(items: T[], key: (item: T) => string) => new Set(items.map(key)).size === items.length;
  const { policy, head } = snapshot;
  if (policy.story_sha256 !== snapshot.story_sha256 || policy.revision !== head.expected_policy_revision) {
    throw new ResolutionProblem("STALE_REVISION", "policy_snapshot", "The committed policy does not match the active snapshot.");
  }
  if (!unique(snapshot.entities, (entity) => entity.id) || !unique(snapshot.regions, (id) => id) ||
      snapshot.entities.some((entity) => !entity.id.startsWith(entity.origin + ":") ||
        !unique(entity.surfaces, (surface) => surface.field) ||
        entity.region_ids?.some((region) => !snapshot.regions.includes(region)))) {
    throw invalid("projection_identity", "The projection has inconsistent identities or region membership.");
  }
  if (snapshot.world && !validWorld(snapshot.world, head.expected_revision, snapshot.regions, snapshot.entities.map(({ id }) => id))) {
    throw invalid("remix_world", "The remix world has inconsistent records or provenance.");
  }
  const history = new Map([...snapshot.history, ...rules].map((rule) => [rule.id, rule.supersedes]));
  const active = new Set(rules.map((rule) => rule.id));
  if (history.size !== snapshot.history.length + rules.length ||
      [...history.values()].some((edges) => new Set(edges).size !== edges.length ||
        edges.some((id) => !history.has(id) || active.has(id)))) {
    throw invalid("committed_lineage", "The policy contains ambiguous, missing, or still-active superseded rules.");
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(id: string) {
    if (visiting.has(id)) throw invalid("committed_lineage", "Committed rule lineage contains a cycle.");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const parent of history.get(id) ?? []) visit(parent);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of history.keys()) visit(id);
  if (!unique(snapshot.applicability, (window) => window.rule_id) ||
      snapshot.applicability.some((window) => !active.has(window.rule_id) ||
        (window.until_turn !== null && window.from_turn >= window.until_turn))) {
    throw invalid("rule_applicability", "Rule time windows are inconsistent with committed policy.");
  }
}

function prepareAmendment(snapshot: ResolverSnapshot, proposal: ResolverProposal, rules: ActiveRule[]):
{ operations: ResolverOperation[]; candidate: EffectPlan["amendment"]; rules: ActiveRule[] } {
  const amendment = proposal.amendment;
  if (!amendment) return { operations: proposalOperations(proposal), candidate: null, rules };
  if (snapshot.mode !== "EDITOR") {
    throw new ResolutionProblem("NEEDS_APPROVAL", "editor_mode", "An amendment requires trusted Editor mode.");
  }
  const context = snapshot.compiler_context;
  const byId = (a: ActiveRule, b: ActiveRule) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  if (!context || !same(context.head, snapshot.head) || context.story_sha256 !== snapshot.story_sha256 ||
      context.policy_id !== snapshot.policy.policy_id || !same([...context.active_rules].sort(byId), [...rules].sort(byId)) ||
      !same(context.history, snapshot.history)) {
    throw new ResolutionProblem("STALE_REVISION", "amendment_context", "The amendment compiler context no longer matches committed policy.");
  }
  const verified = amendment.selection
    ? selectDirectiveSubset(context, amendment.interpretation, amendment.selection)
    : compileDirective(context, amendment.interpretation);
  if (!verified.ok || !same(verified.value, amendment.compiled)) {
    throw invalid("amendment_integrity", "The complete compiled proposal does not match a fresh compilation.");
  }
  const compiled = verified.value;
  if (compiled.kind === "full" && compiled.clauses.some(({ status }) => status !== "supported")) {
    throw new ResolutionProblem("NEEDS_CLARIFICATION", "amendment_subset", "Select a coherent supported subset before approval.");
  }
  const { generation_rules, invariants } = compiled.bundle.policy_amendment;
  const replacements: ActiveRule[] = [
    ...generation_rules.map((rule) => ({ ...rule, kind: "permission" as const })),
    ...invariants.map((rule) => ({ ...rule, kind: "invariant" as const })),
  ];
  const superseded = new Map(compiled.lineage.map((entry) => [entry.old_rule.id, entry]));
  const candidateRules = [...rules.filter((rule) => !superseded.has(rule.id)), ...replacements].sort(byId);
  const applicability = snapshot.applicability.flatMap((window) => {
    const entry = superseded.get(window.rule_id);
    return entry ? [entry.replacement_id, ...entry.retained_ids].map((rule_id) => ({ ...window, rule_id })) : [window];
  });
  // New grants cannot authorize the same candidate's one-time effects. Verified
  // invariant replacements govern the affected patch while retained pieces survive.
  const evaluationRules = [...rules.filter((rule) => rule.kind === "permission" || !superseded.has(rule.id)),
    ...replacements.filter((rule) => rule.kind === "invariant")];
  return {
    candidate: { compiled, active_rules: candidateRules,
      applicability, preferences: [...snapshot.policy.preferences, ...compiled.bundle.preferences] },
    rules: evaluationRules,
    operations: proposalOperations(proposal),
  };
}

function structuralGuard(rule: Extract<ActiveRule, { kind: "invariant" }>,
  effect: ResolvedEffect, operation: WorldOperation, qualifiedStory?: string): boolean {
  const parameters = rule.guard.parameters;
  if (rule.guard.id === "inventory.possession" && typeof parameters.holder === "string" &&
      typeof parameters.item === "string" && Object.keys(parameters).length === 2) {
    if (effect.ref.field !== "inventory:holder" || !matchesEffectEntity(effect, parameters.item, qualifiedStory)) return true;
    return operation.kind === "inventory.transfer" && operation.item === parameters.item && operation.to === parameters.holder ||
      operation.kind === "overlay.create" && operation.entity_kind === "item" && operation.entity === parameters.item &&
      operation.holder === parameters.holder;
  }
  if (rule.guard.id === "field.unchanged" && typeof parameters.field === "string" && Object.keys(parameters).length === 1) {
    if (effect.ref.field !== parameters.field) return true;
    return operation.kind === "remix.assign" && operation.entity_id === effect.ref.entity_id &&
      operation.field === effect.ref.field && effect.surface.fact.state === "present" &&
      same(effect.surface.fact.value, operation.value);
  }
  throw new ResolutionProblem("CAPABILITY_MISSING", "structural_guard", "The structural guard or its parameters are unsupported.");
}

function checkPolicy(snapshot: ResolverSnapshot, operation: WorldOperation, footprint: Footprint,
  rules: ActiveRule[], windows: ResolverSnapshot["applicability"], digest: string,
  ruleIds: Set<string>, evidenceIds: Set<string>, semantic: DecisionTrace["semantic"][number][],
  permissionReads: readonly ResolvedEffect[] = [], requireAllowance = true) {
  const active = rules.filter(({ id }) => {
    const window = windows.find((window) => window.rule_id === id);
    const turn = snapshot.clock.overlay_turn;
    return !window || (window.from_turn <= turn && (window.until_turn === null || turn < window.until_turn));
  });
  const qualifiedStory = snapshot.story_sha256 === nativeStory ? nativeStory : undefined;
  for (const effect of [...footprint.effects.filter(({ ref }) => ref.change === "write"), ...permissionReads]) {
    const matches = active.map((rule) => ({ rule, match: scopeMatch(rule, effect, qualifiedStory) })).filter(({ match }) => match !== "no");
    if (footprint.action !== null) {
      const permissions = matches.filter(({ rule }) => rule.kind === "permission" &&
        rule.action === footprint.action && rule.triggers.includes(snapshot.trigger));
      permissions.forEach(({ rule }) => ruleIds.add(rule.id));
      if (permissions.some(({ rule, match }) => rule.kind === "permission" && rule.decision === "deny" && match === "yes")) {
        throw new ResolutionProblem("POLICY_CONFLICT", "matching_deny", "A matching permission rule denies a required effect.");
      }
      if (permissions.some(({ rule, match }) => rule.kind === "permission" && rule.decision === "deny" && match === "unknown")) {
        throw new ResolutionProblem("NEEDS_CLARIFICATION", "unknown_scope", "Unknown region membership may overlap a denial.");
      }
      if (requireAllowance && snapshot.mode !== "EDITOR" &&
          !permissions.some(({ rule, match }) => rule.kind === "permission" && rule.decision === "allow" && match === "yes")) {
        if (permissions.some(({ match }) => match === "unknown")) {
          throw new ResolutionProblem("NEEDS_CLARIFICATION", "unknown_scope", "Unknown region membership cannot establish permission.");
        }
        throw new ResolutionProblem("POLICY_CONFLICT", "no_allowance", "A required effect has no matching generation allowance.");
      }
    }
    if (effect.ref.change !== "write") continue;
    for (const { rule, match } of matches) {
      if (rule.kind !== "invariant") continue;
      ruleIds.add(rule.id);
      if (match === "unknown") {
        throw new ResolutionProblem("NEEDS_CLARIFICATION", "unknown_protection", "Unknown region membership may overlap an invariant.");
      }
      if (rule.guard.enforcement === "structural") {
        if (!structuralGuard(rule, effect, operation, qualifiedStory)) {
          throw new ResolutionProblem("POLICY_CONFLICT", "invariant_violation", "A required effect violates a structural invariant.");
        }
        continue;
      }
      const evidence = snapshot.guard_evidence.filter((entry) => entry.rule_id === rule.id &&
        entry.operation_digest === canonicalDigest(operation) && entry.proposal_digest === digest &&
        entry.kind === rule.guard.enforcement);
      if (evidence.length > 1) throw invalid("guard_evidence", "Guard evidence is ambiguous.");
      const result = evidence[0];
      const verdict = result?.confidence === "uncertain" && result.verdict === "satisfied" ? "uncertain" : result?.verdict;
      if (result) evidenceIds.add(result.evidence_id);
      if (rule.guard.enforcement === "semantic") {
        const bestEffort = effect.surface.risk === "low_reversible" && !rule.protected && verdict !== "violated";
        const outcome = bestEffort && verdict !== "satisfied" ? "best_effort" : verdict ?? "uncertain";
        const entry = { rule_id: rule.id, evidence_id: result?.evidence_id ?? "resolver:missing_semantic_evidence",
          confidence: result?.confidence ?? "uncertain", outcome } as const;
        if (!semantic.some((prior) => same(prior, entry))) semantic.push(entry);
        if (outcome === "best_effort") continue;
      }
      if (verdict === "violated") {
        throw new ResolutionProblem("POLICY_CONFLICT", "guard_violation", "A guard reports a conflict.");
      }
      if (verdict !== "satisfied") {
        throw new ResolutionProblem(rule.guard.enforcement === "adapter" ? "CAPABILITY_MISSING" : "NEEDS_CLARIFICATION",
          "guard_unresolved", "A required guard has no conclusive evidence.");
      }
    }
  }
}

function bridgeFootprints(snapshot: ResolverSnapshot, proposal: ResolverProposal, action: BridgeAction) {
  const { extension_anchor: anchor } = snapshot;
  if (!bridgeActionAllowed(anchor, !!snapshot.world, action)) {
    throw new ResolutionProblem("CAPABILITY_MISSING", "extension_anchor", "The selected passage is unavailable at this native fixture boundary.");
  }
  const room = anchor?.bridge?.room_id ?? extensionRoomId(proposal);
  const established = new Map([...snapshot.entities, ...(snapshot.world ? projectWorld(snapshot.world) : [])]
    .map((entity) => [entity.id, entity]));
  type Domain = EntityProjection["surfaces"][number]["domain"];
  const evidence_id = "evidence:fixture-pedestal";
  const surface = (entity_id: string, field: string, domain: Domain, change: "read" | "write", attested?: Json): ResolvedEffect => {
    const origin = entity_id.startsWith("native:") ? "native" : "remix";
    const establishedEntity = established.get(entity_id);
    const establishedField = establishedEntity?.surfaces.find((entry) => entry.field === field);
    if (change === "read" && (establishedField ? establishedEntity?.existence !== "present" ||
        establishedField.coverage !== "complete" || establishedField.fact.state !== "present" : attested === undefined)) {
      throw new ResolutionProblem("CAPABILITY_MISSING", "extension_evidence", "A pedestal effect lacks complete endpoint evidence.");
    }
    const projected: EntityProjection["surfaces"][number] = { field, domain, owner: origin,
      direct_assignment: false, risk: "consequential", coverage: "complete", dependencies: [],
      fact: attested === undefined ? { state: "absent", evidence_id } : { state: "present", value: attested, evidence_id } };
    const entity: EntityProjection = establishedEntity ?? { id: entity_id, origin, region_ids: origin === "remix" ? [pedestalRegion] : [],
      existence: "present", evidence_id, surfaces: [projected], takeover_surfaces: null };
    return { ref: { entity_id, field, change }, entity, surface: establishedField ?? projected };
  };
  const read = [
    surface(entityId(objects.player), "topology:location", "topology", "read"),
    // The verified checkpoint proves the pedestal is an authored object in the native endpoint.
    surface(entityId(objects.vault), "topology:connection-endpoint", "topology", "read", entityId(objects.pedestal)),
    surface(entityId(objects.pedestal), "topology:anchor-present", "topology", "read", true),
    surface(entityId(objects.door), "progression:locked", "progression", "read"),
    surface(entityId(objects.door), "progression:open", "progression", "read"),
    surface("native:fixture", "progression:pending-input", "progression", "read"),
  ];
  const passage = "remix:pedestal-passage";
  const make = (direct: ResolvedEffect[], action: Footprint["action"] = null, permissionReads: ResolvedEffect[] = []) => ({
    action, direct, permissionReads, effects: expandWorldDependencies(snapshot, direct), route: "bridged" as const,
    capability_ids: [pedestalCapability],
  });
  if (action.kind === "bridge.author" || action.kind === "bridge.generate") {
    return [
      make([surface(room, "entity:record", "identity", "write"),
        surface(room, "world:description", "presentation", "write")], "generate.location"),
      make([...read, surface(passage, "topology:connection", "topology", "write"),
        surface(room, "topology:exits", "topology", "write")], "generate.connection", read),
      make([surface(extensionPlayer, "entity:record", "identity", "write"),
        surface(room, "identity:occupants", "identity", "write")]),
    ];
  }
  return [make([...read, surface(room, "entity:record", "identity", "read"),
    surface(passage, "topology:connection", "topology", "read", { anchor: action.anchor_id, room }),
    surface(passage, "topology:active-scene", "topology", "write"),
    surface(passage, "topology:return-capsule", "topology", "write"),
    surface(passage, "progression:clock-policy", "progression", "write")])];
}

// Generic facts have no authoritative domain mapping. Check every possibly
// applicable invariant for those writes. Scene anchors are not policy regions.
const genericFactDomains = ["topology", "identity", "characterization", "dialogue", "inventory", "progression", "presentation"] as const;
type Domain = typeof genericFactDomains[number];

function interactionSurface(ref: EffectRef, domain: Domain, value: Json | undefined, evidence: string): ResolvedEffect {
  const surface: ResolvedEffect["surface"] = {
    field: ref.field, owner: "remix", domain, risk: "consequential", direct_assignment: false, coverage: "complete",
    dependencies: [], fact: value === undefined ? { state: "absent", evidence_id: evidence } :
      { state: "present", value, evidence_id: evidence },
  };
  return { ref, surface, entity: { id: ref.entity_id, origin: "remix", region_ids: null, existence: "present",
    evidence_id: evidence, surfaces: [surface], takeover_surfaces: null } };
}

function checkGenericInteraction(snapshot: ResolverSnapshot,
  action: Extract<ResolverOperation, { kind: "remix.rule" | "remix.interact" | "remix.navigate" }>, candidate: GenericInteractionCandidate,
  rules: ActiveRule[], digest: string, ruleIds: Set<string>, evidenceIds: Set<string>, semantic: DecisionTrace["semantic"][number][]) {
  for (const read of candidate.reads) evidenceIds.add("read:" + read.digest);
  for (const change of candidate.changes) {
    const { field, before, after, origin } = change;
    const value = after ?? before;
    if (!value || Array.isArray(value) || !field.entity_id.startsWith("remix:")) {
      throw invalid("interaction_ownership", "The interaction has an unsupported effect surface.");
    }
    let operation: WorldOperation = action;
    let permission: Footprint["action"] = null;
    let surfaces: ResolvedEffect[];
    if ("subject_id" in value) {
      if (after && "subject_id" in after) {
        operation = { kind: "remix.assign", entity_id: field.entity_id, field: field.field, value: after.value };
      }
      const prior = before && "subject_id" in before ? before.value : undefined;
      surfaces = genericFactDomains.map((domain) => interactionSurface(field, domain, prior, change.id));
    } else if ("location_id" in value && before && "location_id" in before && after && "location_id" in after) {
      operation = { kind: "inventory.transfer", item: field.entity_id, from: before.location_id, to: after.location_id };
      surfaces = [interactionSurface(field, "inventory", before.location_id, change.id)];
      for (const dependency of interactionInventoryDependencies(change)) {
        surfaces.push(interactionSurface(dependency, "inventory", undefined, change.id));
      }
    } else {
      const domains: Domain[] = "when" in value ? ["progression"] :
        "giver_id" in value ? ["dialogue", "inventory"] :
          "stance" in value || "source_event_id" in value ? ["dialogue", "characterization"] : ["dialogue"];
      surfaces = domains.map((domain) => interactionSurface(field, domain, undefined, change.id));
      permission = "when" in value ? "generate.rule" : "dialogue.adapt";
      if ("giver_id" in value && origin.kind === "action") permission = null;
    }
    if (origin.kind === "proposal" && !permission) {
      throw new ResolutionProblem("POLICY_CONFLICT", "no_allowance", "There is no applicable generation grant for the proposed effect.");
    }
    const reads = interactionPermissionDependencies(candidate, change).flatMap((dependency) =>
      [...new Set(surfaces.map(({ surface }) => surface.domain))]
        .map((domain) => interactionSurface(dependency, domain, undefined, change.id)));
    evidenceIds.add(change.id);
    checkPolicy(snapshot, operation, { route: "remix", effects: surfaces, action: permission, capability_ids: [] },
      rules, snapshot.applicability, digest, ruleIds, evidenceIds, semantic, reads, origin.kind === "proposal");
  }
}

function evaluate(rawSnapshot: unknown, rawProposal: unknown, preview: boolean, budget = turnBudget()): Resolution {
  const ruleIds = new Set<string>();
  const capabilityIds = new Set<string>();
  const evidenceIds = new Set<string>();
  const semantic: DecisionTrace["semantic"][number][] = [];
  const trace = (): DecisionTrace => ({
    rule_ids: ordered(ruleIds), capability_ids: ordered(capabilityIds), evidence_ids: ordered(evidenceIds), semantic,
  });
  try {
    const context = ResolverSnapshot.safeParse(rawSnapshot);
    const request = ResolverProposal.safeParse(rawProposal);
    if (!context.success || !request.success) throw invalid("schema", "The resolver input does not match its versioned contract.");
    const snapshot = context.data;
    const proposal = request.data;
    const { head } = snapshot;
    if (head.owner_id !== proposal.owner_id || head.session_id !== proposal.session_id || head.branch_id !== proposal.branch_id) {
      throw invalid("identity", "The proposal belongs to a different owner, session, or branch.");
    }
    if (head.generation_id !== proposal.generation_id || head.expected_revision !== proposal.expected_revision ||
        head.expected_policy_revision !== proposal.expected_policy_revision) {
      throw new ResolutionProblem("STALE_REVISION", "proposal_revision", "The proposal is stale.");
    }
    if (snapshot.mode !== proposal.mode) {
      throw new ResolutionProblem("NEEDS_APPROVAL", "mode_mismatch", "The requested mode does not match trusted authority.");
    }
    const rules = committedRules(snapshot);
    assertSnapshot(snapshot, rules);
    const amendment = prepareAmendment(snapshot, proposal, rules);
    const digest = canonicalDigest(proposal);
    if (!preview && snapshot.mode === "EDITOR" && (proposal.amendment || amendment.operations.some((op) => op.kind !== "inspect.entity"))) {
      if (snapshot.editor_authority?.proposal_digest !== digest) {
        throw new ResolutionProblem("NEEDS_APPROVAL", "exact_authority", "The exact proposal needs verified Editor authority.");
      }
      evidenceIds.add(snapshot.editor_authority.evidence_id);
    }
    if (amendment.operations.some((op) => op.kind === "remix.assign" && snapshot.mode !== "EDITOR")) {
      throw new ResolutionProblem("NEEDS_APPROVAL", "editor_assignment", "Direct assignments require Editor authority.");
    }
    const bridgeAction = amendment.operations.find((operation) => isBridgeAction(operation));
    if (bridgeAction && isBridgeAction(bridgeAction)) {
      if (amendment.operations.length !== 1 || snapshot.trigger !== "player_attempt" ||
          snapshot.mode !== (bridgeAction.kind === "bridge.author" ? "EDITOR" : "PLAY")) {
        throw new ResolutionProblem("NEEDS_CLARIFICATION", "bridge_subturn", "Resolve the bridge action in its own appropriate turn.");
      }
      const footprints = bridgeFootprints(snapshot, proposal, bridgeAction);
      const effects = new Map<string, EffectPlan["operations"][number]["effects"][number]>();
      for (const footprint of footprints) {
        checkPolicy(snapshot, bridgeAction, footprint, amendment.rules, snapshot.applicability, digest, ruleIds, evidenceIds,
          semantic, footprint.permissionReads);
        verifyWorldWrites(footprint.direct, footprint.effects);
        footprint.effects.forEach(({ ref, surface }) => {
          evidenceIds.add(surface.fact.evidence_id);
          effects.set(effectKey(ref), ref);
        });
      }
      const declared = proposal.declared_effects.map(effectKey).sort();
      if (effects.size > 512 || declared.length > 0 && !same(declared, [...effects.keys()].sort())) {
        throw invalid("declared_footprint", "The declared effects do not match the complete bridge footprint.");
      }
      capabilityIds.add(pedestalCapability);
      return { ok: true, plan: { version: "1.0.0", head, request_id: proposal.request_id, proposal_digest: digest,
        route: "bridged", time: "none", amendment: null, trace: trace(),
        operations: [{ operation: bridgeAction, effects: [...effects.values()], capability_ids: [pedestalCapability] }] } };
    }
    const openingAction = amendment.operations.find((operation) => operation.kind === "presentation.opening");
    if (openingAction?.kind === "presentation.opening") {
      if (amendment.operations.length !== 1 || snapshot.trigger !== "player_attempt" || snapshot.mode !== "EDITOR" || proposal.amendment) {
        throw new ResolutionProblem("NEEDS_CLARIFICATION", "opening_subturn", "Stage the opening presentation as a standalone Editor action.");
      }
      const opening = snapshot.opening_presentation;
      if (!opening?.eligible) {
        throw new ResolutionProblem("CAPABILITY_MISSING", "opening_presentation", "The opening presentation can be edited only at an eligible generic opening.");
      }
      if (!mergeOpeningPresentation(opening.current, openingAction)) {
        throw invalid("opening_presentation_noop", "The opening presentation edit changes nothing.");
      }
      const effects = openingPresentationEffects(openingAction);
      if (!same(proposal.declared_effects.map(effectKey).sort(), effects.map(effectKey).sort())) {
        throw invalid("declared_footprint", "The declared effects do not match the opening presentation footprint.");
      }
      capabilityIds.add(openingPresentationCapability);
      return { ok: true, plan: { version: "1.0.0", head, request_id: proposal.request_id, proposal_digest: digest,
        route: "remix", time: "none", amendment: null, trace: trace(),
        operations: [{ operation: openingAction, effects, capability_ids: [openingPresentationCapability] }] } };
    }
    const genericRemixAction = amendment.operations.find((operation) => isGenericRemixAction(operation));
    if (genericRemixAction && isGenericRemixAction(genericRemixAction)) {
      const expectedMode = isGenericRemixEditorAction(genericRemixAction) ? "EDITOR" : "PLAY";
      if (amendment.operations.length !== 1 || snapshot.trigger !== "player_attempt" ||
          snapshot.mode !== expectedMode || proposal.amendment) {
        throw new ResolutionProblem("NEEDS_CLARIFICATION", "generic_remix_subturn",
          `Stage ${genericRemixAction.kind} as a standalone ${expectedMode} action.`);
      }
      const remix = snapshot.generic_remix;
      if (!remix?.eligible) {
        throw new ResolutionProblem("CAPABILITY_MISSING", "generic_remix",
          "Generic remix actions require an eligible Modified Z5 session.");
      }
      if (isInteractiveRemix(genericRemixAction)) {
        if (!remix.interaction_anchor_digest || proposal.interaction_anchor_digest !== remix.interaction_anchor_digest) {
          throw invalid("interaction_anchor", "The interaction is not bound to the current checkpoint and scene.");
        }
        // Generic facts lack a trusted policy action classification. Dialogue
        // effects have an existing grant type regardless of the triggering verb.
        if ("proposed_effects" in genericRemixAction && genericRemixAction.proposed_effects?.some(({ kind }) =>
            !["belief.record", "relationship.set", "offer.create"].includes(kind))) {
          throw new ResolutionProblem("POLICY_CONFLICT", "no_allowance", "There is no applicable generation grant for the proposed effect.");
        }
        const candidate = deriveGenericRemixInteraction(head, snapshot.story_sha256, remix.state, genericRemixAction,
          { requestId: proposal.request_id, mode: snapshot.mode, anchor: remix, semantics: remix.interaction_semantics });
        if (!candidate.ok) {
          const { status, message, retry } = candidate.error;
          return { ok: false, error: { status, reason: "interaction_candidate", message, retry }, trace: trace() };
        }
        const effects = interactionEffects(candidate.value);
        if (!same(proposal.declared_effects.map(effectKey).sort(), effects.map(effectKey).sort())) {
          throw invalid("declared_footprint", "The declared effects do not match the complete interaction footprint.");
        }
        checkGenericInteraction(snapshot, genericRemixAction, candidate.value, amendment.rules,
          digest, ruleIds, evidenceIds, semantic);
        const cap = genericRemixCapabilityFor(genericRemixAction);
        capabilityIds.add(cap);
        return { ok: true, plan: { version: "1.0.0", head, request_id: proposal.request_id, proposal_digest: digest,
          route: "remix", time: interactionTime(candidate.value), amendment: null, trace: trace(),
          operations: [{ operation: genericRemixAction, effects, capability_ids: [cap] }] } };
      }
      const simulatedBefore = {
        checkpoint: {
          story_sha256: snapshot.story_sha256,
          revision: head.expected_revision,
          checkpoint_format: "format:ifvms-generic-v1",
          native_state: { pending_input: { kind: "line" as const }, payload_sha256: "0".repeat(64) },
          clocks: { policy: snapshot.clock.native_running ? "native_running" as const : "native_paused" as const },
        },
        ...(remix.state ? { generic_remix: remix.state } : {}),
      };
      const simulated = applyGenericRemixTransition(simulatedBefore, genericRemixAction, remix, digest);
      if (!simulated.ok) {
        throw simulated.error.status === "CAPABILITY_MISSING"
          ? new ResolutionProblem("CAPABILITY_MISSING", "generic_remix", simulated.error.message)
          : invalid("generic_remix", simulated.error.message);
      }
      const effects = genericRemixEffects(genericRemixAction, remix.anchor_id);
      if (!same(proposal.declared_effects.map(effectKey).sort(), effects.map(effectKey).sort())) {
        throw invalid("declared_footprint", "The declared effects do not match the generic remix footprint.");
      }
      const cap = genericRemixCapabilityFor(genericRemixAction);
      capabilityIds.add(cap);
      return { ok: true, plan: { version: "1.0.0", head, request_id: proposal.request_id, proposal_digest: digest,
        route: "remix", time: simulated.value.time, amendment: null, trace: trace(),
        operations: [{ operation: genericRemixAction, effects, capability_ids: [cap] }] } };
    }
    if (amendment.operations.some((op) => op.kind === "native.line" || op.kind === "native.character") &&
        (amendment.operations.length !== 1 || snapshot.mode !== "PLAY" || snapshot.trigger !== "player_attempt")) {
      throw new ResolutionProblem("NEEDS_CLARIFICATION", "native_subturn", "Resolve native input as one ordinary Play subturn.");
    }
    if (amendment.operations.some(({ kind }) => kind === "native.relocate") &&
        (amendment.operations.length !== 1 || snapshot.mode !== "EDITOR" || snapshot.trigger !== "player_attempt")) {
      throw new ResolutionProblem("NEEDS_CLARIFICATION", "native_relocation", "Stage native relocation as a standalone Editor action.");
    }
    const inspections = amendment.operations.filter((op) => op.kind === "inspect.entity").length;
    if (inspections > 0 && inspections !== amendment.operations.length) {
      throw new ResolutionProblem("NEEDS_CLARIFICATION", "mixed_inspection", "Resolve read-only inspection separately from world changes.");
    }
    const entities = new Map(snapshot.entities.map((entity) => [entity.id, entity]));
    const accumulated = new Map<string, "read" | "write">();
    const operations: EffectPlan["operations"][number][] = [];
    const routes = new Set<EffectPlan["route"]>();
    const extension = snapshot.extension_anchor?.bridge;
    const worldOperations = amendment.operations.filter((operation) => usesWorld(snapshot, operation)).length;
    if (extension && amendment.operations.some((operation) => operation.kind === "inventory.transfer" &&
      new Set([operation.item, operation.from, operation.to].map((id) => id.split(":", 1)[0])).size > 1)) {
      throw new ResolutionProblem("CAPABILITY_MISSING", "extension_inventory", "The pedestal bridge cannot transfer items between worlds.");
    }
    if (worldOperations > 0 && extension?.owner === "native") {
      throw new ResolutionProblem("CAPABILITY_MISSING", "inactive_extension", "Enter the extension before acting in its room.");
    }
    if (extension && amendment.operations.some((operation) => operation.kind === "overlay.connect" ||
        operation.kind === "overlay.create" && operation.entity_kind === "location")) {
      throw new ResolutionProblem("CAPABILITY_MISSING", "extension_room_limit", "The pedestal bridge supports one room and its registered passage.");
    }
    if (worldOperations > 0 && worldOperations !== amendment.operations.length) {
      throw new ResolutionProblem("NEEDS_CLARIFICATION", "world_subturn", "Resolve world operations separately from legacy or native operations.");
    }
    if (amendment.operations.length > 1 && amendment.operations.some(({ kind }) => kind === "offer.accept")) {
      throw new ResolutionProblem("NEEDS_CLARIFICATION", "single_offer", "An offer acceptance requires its own Play turn.");
    }
    for (const [index, operation] of amendment.operations.entries()) {
      if (budget.remaining() <= 0) throw new WorldOperationError("ABORTED", "The turn deadline expired during policy planning.");
      let footprint: Footprint;
      let directWorldEffects: ResolvedEffect[] | undefined;
      if (worldOperations > 0) {
        const result = evaluateWorldOperation(snapshot, operation, {
          request: proposal.request_id, proposal: digest, revision: head.expected_revision + 1, index, mode: snapshot.mode,
        });
        directWorldEffects = result.effects;
        const effects = expandWorldDependencies(snapshot, directWorldEffects);
        const { action } = result;
        effects.forEach(({ surface }) => evidenceIds.add(surface.fact.evidence_id));
        footprint = { effects, action, route: "remix", capability_ids: [] };
      } else {
        footprint = deriveFootprint(snapshot, entities, operation, { capabilityIds, evidenceIds });
      }
      routes.add(footprint.route);
      checkPolicy(snapshot, operation, footprint, amendment.rules,
        [...snapshot.applicability, ...(amendment.candidate?.applicability ?? [])], digest, ruleIds, evidenceIds, semantic);
      if (directWorldEffects) verifyWorldWrites(directWorldEffects, footprint.effects);
      for (const { ref } of footprint.effects) {
        const key = canonicalJson([ref.entity_id, ref.field]);
        if (accumulated.has(key) && (ref.change === "write" || accumulated.get(key) === "write")) {
          // Duplicate read/write references inside one operation are collapsed below.
          throw new ResolutionProblem("NEEDS_CLARIFICATION", "dependent_subturn", "Resolve operations that change each other's inputs as separate subturns.");
        }
      }
      for (const { ref } of footprint.effects) {
        const key = canonicalJson([ref.entity_id, ref.field]);
        if (accumulated.get(key) !== "write") accumulated.set(key, ref.change);
      }
      operations.push({ operation, effects: footprint.effects.map(({ ref }) => ref), capability_ids: footprint.capability_ids });
    }
    if (routes.has("native") && routes.size > 1) {
      throw new ResolutionProblem("CAPABILITY_MISSING", "unregistered_combination", "Independent native and remix operations lack a registered bridge.");
    }
    const declared = proposal.declared_effects.map(effectKey).sort();
    const route = routes.has("bridged") ? "bridged" : routes.has("native") ? "native" : "remix";
    const plan: EffectPlan = { version: "1.0.0", head, request_id: proposal.request_id, proposal_digest: digest,
      route, time: operationTime(snapshot.mode, amendment.operations), operations, amendment: amendment.candidate, trace: trace(),
      ...(worldOperations > 0 ? { world_mode: snapshot.mode } : {}) };
    const expanded = plan.world_mode && inspections === 0 ? runWorldPlan(snapshot, plan, {
      budget,
      check(current, operation, footprint) {
        footprint.effects.forEach(({ surface }) => evidenceIds.add(surface.fact.evidence_id));
        checkPolicy(current, operation, footprint, amendment.rules,
          [...snapshot.applicability, ...(amendment.candidate?.applicability ?? [])], digest, ruleIds, evidenceIds, semantic);
      },
    }) : undefined;
    const ruleSteps = expanded?.ruleSteps ?? [];
    const derived = ordered([...operations, ...ruleSteps].flatMap(({ effects }) => effects.map(effectKey)));
    if (derived.length > 512 || !(worldOperations > 0 && declared.length === 0) && !same(declared, derived)) {
      throw invalid("declared_footprint", "The declared effects do not match the complete derived footprint.");
    }
    return { ok: true, plan: { ...plan, trace: trace(), ...(ruleSteps.length ? { rule_steps: ruleSteps } : {}) } };
  } catch (error) {
    if (error instanceof WorldOperationError) {
      return { ok: false, error: { status: error.status, reason: "remix_world", message: error.message, retry: "none" }, trace: trace() };
    }
    if (!(error instanceof ResolutionProblem)) throw error;
    error.evidence_ids.forEach((id) => evidenceIds.add(id));
    return { ok: false, error: { status: error.status, reason: error.reason, message: error.message,
      retry: error.status === "STALE_REVISION" ? "refresh" : "none" }, trace: trace() };
  }
}

export function resolvePolicy(snapshot: unknown, proposal: unknown, budget?: TurnBudget): Resolution {
  return evaluate(snapshot, proposal, false, budget);
}

/** Server-side preview only. Its result carries neither a plan nor authority. */
export function previewPolicy(snapshot: unknown, proposal: unknown, budget?: TurnBudget):
  { ok: true; preview: Omit<EffectPlan, "version"> } | Extract<Resolution, { ok: false }> {
  const result = evaluate(snapshot, proposal, true, budget);
  if (!result.ok) return result;
  const { version: schemaVersion, ...preview } = result.plan;
  void schemaVersion;
  return { ok: true, preview };
}

export const policyResolver: PolicyResolverPort = { resolve: resolvePolicy };
