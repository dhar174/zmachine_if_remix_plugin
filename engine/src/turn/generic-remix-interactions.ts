import { canonicalDigest, canonicalJson } from "../contracts.ts";
import type { Effect, RequestIdentity } from "../contracts.ts";
import { isGenericNative } from "../native/generic.ts";
import type { Result } from "../ports.ts";
import { failure, ok } from "./contracts.ts";
import type { TurnImage } from "./contracts.ts";
import { canPinSpoolThread, isSpoolThreadAction, spoolThread, spoolThreadFact } from "./spool-thread.ts";
import {
  GenericRemixState, NativeRoomId, RemixInteractAction, RemixNavigateAction, RemixRuleAction, genericRemixLimits, genericRemixPlayer,
} from "./generic-remix-contracts.ts";
import type {
  GenericAnchorId, GenericBehaviorRule, GenericBelief, GenericInteractionSemantics, GenericOffer, GenericRelationship, GenericRemixEntity,
  GenericRemixEvent, GenericRemixFact, GenericRemixPlanningSnapshot, GenericRuleCondition, GenericRuleEffect,
  GenericSpeechRecord, PlayerVisibleFact,
} from "./generic-remix-contracts.ts";
import { compactGenericRemixState, emptyGenericRemixState, genericRemixImageValid } from "./generic-remix.ts";

type InventoryAction = RemixNavigateAction & { transition: "take" | "drop" };
type Action = RemixInteractAction | RemixRuleAction | InventoryAction;
type Collection = "entities" | "facts" | "offers" | "relationships" | "beliefs" | "rules" | "speech_log" | "suspended_checkpoints";
type ReadDependency = { field: Effect; digest: string };

export function isInteractiveRemix(action: { kind: string; transition?: string | undefined }): action is Action {
  return action.kind === "remix.rule" || action.kind === "remix.interact" ||
    action.kind === "remix.navigate" && (action.transition === "take" || action.transition === "drop");
}

export function interactionAnchorDigest(before: TurnImage, anchor: Context["anchor"]): string {
  return canonicalDigest([before.snapshot.head, before.checkpoint.checkpoint_id, before.checkpoint.story_sha256,
    before.checkpoint.native_state.payload_sha256, anchor.location_scope, anchor.anchor_id]);
}
type InteractionEvent = Extract<GenericRemixEvent, { kind: "remix.interact" }>;
type Item = Extract<GenericRemixEntity, { kind: "item" }>;
type Character = Extract<GenericRemixEntity, { kind: "character" }>;
type RecordValue = Item | GenericRemixFact | GenericSpeechRecord | GenericBelief |
  GenericRelationship | GenericOffer | GenericBehaviorRule | GenericBelief[];

type Change = {
  id: string;
  origin: { kind: "action" | "proposal" } | { kind: "rule"; ruleId: string };
  field: Effect;
  before: RecordValue | null;
  after: RecordValue | null;
};

type Examination = {
  // The observation is the input to any rules triggered by examining, even if those rules change the observed fact.
  timing: "before_effects";
  target: Pick<GenericRemixEntity, "id" | "kind" | "label" | "description">;
  facts: PlayerVisibleFact[];
};

export type GenericInteractionCandidate = {
  semantics: GenericInteractionSemantics;
  nextState: GenericRemixState | undefined;
  eventId: string;
  event: GenericRemixEvent;
  changes: Change[];
  effects: Effect[];
  reads: ReadDependency[];
  outcome: "success" | "unresolved";
  examination?: Examination;
};

type Context = {
  requestId: RequestIdentity["request_id"];
  mode: "PLAY" | "EDITOR";
  semantics?: GenericInteractionSemantics | undefined;
  // Captured by the service's trusted planning path, or supplied by a recorded replay anchor.
  anchor: Pick<GenericRemixPlanningSnapshot, "location_scope" | "anchor_id" | "spool_thread_ready">;
};

type Draft = {
  state: GenericRemixState;
  anchor: GenericAnchorId;
  givenItemId?: string;
  fenced: boolean;
  revision: number;
  eventId: string;
  changes: Change[];
  reads: Map<Collection | "scene", ReadDependency>;
  basis: GenericRemixState;
  writes: Set<string>;
};

type Trigger = { event: InteractionEvent; speech?: GenericSpeechRecord; acceptedItem?: string };

