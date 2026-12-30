import { canPinSpoolThread, spoolThread } from "./spool-thread.ts";
import { canonicalDigest, canonicalJson } from "../contracts.ts";
import type { Json } from "../contracts.ts";
import { failure, ok } from "./contracts.ts";
import type { TurnImage } from "./contracts.ts";
import { isGenericNative } from "../native/generic.ts";
import { GenericNativeInspection, detectDynamicRoomReuse } from "./z5-inspector.ts";
import {
  GenericAnchorId,
  GenericBehaviorRule,
  GenericPlayRemixContext,
  GenericRemixAction,
  GenericRemixContext,
  GenericRemixDiffPreview,
  GenericRemixEntity,
  GenericRemixEvent,
  GenericRemixFact,
  GenericRemixPlanningSnapshot,
  GenericRemixState,
  GenericSpeechRecord,
  NativeRoomId,
  OwnerOnlyBelief,
  PlayerVisibleBelief,
  ScenePresentationAction,
  ScenePresentationEntry,
  genericRemixPlayer,
  genericRemixWorldCapability,
  genericSceneCapability,
} from "./generic-remix-contracts.ts";

export type GenericRemixReplaySemantics = "archive-v1" | "archive-v2" | "interactive-v1" | "interactive-v2";

export function resolveGenericRemixReplayMode(semantics: GenericRemixReplaySemantics | undefined): {
  transitionSemantics: "archive-v1" | "legacy";
  preservesOpeningOnOverlay: boolean;
} {
  switch (semantics) {
    case undefined:
      return { transitionSemantics: "legacy", preservesOpeningOnOverlay: false };
    case "archive-v1":
      return { transitionSemantics: "archive-v1", preservesOpeningOnOverlay: false };
    case "archive-v2":
    case "interactive-v1":
    case "interactive-v2":
      return { transitionSemantics: "archive-v1", preservesOpeningOnOverlay: true };
  }
}

type RuleReference = { id: string; kind: "entity" | "actor" | "item" };

function ruleReferences(rule: GenericBehaviorRule): RuleReference[] {
  const refs: RuleReference[] = [{ id: rule.owner_id, kind: "entity" }];
  if (rule.when.kind === "interact" && rule.when.target_id) refs.push({ id: rule.when.target_id, kind: "entity" });
  if (rule.when.kind === "interact" && rule.when.with_target_id) refs.push({ id: rule.when.with_target_id, kind: "entity" });
  if (rule.when.kind === "offer.accepted" && rule.when.item_id) refs.push({ id: rule.when.item_id, kind: "item" });
  for (const condition of rule.conditions) {
    if (condition.kind === "belief.known" || condition.kind === "belief.unknown") {
      refs.push({ id: condition.actor_id, kind: "actor" });
    } else if (condition.kind === "item.held") {
      refs.push({ id: condition.holder_id, kind: "actor" }, { id: condition.item_id, kind: "item" });
    } else if (condition.kind === "fact.equals" && condition.subject_id !== "current_anchor") {
      refs.push({ id: condition.subject_id, kind: "entity" });
    } else if (condition.kind === "relationship.is") {
      refs.push({ id: condition.actor_id, kind: "actor" }, { id: condition.target_id, kind: "actor" });
    }
  }
  for (const effect of rule.effects) {
    if (effect.kind === "fact.set" || effect.kind === "fact.remove") {
      refs.push({ id: effect.subject_id, kind: "entity" });
    } else if (effect.kind === "belief.record") {
      refs.push({ id: effect.actor_id, kind: "actor" });
    } else if (effect.kind === "relationship.set") {
      refs.push({ id: effect.actor_id, kind: "actor" }, { id: effect.target_id, kind: "actor" });
    } else if (effect.kind === "offer.create") {
      refs.push({ id: effect.giver_id, kind: "actor" }, { id: effect.recipient_id, kind: "actor" });
      if (effect.item_id) refs.push({ id: effect.item_id, kind: "item" });
      if (effect.requested_item_id) refs.push({ id: effect.requested_item_id, kind: "item" });
    } else if (effect.kind === "item.reveal") {
      refs.push({ id: effect.item_id, kind: "item" });
    }
  }
  return refs;
}

function speechReferencesAny(entry: GenericSpeechRecord, ids: ReadonlySet<string>): boolean {
  return ids.has(entry.anchor_id) || ids.has(entry.speaker_id) ||
    (entry.addressee_id !== undefined && ids.has(entry.addressee_id)) ||
    entry.witness_ids.some((id) => ids.has(id));
}

export function emptyGenericRemixState(dynamicRooms: readonly number[] = []): GenericRemixState {
  return { version: "1.0.0", rooms: {}, dynamic_rooms: [...dynamicRooms], entities: [], facts: [] };
}

export function resolveCurrentAnchor(state: GenericRemixState | undefined, inspection: GenericNativeInspection | undefined,
  legacyCandidate?: NativeRoomId): {
  scope: "native_room" | "overlay_room" | "checkpoint";
  anchor_id: GenericAnchorId;
  persists_on_revisit: boolean;
  native_room_name?: string | undefined;
} {
  if (state?.active_overlay_room) {
    return {
      scope: "overlay_room",
      anchor_id: state.active_overlay_room.room_id,
      persists_on_revisit: inspection?.room.status === "verified" &&
        state.active_overlay_room.native_anchor_id === inspection.room.id,
    };
  }
  if (state && !state.checkpoint_suspended && hasCheckpointArtifacts(state)) {
    return { scope: "checkpoint", anchor_id: "checkpoint", persists_on_revisit: false };
  }
  if (state?.provisional_room && !state.checkpoint_suspended) {
    return { scope: "native_room", anchor_id: state.provisional_room, persists_on_revisit: false };
  }
  if (inspection?.room.status === "verified") {
    return {
      scope: "native_room",
      anchor_id: inspection.room.id,
      persists_on_revisit: true,
      ...(inspection.room.short_name ? { native_room_name: inspection.room.short_name } : {}),
    };
  }
  if (state?.last_verified_room && !state.checkpoint_suspended) {
    return { scope: "native_room", anchor_id: state.last_verified_room, persists_on_revisit: false };
  }
  // Earlier candidates used heuristic IDs as room anchors. Keep the previously
  // inferred matching anchor (or a sole anchor) provisional, never verified.
  if (state && !state.checkpoint_suspended) {
    const anchors = nativeAnchors(state);
    if (legacyCandidate && anchors.has(legacyCandidate)) {
      return { scope: "native_room", anchor_id: legacyCandidate, persists_on_revisit: false };
    }
    if (anchors.size === 1) return { scope: "native_room", anchor_id: [...anchors][0]!, persists_on_revisit: false };
  }
  return { scope: "checkpoint", anchor_id: "checkpoint", persists_on_revisit: false };
}

function isRoomId(id: string): id is NativeRoomId {
  return NativeRoomId.safeParse(id).success;
}

function nativeAnchors(state: GenericRemixState): Set<string> {
  return new Set([
    ...Object.keys(state.rooms),
    ...state.entities.map((entity) => entity.kind === "location" ? entity.anchor_id : entity.location_id).filter(isRoomId),
    ...state.facts.map((fact) => fact.subject_id).filter(isRoomId),
  ]);
}

function hasCheckpointArtifacts(state: GenericRemixState): boolean {
  return Boolean(state.checkpoint_presentation) ||
    state.entities.some((entity) => entity.kind === "location" ? entity.anchor_id === "checkpoint" : entity.location_id === "checkpoint") ||
    state.facts.some((fact) => fact.subject_id === "checkpoint") ||
    (state.speech_log?.some((entry) => entry.anchor_id === "checkpoint") ?? false) ||
    (state.offers?.some((offer) => offer.anchor_id === "checkpoint") ?? false);
}