const unavailable = (message: string) => failure("CAPABILITY_MISSING", message);
const invalid = (message: string) => failure("VALIDATION_FAILED", message);
const exceeded = () => failure("ABORTED", "The remix interaction exceeds its state or evaluation limits.");
const labelKey = (label: string) => label.normalize("NFC").trim().toLowerCase();
const compareIds = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function isPresent(entity: GenericRemixEntity, anchor: GenericAnchorId): boolean {
  return entity.kind === "location" ? entity.id === anchor || entity.anchor_id === anchor : entity.location_id === anchor;
}

function isEligible(entity: GenericRemixEntity, draft: Draft): boolean {
  return (entity.kind === "item" && entity.location_id === genericRemixPlayer) ||
    (!draft.fenced && (entity.id === draft.givenItemId || isPresent(entity, draft.anchor)));
}

// A bounded collection read includes absence, uniqueness and negative matches. Its
// evidence is from the committed input even when a rule consults the primary delta.
function read<K extends Collection>(draft: Draft, key: K): NonNullable<GenericRemixState[K]> {
  if (!draft.reads.has(key)) {
    draft.reads.set(key, {
      field: { entity_id: "remix:interaction-state", field: "collection:" + key, change: "read" },
      digest: canonicalDigest(draft.basis[key] ?? []),
    });
  }
  return draft.state[key] ?? [];
}

function actorPresent(draft: Draft, id: string): boolean {
  return id === genericRemixPlayer || (!draft.fenced &&
    read(draft, "entities").some(entity => entity.id === id && entity.kind === "character" && isPresent(entity, draft.anchor)));
}

function witnesses(draft: Draft): string[] {
  const local = draft.fenced ? [] : read(draft, "entities").filter((entity): entity is Character =>
    entity.kind === "character" && entity.location_id === draft.anchor);
  return [genericRemixPlayer, ...local.sort(compareIds).map(entity => entity.id)];
}

function resolveTarget<K extends GenericRemixEntity["kind"]>(draft: Draft, role: string, id: string | undefined,
  query: string | undefined, kinds: readonly K[], carriedOnly = false): Result<Extract<GenericRemixEntity, { kind: K }>> {
  if (id?.startsWith("native:")) return unavailable("This interaction requires a remix-owned target.");
  const eligible = read(draft, "entities").filter((entity): entity is Extract<GenericRemixEntity, { kind: K }> =>
    kinds.some(kind => kind === entity.kind) && isEligible(entity, draft) &&
    (!carriedOnly || (entity.kind === "item" && entity.location_id === genericRemixPlayer)));
  const matches = eligible.filter(entity => id !== undefined ? entity.id === id :
    query !== undefined && labelKey(entity.label) === labelKey(query)).sort(compareIds);
  if (matches.length === 1) return ok(matches[0]!);
  if (draft.fenced && matches.length === 0) {
    return unavailable("Only self-contained interactions with carried remix items are available here.");
  }
  const options = matches.length > 1 ? matches : eligible.sort(compareIds);
  const detail = options.length ? " Eligible options: " +
    options.slice(0, 4).map(entity => `${entity.label} (${entity.id})`).join(", ") + "." : "";
  return failure("NEEDS_CLARIFICATION", `Choose a ${role} for this interaction.${detail}`);
}

function record(draft: Draft, origin: Change["origin"], entityId: string, field: string,
  before: RecordValue | null, after: RecordValue | null): Result<Change> {
  const key = canonicalJson([entityId, field]);
  if (draft.writes.has(key)) return failure("POLICY_CONFLICT", "Multiple interaction effects write the same field.");
  const change: Change = {
    id: `${draft.eventId}:${draft.changes.length + 1}`, origin,
    field: { entity_id: entityId, field, change: "write" }, before, after,
  };
  draft.writes.add(key);
  draft.changes.push(change);
  return ok(change);
}

function itemHeldBy(draft: Draft, id: string, holder: string): Item | undefined {
  return read(draft, "entities").find((entity): entity is Item =>
    entity.kind === "item" && entity.id === id && entity.location_id === holder);
}

function transfer(draft: Draft, item: Item, holder: string): Result<Change> {
  const after = { ...item, location_id: holder };
  const changed = record(draft, { kind: "action" }, item.id, "inventory:holder", item, after);
  if (changed.ok) draft.state.entities = draft.state.entities.map(entity => entity.id === item.id ? after : entity);
  return changed;
}