export function compactGenericRemixState(state: GenericRemixState): GenericRemixState | undefined {
  const {
    version, checkpoint_presentation, checkpoint_suspended, suspended_checkpoints, last_verified_room,
    provisional_room, rooms, dynamic_rooms, entities, facts, active_overlay_room,
    speech_log, beliefs, relationships, offers, rules,
  } = state;
  if (!checkpoint_presentation && Object.keys(rooms).length === 0 && dynamic_rooms.length === 0 &&
      entities.length === 0 && facts.length === 0 && !active_overlay_room && !suspended_checkpoints?.length &&
      !speech_log?.length && !beliefs?.length && !relationships?.length && !offers?.length && !rules?.length) {
    return undefined;
  }
  const keepSuspended = checkpoint_suspended === true && hasCheckpointArtifacts(state);
  return GenericRemixState.parse({
    version,
    rooms,
    dynamic_rooms,
    entities,
    facts,
    ...(checkpoint_presentation ? { checkpoint_presentation } : {}),
    ...(keepSuspended ? { checkpoint_suspended: true as const } : {}),
    ...(suspended_checkpoints?.length ? { suspended_checkpoints } : {}),
    ...(last_verified_room ? { last_verified_room } : {}),
    ...(provisional_room ? { provisional_room } : {}),
    ...(active_overlay_room ? { active_overlay_room } : {}),
    ...(speech_log?.length ? { speech_log } : {}),
    ...(beliefs?.length ? { beliefs } : {}),
    ...(relationships?.length ? { relationships } : {}),
    ...(offers?.length ? { offers } : {}),
    ...(rules?.length ? { rules } : {}),
  });
}

function archiveSuspendedCheckpoint(state: GenericRemixState): GenericRemixState | undefined {
  if (!state.checkpoint_suspended) return state;
  if ((state.suspended_checkpoints?.length ?? 0) >= 128) return undefined;
  const archivedIds = new Set<string>(["checkpoint"]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const entity of state.entities) {
      // Carried items (location_id === "remix:player") stay active across checkpoint suspension.
      const parent = entity.kind === "location" ? entity.anchor_id : entity.location_id;
      if (!archivedIds.has(entity.id) && archivedIds.has(parent)) {
        archivedIds.add(entity.id);
        changed = true;
      }
    }
  }
  const entities = state.entities.filter((entity) => archivedIds.has(entity.id));
  const facts = state.facts.filter((fact) => archivedIds.has(fact.subject_id));
  const speechMatches = (entry: GenericSpeechRecord) => speechReferencesAny(entry, archivedIds);
  const archivedSpeech = (state.speech_log ?? []).filter(speechMatches);
  const activeSpeech = (state.speech_log ?? []).filter((entry) => !speechMatches(entry));
  // Player beliefs (actor_id === "remix:player") remain active as historical provenance.
  const archivedBeliefs = (state.beliefs ?? []).filter((belief) => archivedIds.has(belief.actor_id));
  const activeBeliefs = (state.beliefs ?? []).filter((belief) => !archivedIds.has(belief.actor_id));
  const relMatches = (rel: NonNullable<GenericRemixState["relationships"]>[number]) =>
    archivedIds.has(rel.actor_id) || archivedIds.has(rel.target_id);
  const archivedRelationships = (state.relationships ?? []).filter(relMatches);
  const activeRelationships = (state.relationships ?? []).filter((rel) => !relMatches(rel));
  const offerMatches = (offer: NonNullable<GenericRemixState["offers"]>[number]) =>
    archivedIds.has(offer.anchor_id) || archivedIds.has(offer.giver_id) || archivedIds.has(offer.recipient_id) ||
    (offer.item_id !== undefined && archivedIds.has(offer.item_id)) ||
    (offer.requested_item_id !== undefined && archivedIds.has(offer.requested_item_id));
  const archivedOffers = (state.offers ?? []).filter(offerMatches);
  const activeOffers = (state.offers ?? []).filter((offer) => !offerMatches(offer));
  const ruleMatches = (rule: GenericBehaviorRule) => ruleReferences(rule).some(({ id }) => archivedIds.has(id));
  const archivedRules = (state.rules ?? []).filter(ruleMatches);
  const activeRules = (state.rules ?? []).filter((rule) => !ruleMatches(rule));

  const hasArchived = Boolean(state.checkpoint_presentation) || entities.length > 0 || facts.length > 0 ||
    archivedSpeech.length > 0 || archivedBeliefs.length > 0 || archivedRelationships.length > 0 ||
    archivedOffers.length > 0 || archivedRules.length > 0;
  if (!hasArchived) {
    const cleared = GenericRemixState.safeParse({ ...state, checkpoint_suspended: undefined });
    return cleared.success ? cleared.data : undefined;
  }

  const group = {
    ...(state.checkpoint_presentation ? { presentation: state.checkpoint_presentation } : {}),
    entities,
    facts,
    ...(archivedSpeech.length ? { speech_log: archivedSpeech } : {}),
    ...(archivedBeliefs.length ? { beliefs: archivedBeliefs } : {}),
    ...(archivedRelationships.length ? { relationships: archivedRelationships } : {}),
    ...(archivedOffers.length ? { offers: archivedOffers } : {}),
    ...(archivedRules.length ? { rules: archivedRules } : {}),
  };
  const candidate = GenericRemixState.safeParse({
    ...state,
    checkpoint_presentation: undefined,
    checkpoint_suspended: undefined,
    entities: state.entities.filter((entity) => !archivedIds.has(entity.id)),
    facts: state.facts.filter((fact) => !archivedIds.has(fact.subject_id)),
    speech_log: activeSpeech.length ? activeSpeech : undefined,
    beliefs: activeBeliefs.length ? activeBeliefs : undefined,
    relationships: activeRelationships.length ? activeRelationships : undefined,
    offers: activeOffers.length ? activeOffers : undefined,
    rules: activeRules.length ? activeRules : undefined,
    suspended_checkpoints: [...(state.suspended_checkpoints ?? []), group],
  });
  return candidate.success ? candidate.data : undefined;
}

export function genericRemixEffects(action: Exclude<GenericRemixAction, { kind: "remix.rule" | "remix.interact" }>,
  anchor_id: GenericAnchorId) {
  const anchorEntity = anchor_id === "checkpoint" ? "remix:checkpoint" : anchor_id;
  if (action.kind === "presentation.scene") {
    return [{ entity_id: anchorEntity, field: "presentation:scene", change: "write" as const }];
  }
  if (action.kind === "remix.entity") {
    return [{ entity_id: action.entity_id ?? anchorEntity, field: `remix:${action.op}`, change: "write" as const }];
  }
  if (action.kind === "remix.fact") {
    return [{ entity_id: action.subject === "room" ? anchorEntity : action.subject, field: action.field, change: "write" as const }];
  }
  return [{ entity_id: action.target_id ?? anchorEntity, field: `remix:${action.transition}`, change: "write" as const }];
}

export function genericRemixCapabilityFor(action: GenericRemixAction): string {
  return action.kind === "presentation.scene" ? genericSceneCapability : genericRemixWorldCapability;
}