function resolveOffer(draft: Draft, id: string, accept: boolean): Result<GenericOffer> {
  const offer = read(draft, "offers").find(offer => offer.id === id);
  if (!offer || offer.status !== "open" || offer.anchor_id !== draft.anchor ||
      offer.recipient_id !== genericRemixPlayer || offer.created_at_revision >= draft.revision || !actorPresent(draft, offer.giver_id)) {
    return unavailable("That offer is unavailable to the player in this scene.");
  }
  if (accept) {
    const offered = offer.item_id === undefined ? undefined : itemHeldBy(draft, offer.item_id, offer.giver_id);
    const requested = offer.requested_item_id === undefined ? undefined : itemHeldBy(draft, offer.requested_item_id, genericRemixPlayer);
    if (offer.item_id !== undefined && !offered || offer.requested_item_id !== undefined && !requested) {
      return invalid("This offer cannot be accepted because the item holders have changed.");
    }
    if (offered) {
      const moved = transfer(draft, offered, genericRemixPlayer);
      if (!moved.ok) return moved;
    }
    if (requested) {
      const moved = transfer(draft, requested, offer.giver_id);
      if (!moved.ok) return moved;
    }
  }
  const after: GenericOffer = { ...offer, status: accept ? "accepted" : "declined", resolved_at_revision: draft.revision };
  const changed = record(draft, { kind: "action" }, offer.recipient_id, offer.id, offer, after);
  if (!changed.ok) return changed;
  draft.state.offers = draft.state.offers?.map(entry => entry.id === offer.id ? after : entry);
  return ok(after);
}

function applyEffect(draft: Draft, trigger: Trigger, effect: GenericRuleEffect, origin: Change["origin"]): Result<Change | undefined> {
  switch (effect.kind) {
    case "fact.set":
    case "fact.remove": {
      const subject = read(draft, "entities").find(entity => entity.id === effect.subject_id);
      if (!subject || !isEligible(subject, draft)) return unavailable("The effect targets an unavailable remix entity.");
      const matches = read(draft, "facts").filter(fact => fact.subject_id === subject.id && fact.field === effect.field);
      if (matches.length > 1) return invalid("The effect must name a unique remix fact.");
      const prior = matches[0];
      if (origin.kind === "proposal" && (prior?.visibility === "owner" ||
          (effect.kind === "fact.set" && effect.visibility === "owner"))) {
        return unavailable("The proposed effect cannot change that fact.");
      }
      if (effect.kind === "fact.remove" && !prior) return invalid("There is no matching fact to remove.");
      const after: GenericRemixFact | null = effect.kind === "fact.remove" ? null : {
        id: prior?.id ?? `fact:${canonicalDigest([draft.eventId, subject.id, effect.field])}`,
        subject_id: subject.id, field: effect.field, value: effect.value,
        visibility: effect.visibility ?? prior?.visibility ?? "player",
      };
      if (prior && after && canonicalJson(prior) === canonicalJson(after)) return ok(undefined);
      const changed = record(draft, origin, subject.id, effect.field, prior ?? null, after);
      if (!changed.ok) return changed;
      draft.state.facts = after === null ? read(draft, "facts").filter(fact => fact !== prior) :
        prior ? draft.state.facts.map(fact => fact === prior ? after : fact) : [...draft.state.facts, after];
      return changed;
    }
    case "belief.record": {
      const speech = trigger.speech;
      if (!actorPresent(draft, effect.actor_id) || (speech &&
          (!speech.witness_ids.includes(effect.actor_id) ||
            (speech.topic !== effect.topic && (speech.topic !== undefined || origin.kind !== "rule"))))) {
        return unavailable("The belief lacks an eligible actor or a witnessed topic.");
      }
      const beliefs = read(draft, "beliefs");
      const sameTopic = (belief: GenericBelief) => belief.actor_id === effect.actor_id && belief.topic === effect.topic;
      const prior = beliefs.filter(sameTopic);
      const after: GenericBelief = {
        id: `belief:${canonicalDigest([draft.eventId, effect.actor_id, effect.topic])}`, actor_id: effect.actor_id,
        topic: effect.topic, summary: effect.summary, source_event_id: draft.eventId, from_revision: draft.revision,
        visibility: effect.actor_id === genericRemixPlayer ? "player" : "owner",
        ...(effect.confidence === undefined ? {} : { confidence: effect.confidence }),
      };
      const changed = record(draft, origin, effect.actor_id, `belief:${effect.topic}`,
        prior.length > 1 ? prior : prior[0] ?? null, after);
      if (changed.ok) draft.state.beliefs = [...beliefs.filter(belief => !sameTopic(belief)), after];
      return changed;
    }
    case "relationship.set": {
      if (!actorPresent(draft, effect.actor_id) || !actorPresent(draft, effect.target_id)) {
        return unavailable("Both actors must be present for a relationship change.");
      }
      const prior = read(draft, "relationships").find(entry => entry.actor_id === effect.actor_id && entry.target_id === effect.target_id);
      const after: GenericRelationship = {
        actor_id: effect.actor_id, target_id: effect.target_id, stance: effect.stance, updated_at_revision: draft.revision,
        ...(effect.note === undefined ? {} : { note: effect.note }),
      };
      const changed = record(draft, origin, effect.actor_id, `relationship:${effect.target_id}`, prior ?? null, after);
      if (changed.ok) draft.state.relationships = prior
        ? draft.state.relationships?.map(entry => entry === prior ? after : entry)
        : [...read(draft, "relationships"), after];
      return changed;
    }
    case "offer.create": {
      const { giver_id, recipient_id, item_id, requested_item_id, description } = effect;
      if (draft.fenced || recipient_id !== genericRemixPlayer || !actorPresent(draft, giver_id)) {
        return unavailable("A local offer must come from a present character and be addressed to the player.");
      }
      if (item_id !== undefined && !itemHeldBy(draft, item_id, giver_id) ||
          requested_item_id !== undefined && !itemHeldBy(draft, requested_item_id, recipient_id)) {
        return invalid("The offer items must be held by their current parties.");
      }
      const id = `offer:${canonicalDigest([draft.eventId, draft.changes.length])}`;
      const after: GenericOffer = {
        id, anchor_id: draft.anchor, giver_id, recipient_id, description, status: "open",
        created_at_revision: draft.revision,
        ...(item_id === undefined ? {} : { item_id }),
        ...(requested_item_id === undefined ? {} : { requested_item_id }),
      };
      const changed = record(draft, origin, giver_id, id, null, after);
      if (changed.ok) draft.state.offers = [...read(draft, "offers"), after];
      return changed;
    }
    case "item.reveal":
      return unavailable("Item reveal requires a supported hidden-item state.");
  }
}

function conditionMatches(draft: Draft, trigger: Trigger, condition: GenericRuleCondition): Result<boolean> {
  switch (condition.kind) {
    case "speech.contains":
      return ok(trigger.speech !== undefined && labelKey(trigger.speech.text).includes(labelKey(condition.text)));
    case "speech.topic": return ok(trigger.speech?.topic === condition.topic);
    case "belief.known":
    case "belief.unknown": {
      if (!actorPresent(draft, condition.actor_id)) return ok(false);
      const known = read(draft, "beliefs").some(belief => belief.actor_id === condition.actor_id && belief.topic === condition.topic);
      return ok(condition.kind === "belief.known" ? known : !known);
    }
    case "item.held": return ok(actorPresent(draft, condition.holder_id) && !!itemHeldBy(draft, condition.item_id, condition.holder_id));
    case "fact.equals": {
      const subjectId = condition.subject_id === "current_anchor" ? draft.anchor : condition.subject_id;
      if (condition.subject_id !== "current_anchor" &&
          !read(draft, "entities").some(entity => entity.id === subjectId && isEligible(entity, draft))) return ok(false);
      const facts = read(draft, "facts").filter(fact => fact.subject_id === subjectId && fact.field === condition.field);
      if (facts.length > 1) return invalid("An authored rule requires an unambiguous remix fact.");
      return ok(facts[0]?.value === condition.value);
    }
    case "relationship.is":
      return ok(actorPresent(draft, condition.actor_id) && actorPresent(draft, condition.target_id) &&
        read(draft, "relationships").some(rel => rel.actor_id === condition.actor_id &&
          rel.target_id === condition.target_id && rel.stance === condition.stance));
  }
}