export function applyScenePresentation(state: GenericRemixState | undefined,
  action: ScenePresentationAction, anchor_id: GenericAnchorId, revision: number): {
  next: GenericRemixState | undefined;
  prior: unknown;
  proposed: unknown;
  event: GenericRemixEvent;
} | undefined {
  const base = state ?? emptyGenericRemixState();
  const overlayIndex = !isRoomId(anchor_id) && anchor_id !== "checkpoint"
    ? base.entities.findIndex((entity) => entity.kind === "location" && entity.id === anchor_id) : -1;
  if (overlayIndex >= 0) {
    const existing = base.entities[overlayIndex]!;
    if (existing.kind !== "location") return undefined;
    if (action.clear || action.notes !== undefined) return undefined; // Overlay rooms must keep label + description; use remix.fact for notes.
    const nextLabel = action.name ?? existing.label;
    const nextDesc = action.description ?? existing.description;
    if (nextLabel === existing.label && nextDesc === existing.description && action.notes === undefined) return undefined;
    const updated: GenericRemixEntity = { ...existing, label: nextLabel, description: nextDesc };
    const nextEntities = base.entities.map((item, idx) => idx === overlayIndex ? updated : item);
    return {
      next: compactGenericRemixState({ ...base, entities: nextEntities }),
      prior: { label: existing.label, description: existing.description },
      proposed: { label: updated.label, description: updated.description },
      event: { kind: "presentation.scene", scope: "overlay_room", anchor_id, name: updated.label, description: updated.description },
    };
  }
  const current = anchor_id === "checkpoint"
    ? (base.checkpoint_suspended ? undefined : base.checkpoint_presentation)
    : isRoomId(anchor_id) ? base.rooms[anchor_id] : undefined;
  const scope = anchor_id === "checkpoint" ? "checkpoint" as const : "native_room" as const;
  if (action.clear) {
    const clearable = anchor_id === "checkpoint" ? base.checkpoint_presentation : current;
    if (!clearable) return undefined;
    const nextState: GenericRemixState = anchor_id === "checkpoint"
      ? { ...base, checkpoint_presentation: undefined, checkpoint_suspended: undefined }
      : { ...base, rooms: Object.fromEntries(Object.entries(base.rooms).filter(([id]) => id !== anchor_id)) };
    return {
      next: compactGenericRemixState(nextState),
      prior: { ...(clearable.name ? { name: clearable.name } : {}),
        ...(clearable.description ? { description: clearable.description } : {}),
        ...(clearable.notes ? { notes: clearable.notes } : {}) },
      proposed: null,
      event: { kind: "presentation.scene", scope, anchor_id, cleared: true },
    };
  }
  const nextName = action.name ?? current?.name;
  const nextDescription = action.description ?? current?.description;
  const nextNotes = action.notes ?? current?.notes;
  if (nextName === undefined && nextDescription === undefined && nextNotes === undefined) return undefined;
  if (current && nextName === current.name && nextDescription === current.description && nextNotes === current.notes) return undefined;
  const entry = {
    ...(nextName !== undefined ? { name: nextName } : {}),
    ...(nextDescription !== undefined ? { description: nextDescription } : {}),
    ...(nextNotes !== undefined ? { notes: nextNotes } : {}),
    updated_at_revision: revision,
  };
  const nextState: GenericRemixState = anchor_id === "checkpoint"
    ? { ...base, checkpoint_presentation: entry, checkpoint_suspended: undefined }
    : { ...base, rooms: { ...base.rooms, [anchor_id]: entry } };
  const stripRev = (value?: ScenePresentationEntry) => value ? {
    ...(value.name !== undefined ? { name: value.name } : {}),
    ...(value.description !== undefined ? { description: value.description } : {}),
    ...(value.notes !== undefined ? { notes: value.notes } : {}),
  } : null;
  return {
    next: compactGenericRemixState(nextState),
    prior: stripRev(current),
    proposed: stripRev(entry),
    event: {
      kind: "presentation.scene", scope, anchor_id,
      ...(nextName !== undefined ? { name: nextName } : {}),
      ...(nextDescription !== undefined ? { description: nextDescription } : {}),
      ...(nextNotes !== undefined ? { notes: nextNotes } : {}),
    },
  };
}

export type GenericTransitionSource = {
  checkpoint: {
    story_sha256: string;
    revision: number;
    checkpoint_format: string;
    native_state: { pending_input: { kind: "line" | "character" | "halted" }; payload_sha256: string };
    clocks: { policy: "native_running" | "native_paused" };
  };
  generic_remix?: GenericRemixState | undefined;
};