function matchingRules(draft: Draft, trigger: Trigger): Result<GenericBehaviorRule[]> {
  // These schemas only produce triggers from the primary action. Derived effects cannot trigger a second round.
  if (draft.fenced) return ok([]);
  const active = [...read(draft, "rules")].sort(compareIds);
  const matching: GenericBehaviorRule[] = [];
  let evaluations = 0;
  let effects = 0;
  for (const rule of active) {
    const owner = read(draft, "entities").find(entity => entity.id === rule.owner_id);
    if (!owner || !isEligible(owner, draft)) continue;
    const when = rule.when;
    const event = trigger.event;
    const applies = when.kind === "speech" ? !!trigger.speech?.witness_ids.includes(owner.id) &&
      (when.topic === undefined || when.topic === trigger.speech.topic) :
      when.kind === "offer.accepted" ? event.verb === "offer.accept" &&
        (when.item_id === undefined || when.item_id === trigger.acceptedItem) :
        event.verb === when.verb && (when.target_id === undefined || when.target_id === event.target_id) &&
        (when.with_target_id === undefined || when.with_target_id === event.with_target_id);
    if (!applies) continue;
    evaluations += 1 + rule.conditions.length;
    if (evaluations > genericRemixLimits.ruleEvaluations) return exceeded();
    let appliesToDraft = true;
    for (const condition of rule.conditions) {
      const result = conditionMatches(draft, trigger, condition);
      if (!result.ok) return result;
      if (!result.value) {
        appliesToDraft = false;
        break;
      }
    }
    if (!appliesToDraft) continue;
    effects += rule.effects.length;
    if (effects > genericRemixLimits.maxDerivedEffects) return exceeded();
    matching.push(rule);
  }
  return ok(matching);
}

function authorRule(draft: Draft, scope: Context["anchor"]["location_scope"], action: RemixRuleAction): Result<GenericRemixEvent> {
  const rule = action.rule ?? read(draft, "rules").find(entry => entry.id === action.rule_id);
  if (!rule) return invalid("That rule is not active.");
  const owner = read(draft, "entities").find(entity => entity.id === rule.owner_id);
  if (!owner || draft.fenced || !isEligible(owner, draft)) return unavailable("The rule owner is unavailable in this scene.");
  const prior = read(draft, "rules").find(entry => entry.id === rule.id);
  if (action.op === "install" && (prior || read(draft, "suspended_checkpoints").some(group => group.rules?.some(entry => entry.id === rule.id)))) {
    return invalid("This rule ID already exists in the active or suspended remix state.");
  }
  if (action.op === "install" && rule.effects.some(effect => effect.kind === "item.reveal")) {
    return unavailable("Item reveal requires a supported hidden-item state.");
  }
  if (action.op === "install" && rule.effects.some(effect => effect.kind === "offer.create" && effect.recipient_id !== genericRemixPlayer)) {
    return unavailable("A local offer must come from a present character and be addressed to the player.");
  }
  const after = action.op === "install" ? rule : null;
  const changed = record(draft, { kind: "action" }, rule.owner_id, rule.id, prior ?? null, after);
  if (!changed.ok) return changed;
  draft.state.rules = after ? [...read(draft, "rules"), after] : draft.state.rules?.filter(entry => entry.id !== rule.id);
  return ok({ kind: "remix.rule", op: action.op, scope, anchor_id: draft.anchor, rule_id: rule.id, owner_id: rule.owner_id });
}

function navigateInventory(draft: Draft, action: InventoryAction): Result<GenericRemixEvent> {
  if (draft.fenced) return unavailable("The earlier checkpoint's entities are suspended and cannot be accessed from this scene.");
  const holder = action.transition === "take" ? draft.anchor : genericRemixPlayer;
  const item = action.target_id ? itemHeldBy(draft, action.target_id, holder) : undefined;
  if (!item) return invalid(action.transition === "take" ? "That item is not in the current scene." : "You are not carrying that item.");
  const result = transfer(draft, item, action.transition === "take" ? genericRemixPlayer : draft.anchor);
  return result.ok ? ok({ kind: "remix.navigate", transition: action.transition, anchor_id: draft.anchor, target_id: item.id }) : result;
}

function primaryInteraction(draft: Draft, action: RemixInteractAction): Result<{ trigger: Trigger; examination?: Examination }> {
  const event: InteractionEvent = { kind: "remix.interact", verb: action.verb, anchor_id: draft.anchor, applied_effects: 0 };
  if (draft.fenced && action.verb !== "examine" && action.verb !== "use") {
    return unavailable("Only self-contained interactions with carried remix items are available here.");
  }
  switch (action.verb) {
    case "examine": {
      const result = resolveTarget(draft, "target", action.target_id, action.target_query, ["item", "character", "location"]);
      if (!result.ok) return result;
      const { id, kind, label, description } = result.value;
      event.target_id = id;
      const facts = read(draft, "facts").filter((fact): fact is PlayerVisibleFact => fact.subject_id === id && fact.visibility === "player");
      return ok({ trigger: { event }, examination: { timing: "before_effects", target: { id, kind, label, description }, facts } });
    }
    case "use": {
      const item = resolveTarget(draft, "item", action.target_id, action.target_query, ["item"]);
      if (!item.ok) return item;
      event.target_id = item.value.id;
      if (action.with_target_id !== undefined || action.with_target_query !== undefined) {
        const target = resolveTarget(draft, "secondary target", action.with_target_id, action.with_target_query, ["item", "character", "location"]);
        if (!target.ok) return target;
        event.with_target_id = target.value.id;
      }
      break;
    }
    case "give": {
      const item = resolveTarget(draft, "carried item", action.item_id, action.item_query, ["item"], true);
      if (!item.ok) return item;
      const recipient = resolveTarget(draft, "recipient", action.recipient_id, action.recipient_query, ["character"]);
      if (!recipient.ok) return recipient;
      const moved = transfer(draft, item.value, recipient.value.id);
      if (!moved.ok) return moved;
      event.target_id = item.value.id;
      event.with_target_id = recipient.value.id;
      break;
    }
    case "talk": {
      const addressee = resolveTarget(draft, "addressee", action.target_id, action.target_query, ["character"]);
      if (!addressee.ok) return addressee;
      const witnessIds = witnesses(draft);
      if (witnessIds.length > 64) return exceeded();
      const speech: GenericSpeechRecord = {
        id: `speech:${canonicalDigest(draft.eventId)}`, revision: draft.revision, anchor_id: draft.anchor,
        speaker_id: genericRemixPlayer, addressee_id: addressee.value.id, text: action.text, witness_ids: witnessIds,
        ...(action.topic === undefined ? {} : { topic: action.topic }),
      };
      const added = record(draft, { kind: "action" }, genericRemixPlayer, speech.id, null, speech);
      if (!added.ok) return added;
      draft.state.speech_log = [...read(draft, "speech_log"), speech];
      return ok({ trigger: { event: { ...event, target_id: addressee.value.id, speech_id: speech.id, witness_ids: witnessIds }, speech } });
    }
    case "offer.accept":
    case "offer.decline": {
      const result = resolveOffer(draft, action.offer_id, action.verb === "offer.accept");
      if (!result.ok) return result;
      const acceptedItem = action.verb === "offer.accept" ? result.value.item_id : undefined;
      return ok({ trigger: {
        event: { ...event, offer_id: result.value.id, target_id: result.value.giver_id },
        ...(acceptedItem === undefined ? {} : { acceptedItem }),
      } });
    }
    case "feature": {
      const location = draft.state.active_overlay_room?.room_id;
      if (!location) return unavailable("Features require the current remix location.");
      if (action.target_id !== undefined || action.target_query !== undefined) {
        const target = resolveTarget(draft, "location", action.target_id, action.target_query, ["location"]);
        if (!target.ok) return target;
        if (target.value.id !== location) return unavailable("That feature is outside the current remix location.");
      }
      // A visible, namespaced fact on the current location declares the feature.
      const field = `feature:${action.feature}`;
      if (!read(draft, "facts").some(fact => fact.subject_id === location && fact.field === field && fact.visibility === "player")) {
        return unavailable("No accessible feature is declared with that name here.");
      }
      event.target_id = location;
      break;
    }
  }
  return ok({ trigger: { event } });
}

export function planGenericRemixInteraction(before: TurnImage, input: Action, context: Context): Result<GenericInteractionCandidate> {
  if (!isGenericNative(before.checkpoint) || !genericRemixImageValid(before) || before.checkpoint.native_state.pending_input.kind === "halted") {
    return unavailable("The checkpoint cannot host a generic remix interaction.");
  }
  const trustedContext = input.kind === "remix.interact" && isSpoolThreadAction(input)
    ? { ...context, anchor: { location_scope: context.anchor.location_scope, anchor_id: context.anchor.anchor_id,
      ...(canPinSpoolThread(before) ? { spool_thread_ready: true as const } : {}) } }
    : context;
  const candidate = deriveGenericRemixInteraction(before.snapshot.head, before.checkpoint.story_sha256, before.generic_remix, input, trustedContext);
  if (candidate.ok && !genericRemixImageValid({ ...before, generic_remix: candidate.value.nextState })) {
    return invalid("The candidate has invalid remix references.");
  }
  return candidate;
}