export function applyGenericRemixTransition(before: GenericTransitionSource, action: GenericRemixAction,
  planning: Pick<GenericRemixPlanningSnapshot, "location_scope" | "anchor_id" | "persists_on_revisit" | "native_room_name">,
  proposalDigest: string, semantics: "archive-v1" | "legacy" = "archive-v1") {
  if (action.kind === "remix.rule" || action.kind === "remix.interact") {
    return failure("CAPABILITY_MISSING", `Generic remix ${action.kind} execution is not enabled yet.`);
  }

  const { location_scope: scope, anchor_id } = planning;
  const original = before.generic_remix ?? emptyGenericRemixState();
  const base = semantics === "archive-v1" && action.kind !== "remix.navigate" && anchor_id === "checkpoint"
    ? archiveSuspendedCheckpoint(original) : original;
  if (!base) return failure("ABORTED", "The suspended checkpoint archive limit has been reached.");
  const nextRevision = before.checkpoint.revision + 1;
  if (!isGenericNative(before.checkpoint)) {
    return failure("CAPABILITY_MISSING", "Generic remix actions require a generic Z5 adventure.");
  }

  if (action.kind === "presentation.scene") {
    const applied = applyScenePresentation(base, action, anchor_id, nextRevision);
    if (!applied) return failure("VALIDATION_FAILED", "The scene presentation edit changes nothing or targets an unavailable room.");
    const preview: GenericRemixDiffPreview = {
      action_kind: "presentation.scene", location_scope: scope, anchor_id,
      persists_on_revisit: planning.persists_on_revisit,
      ...(planning.native_room_name ? { native_room_name: planning.native_room_name } : {}),
      prior: applied.prior as Json, proposed: applied.proposed as Json,
    };
    return ok({
      nextState: applied.next, event: applied.event, preview, time: "none" as const, time_cost: 0,
      output: [] as string[], facts: [] as string[], outcome: "success" as const,
      policyClock: before.checkpoint.clocks.policy,
    });
  }

  if (action.kind === "remix.entity") {
    if (action.op === "add") {
      if (base.entities.length + (base.suspended_checkpoints ?? []).reduce((sum, entry) => sum + entry.entities.length, 0) >= 256)
        return failure("ABORTED", "Maximum remix entity count reached for this branch.");
      const id = action.entity_id ?? `remix:${action.entity_kind!}-${proposalDigest.slice(0, 16)}`;
      if (base.entities.some((entity) => entity.id === id) ||
          base.suspended_checkpoints?.some((entry) => entry.entities.some((entity) => entity.id === id))) {
        return failure("VALIDATION_FAILED", "A remix entity with that ID already exists.");
      }
      const created: GenericRemixEntity = action.entity_kind === "location"
        ? { id, kind: "location", label: action.label!, description: action.description!,
          anchor_id, exit_label: action.exit_label ?? action.label!.slice(0, 128).trimEnd() }
        : action.entity_kind === "item"
          ? { id, kind: "item", label: action.label!, ...(action.description ? { description: action.description } : {}),
            location_id: action.holder === "player" ? genericRemixPlayer : anchor_id }
          : { id, kind: "character", label: action.label!, ...(action.description ? { description: action.description } : {}),
            location_id: anchor_id };
      const parsed = GenericRemixEntity.safeParse(created);
      if (!parsed.success) return failure("VALIDATION_FAILED", "Invalid remix entity parameters.");
      const nextState = compactGenericRemixState({ ...base, entities: [...base.entities, parsed.data] });
      const preview: GenericRemixDiffPreview = {
        action_kind: "remix.entity", location_scope: scope, anchor_id,
        persists_on_revisit: planning.persists_on_revisit,
        ...(planning.native_room_name ? { native_room_name: planning.native_room_name } : {}),
        prior: null, proposed: parsed.data as Json,
      };
      return ok({
        nextState, event: { kind: "remix.entity", op: "add", scope, anchor_id, entity_id: id, entity_kind: created.kind } satisfies GenericRemixEvent,
        preview, time: "none" as const, time_cost: 0, output: [] as string[], facts: [] as string[], outcome: "success" as const,
        policyClock: before.checkpoint.clocks.policy,
      });
    }
    const existing = base.entities.find((entity) => entity.id === action.entity_id);
    if (!existing) return failure("VALIDATION_FAILED", "Target remix entity does not exist.");
    const accessible = existing.kind === "location"
      ? existing.anchor_id === anchor_id || existing.id === anchor_id
      : existing.location_id === anchor_id || (existing.kind === "item" && (existing.location_id === genericRemixPlayer ||
        base.entities.some((entity) => entity.kind === "character" && entity.id === existing.location_id && entity.location_id === anchor_id)));
    if (!accessible) return failure("CAPABILITY_MISSING", "That remix entity is not in the current scene.");
    if (action.op === "remove") {
      if (existing.kind === "character" && base.entities.some((entity) => entity.kind === "item" && entity.location_id === existing.id)) {
        return failure("VALIDATION_FAILED", "Move or remove the items held by this character before removing them.");
      }
      if (existing.kind === "location") {
        if (base.active_overlay_room?.room_id === existing.id) {
          return failure("VALIDATION_FAILED", "Return to the prior room before removing the room you are standing in.");
        }
        const hasDependents = base.entities.some((other) => other.id !== existing.id &&
          (other.kind === "location" ? other.anchor_id === existing.id : other.location_id === existing.id));
        if (hasDependents) {
          return failure("VALIDATION_FAILED", "Remove nested remix items, characters, and connected exits before removing this room.");
        }
      }
      const hasRuleDependents = (base.rules ?? []).some((rule) => ruleReferences(rule).some(({ id }) => id === existing.id));
      if (hasRuleDependents) {
        return failure("VALIDATION_FAILED", "Remove remix behavior rules referencing this entity before removing it.");
      }
      const hasOpenOfferDependents = (base.offers ?? []).some((offer) => offer.status === "open" && (
        offer.anchor_id === existing.id || offer.giver_id === existing.id || offer.recipient_id === existing.id ||
        offer.item_id === existing.id || offer.requested_item_id === existing.id));
      if (hasOpenOfferDependents) {
        return failure("VALIDATION_FAILED", "Resolve or withdraw open offers referencing this entity before removing it.");
      }
      const nextEntities = base.entities.filter((entity) => entity.id !== existing.id);
      const nextFacts = base.facts.filter((fact) => fact.subject_id !== existing.id);
      // Clean up the removed character's own live beliefs and active relationship edges,
      // while preserving historical provenance (speech_log, resolved offers, and other actors' beliefs).
      const nextBeliefs = base.beliefs?.filter((belief) => belief.actor_id !== existing.id);
      const nextRelationships = base.relationships?.filter((rel) => rel.actor_id !== existing.id && rel.target_id !== existing.id);
      const nextState = compactGenericRemixState({
        ...base,
        entities: nextEntities,
        facts: nextFacts,
        beliefs: nextBeliefs?.length ? nextBeliefs : undefined,
        relationships: nextRelationships?.length ? nextRelationships : undefined,
      });
      const preview: GenericRemixDiffPreview = {
        action_kind: "remix.entity", location_scope: scope, anchor_id, persists_on_revisit: planning.persists_on_revisit,
        ...(planning.native_room_name ? { native_room_name: planning.native_room_name } : {}),
        prior: existing as Json, proposed: null,
      };
      return ok({
        nextState, event: { kind: "remix.entity", op: "remove", scope, anchor_id, entity_id: existing.id, entity_kind: existing.kind } satisfies GenericRemixEvent,
        preview, time: "none" as const, time_cost: 0, output: [] as string[], facts: [] as string[], outcome: "success" as const,
        policyClock: before.checkpoint.clocks.policy,
      });
    }
    // op === "update"
    const updated: GenericRemixEntity = existing.kind === "location"
      ? { ...existing, label: action.label ?? existing.label, description: action.description ?? existing.description,
        exit_label: action.exit_label ?? existing.exit_label }
      : existing.kind === "item"
        ? { ...existing, label: action.label ?? existing.label,
          ...((action.description ?? existing.description) !== undefined ? { description: action.description ?? existing.description } : {}),
          location_id: action.holder === "player" ? genericRemixPlayer : action.holder === "room" ? anchor_id : existing.location_id }
        : { ...existing, label: action.label ?? existing.label,
          ...((action.description ?? existing.description) !== undefined ? { description: action.description ?? existing.description } : {}) };
    if (canonicalJson(existing) === canonicalJson(updated)) return failure("VALIDATION_FAILED", "The entity edit changes nothing.");
    const nextEntities = base.entities.map((entity) => entity.id === existing.id ? updated : entity);
    const nextState = compactGenericRemixState({ ...base, entities: nextEntities });
    const preview: GenericRemixDiffPreview = {
      action_kind: "remix.entity", location_scope: scope, anchor_id, persists_on_revisit: planning.persists_on_revisit,
      ...(planning.native_room_name ? { native_room_name: planning.native_room_name } : {}),
      prior: existing as Json, proposed: updated as Json,
    };
    return ok({
      nextState, event: { kind: "remix.entity", op: "update", scope, anchor_id, entity_id: existing.id, entity_kind: existing.kind } satisfies GenericRemixEvent,
      preview, time: "none" as const, time_cost: 0, output: [] as string[], facts: [] as string[], outcome: "success" as const,
      policyClock: before.checkpoint.clocks.policy,
    });
  }

  if (action.kind === "remix.fact") {
    if (action.field === spoolThread.field && (action.subject !== "room" || anchor_id !== spoolThread.anchor ||
        scope !== "native_room" || !planning.persists_on_revisit ||
        action.op === "set" && (action.value !== spoolThread.ready || action.visibility === "owner"))) {
      return failure("CAPABILITY_MISSING", "The exact thread-pinning action can only be approved in the qualified Weaving Gallery.");
    }
    const subjectId = action.subject === "room" ? anchor_id : action.subject;
    if (action.subject !== "room") {
      const entity = base.entities.find((entry) => entry.id === action.subject);
      if (!entity) return failure("VALIDATION_FAILED", "Target entity for remix.fact does not exist.");
      const accessible = entity.kind === "location"
        ? entity.anchor_id === anchor_id || entity.id === anchor_id
        : entity.location_id === anchor_id || (entity.kind === "item" && entity.location_id === genericRemixPlayer);
      if (!accessible) return failure("CAPABILITY_MISSING", "That remix entity is not accessible from the current scene.");
    }
    const prior = base.facts.find((fact) => fact.subject_id === subjectId && fact.field === action.field);
    if (action.op === "remove") {
      if (!prior) return failure("VALIDATION_FAILED", "No matching remix fact exists to remove.");
      const nextFacts = base.facts.filter((fact) => !(fact.subject_id === subjectId && fact.field === action.field));
      const nextState = compactGenericRemixState({ ...base, facts: nextFacts });
      const preview: GenericRemixDiffPreview = {
        action_kind: "remix.fact", location_scope: scope, anchor_id, persists_on_revisit: planning.persists_on_revisit,
        ...(planning.native_room_name ? { native_room_name: planning.native_room_name } : {}),
        prior, proposed: null,
      };
      return ok({
        nextState, event: { kind: "remix.fact", op: "remove", scope, anchor_id, subject_id: subjectId, field: action.field } satisfies GenericRemixEvent,
        preview, time: "none" as const, time_cost: 0, output: [] as string[], facts: [] as string[], outcome: "success" as const,
        policyClock: before.checkpoint.clocks.policy,
      });
    }
    const visibility = action.visibility ?? prior?.visibility ?? "player";
    const originalFactId = `fact:${canonicalDigest([subjectId, action.field]).slice(0, 24)}`;
    const reusedFactId = base.suspended_checkpoints?.some((entry) => entry.facts.some((fact) => fact.id === originalFactId));
    const nextFact: GenericRemixFact = {
      id: prior?.id ?? (reusedFactId ? `fact:${canonicalDigest([subjectId, action.field, proposalDigest]).slice(0, 24)}` : originalFactId),
      subject_id: subjectId, field: action.field, value: action.value!, visibility,
    };
    if (prior && canonicalJson(prior) === canonicalJson(nextFact)) {
      return failure("VALIDATION_FAILED", "The remix fact edit changes nothing.");
    }
    if (!prior && base.facts.length + (base.suspended_checkpoints ?? []).reduce((sum, entry) => sum + entry.facts.length, 0) >= 512)
      return failure("ABORTED", "Maximum remix fact count reached for this branch.");
    const nextFacts = prior
      ? base.facts.map((fact) => fact.subject_id === subjectId && fact.field === action.field ? nextFact : fact)
      : [...base.facts, nextFact];
    const nextState = compactGenericRemixState({ ...base, facts: nextFacts });
    const preview: GenericRemixDiffPreview = {
      action_kind: "remix.fact", location_scope: scope, anchor_id, persists_on_revisit: planning.persists_on_revisit,
      ...(planning.native_room_name ? { native_room_name: planning.native_room_name } : {}),
      prior: prior ?? null, proposed: nextFact,
    };
    return ok({
      nextState, event: { kind: "remix.fact", op: "set", scope, anchor_id, subject_id: subjectId, field: action.field, visibility } satisfies GenericRemixEvent,
      preview, time: "none" as const, time_cost: 0, output: [] as string[], facts: [] as string[], outcome: "success" as const,
      policyClock: before.checkpoint.clocks.policy,
    });
  }

  // action.kind === "remix.navigate" (Play mode)
  const overlay = base.active_overlay_room;
  if (action.transition === "enter" || action.transition === "move") {
    if (action.transition === "enter" && overlay) {
      return failure("VALIDATION_FAILED", "Already inside an overlay room; use move or return.");
    }
    if (action.transition === "move" && !overlay) {
      return failure("VALIDATION_FAILED", "Use enter to move from a native room into an anchored overlay room.");
    }
    const dest = base.entities.find((entity) => entity.kind === "location" && entity.id === action.target_id);
    if (!dest || dest.kind !== "location") return failure("VALIDATION_FAILED", "Target overlay room does not exist.");
    const currentOverlay = overlay ? base.entities.find((entity) => entity.id === overlay.room_id && entity.kind === "location") : undefined;
    const canReach = (anchor_id !== "checkpoint" || !base.checkpoint_suspended) &&
      (dest.anchor_id === anchor_id || (currentOverlay?.kind === "location" && dest.id === currentOverlay.anchor_id));
    if (!canReach) return failure("CAPABILITY_MISSING", "No exit from the current location leads to that overlay room.");
    const capsule_id = overlay?.capsule_id ?? `capsule:${canonicalDigest([proposalDigest, before.checkpoint.native_state.payload_sha256])}`;
    const pendingKind = before.checkpoint.native_state.pending_input.kind;
    if (pendingKind === "halted") return failure("CAPABILITY_MISSING", "Cannot pause a halted native VM.");
    const nativeAnchor = overlay?.native_anchor_id ?? (anchor_id === "checkpoint" ? "checkpoint" : isRoomId(anchor_id) ? anchor_id : "checkpoint");
    const nextOverlay = {
      room_id: dest.id,
      native_anchor_id: nativeAnchor,
      capsule_id,
      native_payload_sha256: before.checkpoint.native_state.payload_sha256,
      pending: pendingKind,
    };
    const nextState = compactGenericRemixState({ ...base, active_overlay_room: nextOverlay });
    return ok({
      nextState,
      event: { kind: "remix.navigate", transition: action.transition, anchor_id, target_id: dest.id, room_id: dest.id, capsule_id } satisfies GenericRemixEvent,
      preview: undefined,
      time: "none" as const, time_cost: 0, output: [] as string[],
      facts: [`Entered ${dest.label}: ${dest.description}`], outcome: "success" as const,
      policyClock: "native_paused" as const,
    });
  }

  if (action.transition === "return") {
    if (!overlay) return failure("VALIDATION_FAILED", "Not currently inside an overlay room.");
    const nextState = compactGenericRemixState({ ...base, active_overlay_room: undefined });
    return ok({
      nextState,
      event: { kind: "remix.navigate", transition: "return", anchor_id, room_id: overlay.room_id, capsule_id: overlay.capsule_id } satisfies GenericRemixEvent,
      preview: undefined,
      time: "none" as const, time_cost: 0, output: [] as string[],
      facts: [`Returned to native scene (${overlay.native_anchor_id}).`], outcome: "success" as const,
      policyClock: "native_running" as const,
    });
  }

  if (action.transition === "take" || action.transition === "drop") {
    if (semantics !== "legacy" && anchor_id === "checkpoint" && base.checkpoint_suspended) {
      return failure("CAPABILITY_MISSING", "The earlier checkpoint's entities are suspended and cannot be accessed from this scene.");
    }
    const item = base.entities.find((entity) => entity.kind === "item" && entity.id === action.target_id);
    if (!item || item.kind !== "item") return failure("VALIDATION_FAILED", "Target remix item does not exist.");
    const expectedFrom = action.transition === "take" ? anchor_id : genericRemixPlayer;
    const targetTo = action.transition === "take" ? genericRemixPlayer : anchor_id;
    if (item.location_id !== expectedFrom) {
      return failure("VALIDATION_FAILED", action.transition === "take" ? "That item is not in the current scene." : "You are not carrying that item.");
    }
    const nextEntities = base.entities.map((entry) => entry.id === item.id && entry.kind === "item"
      ? { ...entry, location_id: targetTo } : entry);
    const nextState = compactGenericRemixState({ ...base, entities: nextEntities });
    return ok({
      nextState,
      event: { kind: "remix.navigate", transition: action.transition, anchor_id, target_id: item.id } satisfies GenericRemixEvent,
      preview: undefined,
      time: "none" as const, time_cost: 0, output: [] as string[],
      facts: [action.transition === "take" ? `Took ${item.label}.` : `Dropped ${item.label}.`], outcome: "success" as const,
      policyClock: before.checkpoint.clocks.policy,
    });
  }

  // transition === "interact"
  const target = action.target_id
    ? base.entities.find((entity) => entity.id === action.target_id && entity.kind !== "location" &&
      (entity.location_id === anchor_id || (entity.kind === "item" && entity.location_id === genericRemixPlayer)))
    : undefined;
  if (semantics !== "legacy" && anchor_id === "checkpoint" && base.checkpoint_suspended &&
      target && target.kind !== "location" && target.location_id === "checkpoint") {
    return failure("CAPABILITY_MISSING", "The earlier checkpoint's entities are suspended and cannot be accessed from this scene.");
  }
  if (action.target_id && !target) return failure("CAPABILITY_MISSING", "That remix item or character is not present here.");
  return ok({
    nextState: before.generic_remix,
    event: { kind: "remix.navigate", transition: "interact", anchor_id, ...(target ? { target_id: target.id } : {}) } satisfies GenericRemixEvent,
    preview: undefined,
    time: "overlay" as const, time_cost: 0, output: [] as string[],
    facts: [target ? `Attempted interaction with ${target.label}.` : "An interaction was attempted."],
    outcome: "unresolved" as const,
    policyClock: before.checkpoint.clocks.policy,
  });
}