/** Derive the same candidate from the service's trusted resolver projection. */
export function deriveGenericRemixInteraction(head: TurnImage["snapshot"]["head"], story: string,
  state: GenericRemixState | undefined, input: Action, context: Context): Result<GenericInteractionCandidate> {
  const parsed = input.kind === "remix.rule" ? RemixRuleAction.safeParse(input) :
    input.kind === "remix.navigate" ? RemixNavigateAction.safeParse(input) : RemixInteractAction.safeParse(input);
  if (!parsed.success || !isInteractiveRemix(parsed.data)) return invalid("Invalid remix interaction arguments.");
  const action = parsed.data;
  const semantics = context.semantics ?? "interactive-v2";
  if ((action.kind === "remix.rule") !== (context.mode === "EDITOR")) {
    return failure("NEEDS_APPROVAL", "This action is unavailable in the current input mode.");
  }
  const { anchor_id: anchor, location_scope: scope } = context.anchor;
  const base = state ?? emptyGenericRemixState();
  const overlay = base.active_overlay_room?.room_id;
  if (overlay !== undefined ? scope !== "overlay_room" || anchor !== overlay :
    scope === "checkpoint" ? anchor !== "checkpoint" :
      scope !== "native_room" || !NativeRoomId.safeParse(anchor).success || !anchor.startsWith(`native:${story}:room:`)) {
    return unavailable("The interaction anchor does not match the current checkpoint.");
  }
  const draft: Draft = {
    state: structuredClone(base), anchor, fenced: scope === "checkpoint" && base.checkpoint_suspended === true,
    revision: head.expected_revision + 1,
    eventId: `event:${canonicalDigest([head, context.requestId, { location_scope: scope, anchor_id: anchor }, action])}`,
    changes: [], reads: new Map([["scene", {
      field: { entity_id: "remix:interaction-state", field: "scene:anchor", change: "read" },
      digest: canonicalDigest([scope, anchor, overlay ?? null, base.checkpoint_suspended ?? false]),
    }]]), basis: base, writes: new Set(),
  };
  let event: GenericRemixEvent;
  let examination: Examination | undefined;
  let outcome: GenericInteractionCandidate["outcome"] = "success";
  if (action.kind === "remix.rule") {
    const result = authorRule(draft, scope, action);
    if (!result.ok) return result;
    event = result.value;
  } else if (action.kind === "remix.navigate") {
    const result = navigateInventory(draft, action);
    if (!result.ok) return result;
    event = result.value;
  } else if (isSpoolThreadAction(action)) {
    if (action.target_id || action.target_query || action.text || action.proposed_effects?.length) {
      return invalid("The approved thread-pinning feature accepts no additional effects or targets.");
    }
    read(draft, "facts");
    const prior = spoolThreadFact(draft.state);
    if (!context.anchor.spool_thread_ready || scope !== "native_room" || anchor !== spoolThread.anchor ||
        (prior?.value !== spoolThread.ready && prior?.value !== spoolThread.pinned)) {
      return unavailable("Thread pinning requires the exact owner-approved action and both objects on the gallery floor.");
    }
    if (prior.value === spoolThread.ready) {
      const after = { ...prior, value: spoolThread.pinned };
      const result = record(draft, { kind: "action" }, "remix:spool-thread", prior.field, prior, after);
      if (!result.ok) return result;
      draft.state.facts = draft.state.facts.map(fact => fact.id === prior.id ? after : fact);
    }
    event = { kind: "remix.interact", verb: "feature", feature: spoolThread.id, anchor_id: anchor, applied_effects: draft.changes.length };
  } else {
    const primary = primaryInteraction(draft, action);
    if (!primary.ok) return primary;
    const { trigger } = primary.value;
    // Give already resolved a carried item and present recipient. Keep only
    // that item eligible while conditions see the new holder in draft.state.
    if (semantics === "interactive-v2" && trigger.event.verb === "give" && trigger.event.target_id) {
      draft.givenItemId = trigger.event.target_id;
    }
    examination = primary.value.examination;
    const rules = matchingRules(draft, trigger);
    if (!rules.ok) return rules;
    for (const rule of rules.value) {
      for (const effect of rule.effects) {
        const applied = applyEffect(draft, trigger, effect, { kind: "rule", ruleId: rule.id });
        if (!applied.ok) return applied;
      }
    }
    for (const effect of ("proposed_effects" in action ? action.proposed_effects ?? [] : [])) {
      if (draft.fenced && ((effect.kind !== "fact.set" && effect.kind !== "fact.remove") ||
          effect.subject_id !== trigger.event.target_id)) {
        return unavailable("Carried-item use at a suspended checkpoint must be self-contained.");
      }
      const applied = applyEffect(draft, trigger, effect, { kind: "proposal" });
      if (!applied.ok) return applied;
    }
    event = { ...trigger.event, applied_effects: draft.changes.length };
    if ((action.verb === "use" || action.verb === "feature") && draft.changes.length === 0) outcome = "unresolved";
  }

  const result = {
    semantics,
    eventId: draft.eventId, event, changes: draft.changes, effects: draft.changes.map(change => change.field),
    reads: [...draft.reads.values()], outcome, ...(examination ? { examination } : {}),
  };
  if (draft.changes.length === 0) return ok({ nextState: state ? draft.state : undefined, ...result });
  const parsedState = GenericRemixState.safeParse(draft.state);
  if (!parsedState.success) return exceeded();
  return ok({ nextState: compactGenericRemixState(parsedState.data), ...result });
}

export function interactionInventoryDependencies(change: Change): Effect[] {
  const { before, after } = change;
  if (!before || !after || !("location_id" in before) || !("location_id" in after)) return [];
  return [...new Set([before.location_id, after.location_id])].filter((holder) => holder.startsWith("remix:"))
    .map((entity_id) => ({ entity_id, field: "inventory:contents", change: "write" }));
}

export function interactionPermissionDependencies(candidate: GenericInteractionCandidate, change: Change): Effect[] {
  if (candidate.event.kind !== "remix.interact") return [];
  const { event } = candidate;
  const { after, field } = change;
  const subjects = new Set<string | undefined>(
    change.origin.kind === "proposal" ? [event.target_id, event.with_target_id] : []);
  if (candidate.semantics === "interactive-v2" && change.origin.kind === "action" && after && "witness_ids" in after) {
    subjects.add(after.speaker_id);
    subjects.add(after.addressee_id);
    for (const witness of after.witness_ids) subjects.add(witness);
  }
  if (after && "stance" in after) subjects.add(after.target_id);
  if (after && "giver_id" in after) {
    subjects.add(after.recipient_id);
    subjects.add(after.item_id);
    subjects.add(after.requested_item_id);
  }
  return [...subjects].flatMap((entity_id) => entity_id && entity_id !== field.entity_id ?
    [{ entity_id, field: "interaction:participant", change: "read" }] : []);
}

export function interactionEffects(candidate: GenericInteractionCandidate): Effect[] {
  const effects = [...candidate.reads.map(({ field }) => field), ...candidate.effects,
    ...candidate.changes.flatMap((change) => [
      ...interactionInventoryDependencies(change), ...interactionPermissionDependencies(candidate, change),
    ])];
  return [...new Map(effects.map((effect) =>
    [canonicalJson([effect.entity_id, effect.field, effect.change]), effect])).values()];
}

export function interactionEventBody(candidate: GenericInteractionCandidate) {
  return { kind: "remix.interaction-commit", event: candidate.event, reads: candidate.reads, changes: candidate.changes,
    ...(candidate.examination ? { examination: candidate.examination } : {}) };
}

/** These notes use the player-visible before-image or the safe, committed primary event. */
export function interactionFacts({ event, examination, outcome, changes }: GenericInteractionCandidate): string[] {
  if (event.kind === "remix.navigate") {
    const item = changes[0]?.after;
    return item && "location_id" in item ? [(event.transition === "take" ? "Took " : "Dropped ") + item.label + "."] : [];
  }
  if (event.kind !== "remix.interact") return [];
  if (event.feature === spoolThread.id) {
    return [spoolThread.pinned];
  }
  if (examination) {
    const { target, facts } = examination;
    return [target.label, ...(target.description ? [target.description] : []),
      ...facts.slice(0, 16).map(({ field, value }) => field + ": " + value)];
  }
  if (outcome === "unresolved") return ["The interaction produced no confirmed change."];
  switch (event.verb) {
    case "talk": return ["The player's speech was recorded in this scene."];
    case "give": return ["The remix item changed hands."];
    case "offer.accept": return ["The offer was accepted."];
    case "offer.decline": return ["The offer was declined."];
    default: return ["The remix interaction changed the scene state."];
  }
}

export function interactionTime(candidate: GenericInteractionCandidate): "none" | "overlay" {
  return candidate.event.kind === "remix.interact" && candidate.changes.length > 0 ? "overlay" : "none";
}