/**
 * Updates `generic_remix` when a native Play turn advances the story VM.
 * Preserves approved room and checkpoint edits rather than silently discarding them:
 * - On dynamically reused room detection, records the room object in `dynamic_rooms` while retaining
 *   earlier `rooms` edits. A known prior anchor can remain visible provisionally with a warning.
 * - Keep checkpoint edits active while continuity is unknown. Suspend only when two verified
 *   room identities differ; missing or changed headlines do not establish that mismatch.
 */
export function advanceGenericRemixOnNativePlay(before: GenericRemixState | undefined,
  beforeInspection: GenericNativeInspection | undefined, afterInspection: GenericNativeInspection | undefined,
  legacyCandidate?: NativeRoomId): GenericRemixState | undefined {
  if (!before) {
    const reused = detectDynamicRoomReuse(beforeInspection, afterInspection);
    return reused !== undefined ? emptyGenericRemixState([reused]) : undefined;
  }
  const reused = detectDynamicRoomReuse(beforeInspection, afterInspection);
  const dynamicRooms = reused !== undefined && !before.dynamic_rooms.includes(reused)
    ? [...before.dynamic_rooms, reused] : before.dynamic_rooms;

  const beforeRoom = beforeInspection?.room.status === "verified" ? beforeInspection.room.id : undefined;
  const afterRoom = afterInspection?.room.status === "verified" ? afterInspection.room.id : undefined;
  const priorVerifiedRoom = beforeRoom ?? before.last_verified_room;
  const verifiedMismatch = priorVerifiedRoom !== undefined && afterRoom !== undefined && priorVerifiedRoom !== afterRoom;
  const nextSuspended = hasCheckpointArtifacts(before) && (before.checkpoint_suspended || verifiedMismatch) ? true : undefined;
  const lastVerifiedRoom = afterRoom ?? beforeRoom ?? before.last_verified_room;
  const provisionalRoom = verifiedMismatch ? undefined : before.provisional_room ??
    (!before.last_verified_room && !before.checkpoint_suspended && !hasCheckpointArtifacts(before) &&
      legacyCandidate && nativeAnchors(before).has(legacyCandidate) ? legacyCandidate : undefined);

  return compactGenericRemixState({
    ...before,
    rooms: before.rooms,
    ...(before.checkpoint_presentation ? { checkpoint_presentation: before.checkpoint_presentation } : {}),
    ...(nextSuspended ? { checkpoint_suspended: true as const } : { checkpoint_suspended: undefined }),
    ...(lastVerifiedRoom ? { last_verified_room: lastVerifiedRoom } : {}),
    ...(provisionalRoom ? { provisional_room: provisionalRoom } : { provisional_room: undefined }),
    dynamic_rooms: dynamicRooms,
    entities: before.entities,
    facts: before.facts,
    active_overlay_room: undefined,
  });
}

function hasInteractiveCollections(state: GenericRemixState | undefined): boolean {
  return Boolean(state?.speech_log?.length || state?.beliefs?.length || state?.relationships?.length ||
    state?.offers?.length || state?.rules?.length);
}

/** Structural check between two states on a native Play turn (story-independent for `history.ts`). */
export function genericRemixNativeAdvanceConsistent(before: GenericRemixState | undefined, after: GenericRemixState | undefined): boolean {
  if (before?.active_overlay_room || after?.active_overlay_room) return false;
  if (!before) {
    return !after || (Object.keys(after.rooms).length === 0 && after.entities.length === 0 &&
      after.facts.length === 0 && !after.checkpoint_presentation && !after.checkpoint_suspended && !after.last_verified_room && !after.provisional_room &&
      !after.suspended_checkpoints?.length && !hasInteractiveCollections(after) && after.dynamic_rooms.length <= 1);
  }
  if (!after) return false;
  if (before.last_verified_room && !after.last_verified_room) return false;
  if (before.provisional_room && !after.provisional_room && !after.last_verified_room) return false;
  if (after.provisional_room && after.provisional_room !== before.provisional_room &&
      (before.provisional_room || !nativeAnchors(before).has(after.provisional_room))) return false;
  if (after.dynamic_rooms.length < before.dynamic_rooms.length ||
      after.dynamic_rooms.length > before.dynamic_rooms.length + 1 ||
      !before.dynamic_rooms.every((num) => after.dynamic_rooms.includes(num))) return false;
  if (canonicalJson(after.checkpoint_presentation ?? null) !== canonicalJson(before.checkpoint_presentation ?? null)) {
    return false;
  }
  const hasCheckpoint = hasCheckpointArtifacts(before);
  const validSuspension = hasCheckpoint
    ? (after.checkpoint_suspended === before.checkpoint_suspended || after.checkpoint_suspended === true)
    : after.checkpoint_suspended === undefined;
  return validSuspension &&
    canonicalJson(after.suspended_checkpoints ?? []) === canonicalJson(before.suspended_checkpoints ?? []) &&
    canonicalJson(after.rooms) === canonicalJson(before.rooms) &&
    canonicalJson(after.entities) === canonicalJson(before.entities) &&
    canonicalJson(after.facts) === canonicalJson(before.facts) &&
    canonicalJson(after.speech_log ?? []) === canonicalJson(before.speech_log ?? []) &&
    canonicalJson(after.beliefs ?? []) === canonicalJson(before.beliefs ?? []) &&
    canonicalJson(after.relationships ?? []) === canonicalJson(before.relationships ?? []) &&
    canonicalJson(after.offers ?? []) === canonicalJson(before.offers ?? []) &&
    canonicalJson(after.rules ?? []) === canonicalJson(before.rules ?? []);
}

/** Validate only the exact native-turn cleanup produced by the earlier generic-edit candidate. */
export function legacyGenericRemixNativeAdvanceConsistent(before: GenericRemixState | undefined,
  after: GenericRemixState | undefined): boolean {
  if (before?.active_overlay_room || before?.checkpoint_suspended || before?.suspended_checkpoints?.length ||
      before?.last_verified_room || after?.last_verified_room || before?.provisional_room || after?.provisional_room ||
      after?.suspended_checkpoints?.length || after?.active_overlay_room ||
      after?.checkpoint_presentation || after?.checkpoint_suspended ||
      hasInteractiveCollections(before) || hasInteractiveCollections(after)) return false;
  if (!before) return !after || (Object.keys(after.rooms).length === 0 && after.entities.length === 0 &&
    after.facts.length === 0 && after.dynamic_rooms.length <= 1);
  const removed = new Set<string>(["checkpoint"]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const entity of before.entities) {
      if (removed.has(entity.id)) continue;
      const parent = entity.kind === "location" ? entity.anchor_id : entity.location_id;
      if (removed.has(parent)) { removed.add(entity.id); changed = true; }
    }
  }
  const entities = before.entities.filter((entity) => !removed.has(entity.id));
  const entityIds = new Set(entities.map((entity) => entity.id));
  const facts = before.facts.filter((fact) => fact.subject_id !== "checkpoint" &&
    (!fact.subject_id.startsWith("remix:") || entityIds.has(fact.subject_id)));
  if (!after) return Object.keys(before.rooms).length === 0 && before.dynamic_rooms.length === 0 &&
    entities.length === 0 && facts.length === 0;
  if (after.dynamic_rooms.length < before.dynamic_rooms.length ||
      after.dynamic_rooms.length > before.dynamic_rooms.length + 1 ||
      !before.dynamic_rooms.every((num) => after.dynamic_rooms.includes(num))) return false;
  const added = new Set(after.dynamic_rooms.filter((num) => !before.dynamic_rooms.includes(num)));
  const rooms = Object.fromEntries(Object.entries(before.rooms).filter(([id]) => ![...added].some((num) => id.endsWith(`:room:${num}`))));
  return canonicalJson(after.rooms) === canonicalJson(rooms) && canonicalJson(after.entities) === canonicalJson(entities) &&
    canonicalJson(after.facts) === canonicalJson(facts);
}

export function historicalGenericRemixNativeAdvanceConsistent(before: GenericRemixState | undefined,
  after: GenericRemixState | undefined, marker?: "preserve-v1" | "preserve-v2"): boolean {
  return (genericRemixNativeAdvanceConsistent(before, after) &&
    (marker === "preserve-v2" || (before?.last_verified_room === after?.last_verified_room &&
      before?.provisional_room === after?.provisional_room))) ||
    (marker === undefined && legacyGenericRemixNativeAdvanceConsistent(before, after));
}

export function genericRemixImageValid(image: TurnImage): boolean {
  const remix = image.generic_remix;
  if (!remix) return true;
  if (!isGenericNative(image.checkpoint) || image.snapshot.entities.length > 0 ||
      image.snapshot.world !== undefined || image.checkpoint.bridge !== undefined ||
      image.checkpoint.clocks.native !== 0) {
    return false;
  }
  if (remix.last_verified_room && !remix.last_verified_room.startsWith(`native:${image.checkpoint.story_sha256}:room:`)) return false;
  if (remix.provisional_room && !remix.provisional_room.startsWith(`native:${image.checkpoint.story_sha256}:room:`)) return false;
  const overlay = remix.active_overlay_room;
  if (overlay) {
    if (image.checkpoint.clocks.policy !== "native_paused" ||
        overlay.native_payload_sha256 !== image.checkpoint.native_state.payload_sha256 ||
        overlay.pending !== image.checkpoint.native_state.pending_input.kind ||
        !remix.entities.some((entity) => entity.kind === "location" && entity.id === overlay.room_id)) {
      return false;
    }
  } else if (image.checkpoint.clocks.policy !== "native_running") {
    return false;
  }
  const activeEntities = new Map(remix.entities.map((entity) => [entity.id, entity]));
  const ids = new Set(activeEntities.keys());
  if (ids.size !== remix.entities.length) return false;
  for (const entity of remix.entities) {
    const parent = entity.kind === "location" ? entity.anchor_id : entity.location_id;
    if (parent.startsWith("remix:") && parent !== genericRemixPlayer && !ids.has(parent)) return false;
  }
  if (!remix.facts.every((fact) => !fact.subject_id.startsWith("remix:") || ids.has(fact.subject_id))) return false;
  const factIds = new Set(remix.facts.map((fact) => fact.id));
  if (factIds.size !== remix.facts.length) return false;

  const isActiveActor = (id: string) => id === genericRemixPlayer || activeEntities.get(id)?.kind === "character";
  const speechIds = new Set<string>();
  for (const entry of remix.speech_log ?? []) {
    if (speechIds.has(entry.id)) return false;
    speechIds.add(entry.id);
  }
  const beliefIds = new Set<string>();
  for (const belief of remix.beliefs ?? []) {
    if (beliefIds.has(belief.id) || !isActiveActor(belief.actor_id)) return false;
    beliefIds.add(belief.id);
  }
  const relKeys = new Set<string>();
  for (const rel of remix.relationships ?? []) {
    const key = `${rel.actor_id}\0${rel.target_id}`;
    if (relKeys.has(key) || !isActiveActor(rel.actor_id) || !isActiveActor(rel.target_id)) return false;
    relKeys.add(key);
  }
  const offerIds = new Set<string>();
  for (const offer of remix.offers ?? []) {
    if (offerIds.has(offer.id)) return false;
    offerIds.add(offer.id);
    if (offer.status === "open") {
      if (offer.anchor_id.startsWith("remix:") && activeEntities.get(offer.anchor_id)?.kind !== "location") return false;
      if (!isActiveActor(offer.giver_id) || !isActiveActor(offer.recipient_id)) return false;
      if (offer.item_id !== undefined && activeEntities.get(offer.item_id)?.kind !== "item") return false;
      if (offer.requested_item_id !== undefined && activeEntities.get(offer.requested_item_id)?.kind !== "item") return false;
    }
  }
  const ruleIds = new Set<string>();
  for (const rule of remix.rules ?? []) {
    if (ruleIds.has(rule.id)) return false;
    ruleIds.add(rule.id);
    if (!ruleReferences(rule).every(({ id, kind }) => {
      if (kind === "actor") return isActiveActor(id);
      if (kind === "item") return activeEntities.get(id)?.kind === "item";
      return activeEntities.has(id);
    })) return false;
  }

  const archivedEntityIds = new Set<string>();
  for (const archived of remix.suspended_checkpoints ?? []) {
    const reachable = new Set<string>(["checkpoint"]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const entity of archived.entities) {
        const parent = entity.kind === "location" ? entity.anchor_id : entity.location_id;
        if (!reachable.has(entity.id) && reachable.has(parent)) { reachable.add(entity.id); changed = true; }
      }
    }
    for (const entity of archived.entities) {
      if (ids.has(entity.id) || !reachable.has(entity.id)) return false;
      ids.add(entity.id);
      archivedEntityIds.add(entity.id);
    }
    for (const fact of archived.facts) {
      if (!reachable.has(fact.subject_id) || factIds.has(fact.id)) return false;
      factIds.add(fact.id);
    }
    for (const entry of archived.speech_log ?? []) {
      if (!speechReferencesAny(entry, reachable) || speechIds.has(entry.id)) return false;
      speechIds.add(entry.id);
    }
    for (const belief of archived.beliefs ?? []) {
      if (!reachable.has(belief.actor_id) || beliefIds.has(belief.id)) return false;
      beliefIds.add(belief.id);
    }
    for (const rel of archived.relationships ?? []) {
      const key = `${rel.actor_id}\0${rel.target_id}`;
      if ((!reachable.has(rel.actor_id) && !reachable.has(rel.target_id)) || relKeys.has(key)) return false;
      relKeys.add(key);
    }
    for (const offer of archived.offers ?? []) {
      const linked = reachable.has(offer.anchor_id) || reachable.has(offer.giver_id) || reachable.has(offer.recipient_id) ||
        (offer.item_id !== undefined && reachable.has(offer.item_id)) ||
        (offer.requested_item_id !== undefined && reachable.has(offer.requested_item_id));
      if (!linked || offerIds.has(offer.id)) return false;
      offerIds.add(offer.id);
    }
    for (const rule of archived.rules ?? []) {
      if (!ruleReferences(rule).some(({ id }) => reachable.has(id)) || ruleIds.has(rule.id)) return false;
      ruleIds.add(rule.id);
    }
  }
  // Active historical provenance (speech_log, resolved offers) may reference retired/removed entities,
  // but must not remain attached to entities that were archived into suspended_checkpoints.
  for (const entry of remix.speech_log ?? []) {
    if (speechReferencesAny(entry, archivedEntityIds)) return false;
  }
  for (const offer of remix.offers ?? []) {
    if (archivedEntityIds.has(offer.anchor_id) || archivedEntityIds.has(offer.giver_id) ||
        archivedEntityIds.has(offer.recipient_id) ||
        (offer.item_id !== undefined && archivedEntityIds.has(offer.item_id)) ||
        (offer.requested_item_id !== undefined && archivedEntityIds.has(offer.requested_item_id))) return false;
  }
  return true;
}

export function projectGenericRemixContext(image: TurnImage, inspection: GenericNativeInspection | undefined,
  editor: boolean, legacyCandidate?: NativeRoomId, canInteract = true): GenericRemixContext | undefined {
  const state = image.generic_remix;
  const { scope, anchor_id, persists_on_revisit } = resolveCurrentAnchor(state, inspection, legacyCandidate);
  if (!state && scope === "checkpoint" && !editor) return undefined;

  const entities = state?.entities ?? [];
  const overlay = state?.active_overlay_room;
  const activeOverlayEntity = overlay ? entities.find((e) => e.id === overlay.room_id && e.kind === "location") : undefined;

  const checkpointSuspended = scope === "checkpoint" && state?.checkpoint_suspended === true;
  const hasSuspendedCheckpoint = state?.checkpoint_suspended === true;

  let scene_presentation: GenericRemixContext["scene_presentation"];
  if (activeOverlayEntity && activeOverlayEntity.kind === "location") {
    scene_presentation = { owner: "remix", name: activeOverlayEntity.label, description: activeOverlayEntity.description };
  } else {
    const entry = scope === "native_room" && isRoomId(anchor_id) ? state?.rooms[anchor_id]
      : scope === "checkpoint" && !checkpointSuspended ? state?.checkpoint_presentation : undefined;
    if (entry) {
      scene_presentation = {
        owner: "remix",
        ...(entry.name !== undefined ? { name: entry.name } : {}),
        ...(entry.description !== undefined ? { description: entry.description } : {}),
        ...(entry.notes !== undefined ? { notes: entry.notes } : {}),
      };
    }
  }

  const roomEntities = checkpointSuspended ? []
    : entities.filter((entity) =>
      entity.kind === "location" ? entity.anchor_id === anchor_id : entity.location_id === anchor_id);
  const sceneCharacters = new Set(roomEntities.filter((entity) => entity.kind === "character").map((entity) => entity.id));
  if (editor && !checkpointSuspended) {
    roomEntities.push(...entities.filter((entity) => entity.kind === "item" && sceneCharacters.has(entity.location_id)));
  }
  const visibleIds = checkpointSuspended ? new Set<string>() : new Set<string>([anchor_id, ...roomEntities.map((e) => e.id)]);
  const remixInventory = entities.filter((entity) => entity.kind === "item" && entity.location_id === genericRemixPlayer);
  for (const item of remixInventory) visibleIds.add(item.id);

  // When inside a nested overlay room whose parent is another overlay room, also expose the parent return link.
  if (activeOverlayEntity && activeOverlayEntity.kind === "location" && activeOverlayEntity.anchor_id.startsWith("remix:")) {
    const parentLoc = entities.find((e) => e.id === activeOverlayEntity.anchor_id && e.kind === "location");
    if (parentLoc && parentLoc.kind === "location") {
      roomEntities.push({ ...parentLoc, exit_label: `Back to ${parentLoc.label}`.slice(0, 128).trimEnd() });
    }
  }

  const roomFacts = (state?.facts ?? []).filter((fact) =>
    visibleIds.has(fact.subject_id) && (editor || fact.visibility === "player") &&
    (fact.subject_id !== spoolThread.anchor || fact.field !== spoolThread.field || editor || canPinSpoolThread(image)));
  const beliefActors = new Set<string>([genericRemixPlayer, ...visibleIds]);
  const scopedBeliefs = (state?.beliefs ?? []).filter((belief) => beliefActors.has(belief.actor_id));
  const visibleBeliefs = scopedBeliefs.filter((belief): belief is PlayerVisibleBelief => belief.visibility === "player").slice(-64);
  const ownerBeliefs = editor
    ? scopedBeliefs.filter((belief): belief is OwnerOnlyBelief => belief.visibility === "owner").slice(-64)
    : [];

  const actors = new Set<string>([genericRemixPlayer, ...roomEntities.filter(({ kind }) => kind === "character").map(({ id }) => id)]);
  const pendingOffers = checkpointSuspended ? [] : (state?.offers ?? []).filter((offer) =>
    offer.anchor_id === anchor_id && offer.status === "open" && offer.recipient_id === genericRemixPlayer &&
    actors.has(offer.giver_id) && offer.created_at_revision <= image.checkpoint.revision);
  const recentSpeech = checkpointSuspended ? [] : (state?.speech_log ?? [])
    .filter((speech) => speech.anchor_id === anchor_id && speech.witness_ids.includes(genericRemixPlayer)).slice(-32);
  // A relationship can be a private rule effect. The current record has no disclosure evidence.
  const relationships = editor ? (state?.relationships ?? []).filter(({ actor_id, target_id }) =>
    actors.has(actor_id) && actors.has(target_id)).slice(-64) : [];
  const available: NonNullable<GenericRemixContext["available_interactions"]> = [];
  if (canInteract && !editor && image.checkpoint.native_state.pending_input.kind !== "halted") {
    const carried = new Set(remixInventory.map(({ id }) => id));
    const eligible = entities.filter((entity) => carried.has(entity.id) || (!checkpointSuspended &&
      (entity.kind === "location" ? entity.id === anchor_id || entity.anchor_id === anchor_id : entity.location_id === anchor_id)));
    for (const { id, label, kind } of eligible.slice(0, 64)) {
      const verbs: typeof available[number]["verbs"] = ["examine"];
      if (kind === "character") {
        verbs.push("talk");
        if (carried.size > 0) verbs.push("give");
        const fromActor = pendingOffers.filter(({ giver_id }) => giver_id === id);
        if (fromActor.length) verbs.push("offer.decline");
        if (fromActor.some(({ item_id, requested_item_id }) =>
          (!item_id || entities.some((entity) => entity.kind === "item" && entity.id === item_id && entity.location_id === id)) &&
          (!requested_item_id || carried.has(requested_item_id)))) verbs.push("offer.accept");
      } else if (kind === "item") {
        verbs.push("use");
        if (!checkpointSuspended) verbs.push(carried.has(id) ? "drop" : "take");
      } else if (id === overlay?.room_id && roomFacts.some((fact) =>
        fact.subject_id === id && fact.visibility === "player" && fact.field.startsWith("feature:"))) {
        verbs.push("feature");
      }
      available.push({ entity_id: id, label, kind, verbs });
    }
  }

  const hasDynamicSuspended = scope === "checkpoint" && Boolean(state?.dynamic_rooms.some((n) =>
    Object.keys(state.rooms).some((id) => id.endsWith(`:room:${n}`)) ||
    state.entities.some((e) => (e.kind === "location" ? e.anchor_id : e.location_id).endsWith(`:room:${n}`))));
  const hasUnqualifiedNativeEdits = !persists_on_revisit && !overlay && Boolean(state &&
    (Object.keys(state.rooms).some((id) => id !== anchor_id) || state.entities.some((entity) => {
      const parent = entity.kind === "location" ? entity.anchor_id : entity.location_id;
      return isRoomId(parent) && parent !== anchor_id;
    }) || state.facts.some((fact) => isRoomId(fact.subject_id) && fact.subject_id !== anchor_id)));
  const hasActiveCheckpointEdits = ((scope === "checkpoint" && !checkpointSuspended) ||
    (scope === "native_room" && !persists_on_revisit)) &&
    Boolean(scene_presentation || roomEntities.length > 0 || roomFacts.some((fact) => visibleIds.has(fact.subject_id) && !remixInventory.some((i) => i.id === fact.subject_id)));
  const limitationParts = [
    hasActiveCheckpointEdits ? "The edit's room continuity is unverified. It stays visible until a verified room mismatch, but may appear in another room after an undetected move." : undefined,
    hasSuspendedCheckpoint || hasDynamicSuspended || hasUnqualifiedNativeEdits || state?.suspended_checkpoints?.length
      ? "Earlier scene edits remain preserved and suspended; they cannot be attached to this location without verified identity." : undefined,
  ].filter((part): part is string => part !== undefined);
  const limitation = limitationParts.length ? limitationParts.join(" ") : undefined;

  const hasContent = Boolean(scene_presentation || activeOverlayEntity || roomEntities.length > 0 ||
    remixInventory.length > 0 || roomFacts.length > 0 || visibleBeliefs.length > 0 || ownerBeliefs.length > 0 ||
    pendingOffers.length > 0 || recentSpeech.length > 0 || relationships.length > 0 || limitation);
  if (!hasContent && scope === "checkpoint") return undefined;

  const payload = {
    location_scope: scope,
    anchor_id,
    persists_on_revisit,
    ...(limitation ? { limitation } : {}),
    ...(scene_presentation ? { scene_presentation } : {}),
    ...(overlay && activeOverlayEntity && activeOverlayEntity.kind === "location" ? {
      active_overlay_room: {
        room_id: overlay.room_id, label: activeOverlayEntity.label, description: activeOverlayEntity.description,
        native_anchor_id: overlay.native_anchor_id, capsule_id: overlay.capsule_id, native_paused: true,
      },
    } : {}),
    room_entities: roomEntities.map((entity) => ({
      id: entity.id, kind: entity.kind, label: entity.label,
      ...(editor && entity.kind === "item" && sceneCharacters.has(entity.location_id) ? { holder_id: entity.location_id } : {}),
      ...(entity.kind !== "location" && entity.description !== undefined ? { description: entity.description } : {}),
      ...(entity.kind === "location" ? { description: entity.description, exit_label: entity.exit_label } : {}),
    })),
    remix_inventory: remixInventory.map((item) => ({
      id: item.id, label: item.label, ...(item.description !== undefined ? { description: item.description } : {}),
    })),
    room_facts: roomFacts,
    ...(pendingOffers.length ? { pending_offers: pendingOffers } : {}),
    ...(recentSpeech.length ? { recent_speech: recentSpeech } : {}),
    ...(relationships.length ? { relationships } : {}),
    ...(available.length ? { available_interactions: available } : {}),
    ...(visibleBeliefs.length ? { visible_beliefs: visibleBeliefs } : {}),
    ...(ownerBeliefs.length ? { owner_beliefs: ownerBeliefs } : {}),
  };
  return editor ? GenericRemixContext.parse(payload) : GenericPlayRemixContext.parse(payload);
}
