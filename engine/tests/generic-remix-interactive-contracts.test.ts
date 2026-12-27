import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { HeadExpectation, RequestIdentity, canonicalDigest } from "../src/contracts.ts";
import { fixtureImage } from "../src/fixture/synthetic-world.ts";
import { decodePortable, encodePortable } from "../src/fixture/portable-session.ts";
import { genericFormat } from "../src/native/generic.ts";
import { DurableReceipt, TurnImage } from "../src/turn/contracts.ts";
import {
  GenericBehaviorRule,
  GenericBelief,
  GenericOffer,
  GenericPlayRemixContext,
  GenericRelationship,
  GenericRemixState,
  GenericSpeechRecord,
  RemixInteractAction,
  RemixRuleAction,
  genericRemixWorldCapability,
  genericSceneCapability,
} from "../src/turn/generic-remix-contracts.ts";
import {
  advanceGenericRemixOnNativePlay,
  applyGenericRemixTransition,
  genericRemixImageValid,
  genericRemixNativeAdvanceConsistent,
  historicalGenericRemixNativeAdvanceConsistent,
  legacyGenericRemixNativeAdvanceConsistent,
  projectGenericRemixContext,
  resolveGenericRemixReplayMode,
} from "../src/turn/generic-remix.ts";
import { resolvePolicy } from "../src/policy/policy-resolver.ts";
import { interactionAnchorDigest, interactionEffects, interactionEventBody, interactionFacts, planGenericRemixInteraction } from "../src/turn/generic-remix-interactions.ts";
import { persistedTransitionValid } from "../src/world/history.ts";
import { remixStateRef } from "../src/world/model.ts";

const storySha = "a".repeat(64);
const payloadSha = "b".repeat(64);
const room1 = `native:${storySha}:room:1` as const;
const room2 = `native:${storySha}:room:2` as const;

const baseCheckpoint = {
  story_sha256: storySha,
  revision: 2,
  checkpoint_format: genericFormat,
  native_state: { pending_input: { kind: "line" as const }, payload_sha256: payloadSha },
  clocks: { policy: "native_running" as const },
};

const templateImage = fixtureImage(HeadExpectation.shape.owner_id.parse("owner:local"));

const makeTurnImage = (
  generic_remix: GenericRemixState | undefined,
  overrides: { revision?: number; overlayClock?: number; openingActive?: boolean; policyClock?: "native_running" | "native_paused" } = {},
): TurnImage => {
  const opening_presentation = overrides.openingActive === undefined
    ? undefined
    : { version: "1.0.0" as const, active: overrides.openingActive, name: "Custom Opening" };
  const revision = overrides.revision ?? 2;
  return TurnImage.parse({
    ...templateImage,
    checkpoint: {
      ...templateImage.checkpoint,
      checkpoint_id: `checkpoint:${"c".repeat(64)}`,
      revision,
      policy_revision: 0,
      story_sha256: storySha,
      checkpoint_format: genericFormat,
      bridge: undefined,
      native_state: {
        pending_input: { kind: "line" },
        payload_sha256: payloadSha,
        payload_ref: `blob:${payloadSha}`,
      },
      remix_state_ref: remixStateRef([], undefined, opening_presentation, generic_remix),
      clocks: {
        native: 0,
        overlay: overrides.overlayClock ?? 0,
        policy: overrides.policyClock ?? "native_running",
      },
    },
    snapshot: {
      ...templateImage.snapshot,
      story_sha256: storySha,
      head: { ...templateImage.snapshot.head, expected_revision: revision, expected_policy_revision: 0 },
      entities: [],
      world: undefined,
    },
    amendment: null,
    ...(opening_presentation ? { opening_presentation } : {}),
    ...(generic_remix ? { generic_remix } : {}),
  });
};

const makeSpeech = (overrides: Partial<GenericSpeechRecord> = {}): GenericSpeechRecord => GenericSpeechRecord.parse({
  id: "speech:1",
  revision: 2,
  anchor_id: room1,
  speaker_id: "remix:player",
  addressee_id: "remix:barnaby",
  text: "Have you seen the silver key?",
  witness_ids: ["remix:player", "remix:barnaby"],
  topic: "topic:key",
  ...overrides,
});

const makeBelief = (overrides: Partial<GenericBelief> = {}): GenericBelief => GenericBelief.parse({
  id: "belief:1",
  actor_id: "remix:barnaby",
  topic: "topic:key",
  summary: "The player is searching for the silver key.",
  source_event_id: "event:speech-1",
  from_revision: 2,
  visibility: "player",
  confidence: "certain",
  ...overrides,
});

const makeRel = (overrides: Partial<GenericRelationship> = {}): GenericRelationship => GenericRelationship.parse({
  actor_id: "remix:barnaby",
  target_id: "remix:player",
  stance: "friendly",
  updated_at_revision: 2,
  ...overrides,
});

const makeOffer = (overrides: Partial<GenericOffer> = {}): GenericOffer => GenericOffer.parse({
  id: "offer:1",
  anchor_id: room1,
  giver_id: "remix:barnaby",
  recipient_id: "remix:player",
  item_id: "remix:lantern",
  requested_item_id: "remix:coin",
  description: "Trade brass lantern for silver coin.",
  status: "open",
  created_at_revision: 2,
  ...overrides,
});

const makeRule = (overrides: Partial<GenericBehaviorRule> = {}): GenericBehaviorRule => GenericBehaviorRule.parse({
  version: "1.0.0",
  id: "behavior:barnaby-key",
  owner_id: "remix:barnaby",
  when: { kind: "speech", topic: "topic:key" },
  conditions: [{ kind: "belief.unknown", actor_id: "remix:barnaby", topic: "topic:key" }],
  effects: [{ kind: "belief.record", actor_id: "remix:barnaby", topic: "topic:key", summary: "Heard about key." }],
  ...overrides,
});

void test("Finding 1: native-turn validation preserves interactive collections and rejects unexplained mutations", () => {
  const base: GenericRemixState = GenericRemixState.parse({
    version: "1.0.0",
    rooms: { [room1]: { name: "Hall", updated_at_revision: 1 } },
    dynamic_rooms: [],
    entities: [
      { id: "remix:barnaby", kind: "character", label: "Barnaby", location_id: room1 },
      { id: "remix:lantern", kind: "item", label: "Lantern", location_id: room1 },
      { id: "remix:coin", kind: "item", label: "Coin", location_id: "remix:player" },
    ],
    facts: [],
    speech_log: [makeSpeech()],
    beliefs: [makeBelief()],
    relationships: [makeRel()],
    offers: [makeOffer()],
    rules: [makeRule()],
  });

  // Unchanged interactive collections pass native advance consistency.
  assert.equal(genericRemixNativeAdvanceConsistent(base, { ...base, last_verified_room: room2 }), true);
  assert.equal(historicalGenericRemixNativeAdvanceConsistent(base, { ...base, last_verified_room: room2 }, "preserve-v2"), true);

  // Unexplained introduction from undefined before is rejected.
  for (const field of [
    { speech_log: [makeSpeech()] },
    { beliefs: [makeBelief()] },
    { relationships: [makeRel()] },
    { offers: [makeOffer()] },
    { rules: [makeRule()] },
  ]) {
    const introduced = GenericRemixState.parse({ version: "1.0.0", rooms: {}, dynamic_rooms: [], entities: [], facts: [], ...field });
    assert.equal(genericRemixNativeAdvanceConsistent(undefined, introduced), false);
    assert.equal(legacyGenericRemixNativeAdvanceConsistent(undefined, introduced), false);
  }

  // Unexplained modification or removal of each interactive collection is rejected.
  assert.equal(genericRemixNativeAdvanceConsistent(base, { ...base, speech_log: undefined }), false);
  assert.equal(genericRemixNativeAdvanceConsistent(base, { ...base, speech_log: [makeSpeech({ text: "Altered." })] }), false);
  assert.equal(genericRemixNativeAdvanceConsistent(base, { ...base, beliefs: undefined }), false);
  assert.equal(genericRemixNativeAdvanceConsistent(base, { ...base, beliefs: [makeBelief({ summary: "Altered." })] }), false);
  assert.equal(genericRemixNativeAdvanceConsistent(base, { ...base, relationships: undefined }), false);
  assert.equal(genericRemixNativeAdvanceConsistent(base, { ...base, relationships: [makeRel({ stance: "hostile" })] }), false);
  assert.equal(genericRemixNativeAdvanceConsistent(base, { ...base, offers: undefined }), false);
  assert.equal(genericRemixNativeAdvanceConsistent(base, { ...base, offers: [makeOffer({ status: "declined", resolved_at_revision: 3 })] }), false);
  assert.equal(genericRemixNativeAdvanceConsistent(base, { ...base, rules: undefined }), false);
  assert.equal(genericRemixNativeAdvanceConsistent(base, { ...base, rules: [makeRule({ id: "behavior:other" })] }), false);

  // Legacy fallback rejects any interactive collections while preserving non-interactive legacy digests.
  assert.equal(legacyGenericRemixNativeAdvanceConsistent(base, base), false);
  const legacyOnly = GenericRemixState.parse({ version: "1.0.0", rooms: { [room1]: { name: "Hall", updated_at_revision: 1 } }, dynamic_rooms: [], entities: [], facts: [] });
  assert.equal(legacyGenericRemixNativeAdvanceConsistent(legacyOnly, legacyOnly), true);
  assert.equal(canonicalDigest(legacyOnly), canonicalDigest({ ...legacyOnly, speech_log: undefined, beliefs: undefined, relationships: undefined, offers: undefined, rules: undefined }));
});

void test("Finding 2: suspended checkpoint archival moves interactive artifacts with dependency fencing and exceptions", () => {
  const checkpointPlanning = { location_scope: "checkpoint" as const, anchor_id: "checkpoint" as const, persists_on_revisit: false };

  // 2a. Checkpoint-scoped speech alone produces a valid non-empty archive (not an empty archive failure).
  const speechOnlySuspended = GenericRemixState.parse({
    version: "1.0.0", rooms: {}, dynamic_rooms: [], entities: [], facts: [],
    checkpoint_suspended: true,
    speech_log: [makeSpeech({ id: "speech:cp-only", anchor_id: "checkpoint", addressee_id: undefined, witness_ids: ["remix:player"] })],
  });
  const afterSpeechArchive = applyGenericRemixTransition(
    { checkpoint: baseCheckpoint, generic_remix: speechOnlySuspended },
    { kind: "presentation.scene", name: "Fresh Checkpoint" },
    checkpointPlanning, "1".repeat(64),
  );
  assert.equal(afterSpeechArchive.ok, true);
  if (afterSpeechArchive.ok) {
    assert.equal(afterSpeechArchive.value.nextState?.speech_log, undefined);
    assert.equal(afterSpeechArchive.value.nextState?.suspended_checkpoints?.length, 1);
    assert.equal(afterSpeechArchive.value.nextState?.suspended_checkpoints?.[0]?.speech_log?.[0]?.id, "speech:cp-only");
    assert.equal(genericRemixImageValid(makeTurnImage(afterSpeechArchive.value.nextState)), true);
  }

  // 2b. Checkpoint-scoped offer alone also archives cleanly.
  const offerOnlySuspended = GenericRemixState.parse({
    version: "1.0.0", rooms: {}, dynamic_rooms: [],
    entities: [{ id: "remix:native-npc", kind: "character", label: "Guide", location_id: room1 }],
    facts: [],
    checkpoint_suspended: true,
    offers: [makeOffer({ id: "offer:cp-only", anchor_id: "checkpoint", giver_id: "remix:native-npc", item_id: undefined, requested_item_id: undefined })],
  });
  const afterOfferArchive = applyGenericRemixTransition(
    { checkpoint: baseCheckpoint, generic_remix: offerOnlySuspended },
    { kind: "presentation.scene", name: "Fresh Checkpoint 2" },
    checkpointPlanning, "2".repeat(64),
  );
  assert.equal(afterOfferArchive.ok, true);
  if (afterOfferArchive.ok) {
    assert.equal(afterOfferArchive.value.nextState?.offers, undefined);
    assert.equal(afterOfferArchive.value.nextState?.suspended_checkpoints?.[0]?.offers?.[0]?.id, "offer:cp-only");
    assert.equal(genericRemixImageValid(makeTurnImage(afterOfferArchive.value.nextState)), true);
  }

  // 2c. Full dependency-aware archival: nested room + NPC + interactive records archive together,
  // while carried items (and their facts) and player beliefs stay active!
  const richSuspended = GenericRemixState.parse({
    version: "1.0.0", rooms: {}, dynamic_rooms: [],
    checkpoint_suspended: true,
    entities: [
      { id: "remix:cp-annex", kind: "location", label: "Annex", description: "A dusty annex.", anchor_id: "checkpoint", exit_label: "annex" },
      { id: "remix:cp-npc", kind: "character", label: "Keeper", location_id: "remix:cp-annex" },
      { id: "remix:cp-box", kind: "item", label: "Box", location_id: "remix:cp-annex" },
      { id: "remix:carried-coin", kind: "item", label: "Coin", location_id: "remix:player" },
    ],
    facts: [
      { id: "fact:cp-npc", subject_id: "remix:cp-npc", field: "mood:tone", value: "quiet", visibility: "player" },
      { id: "fact:carried-coin", subject_id: "remix:carried-coin", field: "clue:mint", value: "ancient", visibility: "player" },
    ],
    speech_log: [makeSpeech({ id: "speech:nested", anchor_id: "remix:cp-annex", addressee_id: "remix:cp-npc", witness_ids: ["remix:player", "remix:cp-npc"] })],
    beliefs: [
      makeBelief({ id: "belief:npc", actor_id: "remix:cp-npc" }),
      makeBelief({ id: "belief:player-kept", actor_id: "remix:player", source_event_id: "event:speech-nested" }),
    ],
    relationships: [makeRel({ actor_id: "remix:cp-npc", target_id: "remix:player" })],
    offers: [makeOffer({ id: "offer:nested", anchor_id: "remix:cp-annex", giver_id: "remix:cp-npc", item_id: "remix:cp-box", requested_item_id: "remix:carried-coin" })],
    rules: [makeRule({ id: "behavior:nested", owner_id: "remix:cp-npc", conditions: [{ kind: "item.held", holder_id: "remix:player", item_id: "remix:carried-coin" }], effects: [{ kind: "belief.record", actor_id: "remix:cp-npc", topic: "topic:key", summary: "Noted." }] })],
  });
  const archived = applyGenericRemixTransition(
    { checkpoint: baseCheckpoint, generic_remix: richSuspended },
    { kind: "presentation.scene", name: "New Scene" },
    checkpointPlanning, "3".repeat(64),
  );
  assert.equal(archived.ok, true);
  if (archived.ok) {
    const next = archived.value.nextState!;
    // Carried item, its fact, and player's belief remain active.
    assert.deepEqual(next.entities.map((e) => e.id), ["remix:carried-coin"]);
    assert.deepEqual(next.facts.map((f) => f.id), ["fact:carried-coin"]);
    assert.deepEqual(next.beliefs?.map((b) => b.id), ["belief:player-kept"]);
    assert.equal(next.speech_log, undefined);
    assert.equal(next.relationships, undefined);
    assert.equal(next.offers, undefined);
    assert.equal(next.rules, undefined);
    // Archived group holds nested entities + all dependent interactive records.
    const group = next.suspended_checkpoints?.[0];
    assert.ok(group);
    assert.deepEqual(group.entities.map((e) => e.id).sort(), ["remix:cp-annex", "remix:cp-box", "remix:cp-npc"]);
    assert.deepEqual(group.speech_log?.map((s) => s.id), ["speech:nested"]);
    assert.deepEqual(group.beliefs?.map((b) => b.id), ["belief:npc"]);
    assert.deepEqual(group.relationships?.length, 1);
    assert.deepEqual(group.offers?.map((o) => o.id), ["offer:nested"]);
    assert.deepEqual(group.rules?.map((r) => r.id), ["behavior:nested"]);
    assert.equal(genericRemixImageValid(makeTurnImage(next)), true);
  }

  // 2d. Native Play room mismatch sets checkpoint_suspended when only checkpoint speech exists.
  const verified1 = { compiler: "inform6" as const, object_count: 10, vocabulary_count: 20, room: { status: "verified" as const, id: room1, object_number: 1, short_name: "Hall", player_object: 3 }, visible_objects: [], inventory: [] };
  const verified2 = { compiler: "inform6" as const, object_count: 10, vocabulary_count: 20, room: { status: "verified" as const, id: room2, object_number: 2, short_name: "Yard", player_object: 3 }, visible_objects: [], inventory: [] };
  const cpSpeechOnly = GenericRemixState.parse({
    version: "1.0.0", rooms: {}, dynamic_rooms: [], entities: [], facts: [],
    speech_log: [makeSpeech({ id: "speech:cp-live", anchor_id: "checkpoint", addressee_id: undefined, witness_ids: ["remix:player"] })],
  });
  const suspendedAfterMove = advanceGenericRemixOnNativePlay(cpSpeechOnly, verified1, verified2);
  assert.equal(suspendedAfterMove?.checkpoint_suspended, true);
  assert.equal(genericRemixNativeAdvanceConsistent(cpSpeechOnly, suspendedAfterMove), true);
});

void test("speech linked only by a witness is archived and replayed with the suspended scene", () => {
  const witnessOnly = makeSpeech({ addressee_id: undefined, witness_ids: ["remix:player", "remix:keeper"] });
  const original = GenericRemixState.parse({
    version: "1.0.0", rooms: {}, dynamic_rooms: [], checkpoint_suspended: true,
    entities: [{ id: "remix:keeper", kind: "character", label: "Keeper", location_id: "checkpoint" }],
    facts: [], speech_log: [witnessOnly],
  });
  const previous = makeTurnImage(original);
  const action = { kind: "presentation.scene", name: "New Scene" } as const;
  const anchor = { location_scope: "checkpoint", anchor_id: "checkpoint", persists_on_revisit: false } as const;
  const proposal = {
    version: "1.0.0", ...previous.snapshot.head, request_id: "request:witness-archive",
    mode: "EDITOR", operations: [action],
    declared_effects: [{ entity_id: "remix:checkpoint", field: "presentation:scene", change: "write" }], amendment: null,
  };
  const archived = applyGenericRemixTransition(previous, action, anchor, canonicalDigest(proposal));
  assert.ok(archived.ok);
  const state = archived.value.nextState;
  assert.ok(state?.suspended_checkpoints?.[0]);
  assert.equal(state.speech_log, undefined);
  assert.deepEqual(state.suspended_checkpoints[0].speech_log, [witnessOnly]);
  const next = makeTurnImage(state, { revision: 3 });
  assert.equal(genericRemixImageValid(next), true);
  const [group] = state.suspended_checkpoints;
  const misplaced = makeTurnImage({
    ...state, speech_log: [witnessOnly], suspended_checkpoints: [{ ...group, speech_log: undefined }],
  }, { revision: 3 });
  assert.equal(genericRemixImageValid(misplaced), false);

  const receipt = DurableReceipt.parse({
    version: "1.0.0",
    receipt: {
      version: "1.0.0", owner_id: previous.checkpoint.owner_id, session_id: previous.checkpoint.session_id,
      branch_id: previous.checkpoint.branch_id, generation_id: previous.checkpoint.generation_id,
      request_id: proposal.request_id, status: "COMMITTED", revision: 3, policy_revision: 0, visibility: "owner",
      pre_checkpoint: previous.checkpoint.checkpoint_id, post_checkpoint: next.checkpoint.checkpoint_id,
      native_output: [], event_ids: ["event:1"], narration_facts: [], time_cost: 0, in_fiction_result: "success", warnings: [],
    },
    rule_ids: [], capability_ids: [genericSceneCapability],
    generic_remix: { proposal, anchor, semantics: "archive-v2" },
    recovery: { retry: "same_request", checkpoint: next.checkpoint.checkpoint_id },
  });
  const event = { kind: "presentation.scene", scope: "checkpoint", anchor_id: "checkpoint", name: "New Scene" };
  assert.deepEqual(archived.value.event, event);
  assert.equal(persistedTransitionValid(previous, next, [event], receipt), true);
  assert.equal(persistedTransitionValid(previous, misplaced, [event], receipt), false);
});

void test("Phase 1 remix actions fail closed even when the checkpoint archive is full", () => {
  const state = GenericRemixState.parse({
    version: "1.0.0", rooms: {}, dynamic_rooms: [], entities: [], facts: [],
    checkpoint_suspended: true, checkpoint_presentation: { name: "Current", updated_at_revision: 1 },
    suspended_checkpoints: Array.from({ length: 128 }, () => ({
      presentation: { name: "Earlier", updated_at_revision: 1 }, entities: [], facts: [],
    })),
  });
  const anchor = { location_scope: "checkpoint", anchor_id: "checkpoint", persists_on_revisit: false } as const;
  for (const action of [
    { kind: "remix.rule", op: "remove", rule_id: "behavior:test" },
    { kind: "remix.interact", verb: "examine", target_query: "a shelf" },
  ] as const) {
    const result = applyGenericRemixTransition({ checkpoint: baseCheckpoint, generic_remix: state }, action, anchor, "0".repeat(64));
    assert.ok(!result.ok);
    assert.equal(result.error.status, "CAPABILITY_MISSING");
  }
});

void test("Finding 3: interactive-v1 replay semantics explicitly inherit archive-v2 opening lifetime without regressing #117", () => {
  assert.deepEqual(resolveGenericRemixReplayMode(undefined), { transitionSemantics: "legacy", preservesOpeningOnOverlay: false });
  assert.deepEqual(resolveGenericRemixReplayMode("archive-v1"), { transitionSemantics: "archive-v1", preservesOpeningOnOverlay: false });
  assert.deepEqual(resolveGenericRemixReplayMode("archive-v2"), { transitionSemantics: "archive-v1", preservesOpeningOnOverlay: true });
  assert.deepEqual(resolveGenericRemixReplayMode("interactive-v1"), { transitionSemantics: "archive-v1", preservesOpeningOnOverlay: true });

  // End-to-end persistedTransitionValid check: overlay-time interact turn preserves opening_presentation.active
  // under both archive-v2 and interactive-v1, while archive-v1 deactivates it.
  const priorState = GenericRemixState.parse({
    version: "1.0.0", rooms: {}, dynamic_rooms: [],
    entities: [{ id: "remix:coin", kind: "item", label: "Coin", location_id: "remix:player" }],
    facts: [],
  });
  const previous = makeTurnImage(priorState, { revision: 2, overlayClock: 0, openingActive: true });
  const proposal = {
    version: "1.0.0" as const,
    owner_id: previous.checkpoint.owner_id,
    session_id: previous.checkpoint.session_id,
    branch_id: previous.checkpoint.branch_id,
    generation_id: previous.checkpoint.generation_id,
    expected_revision: 2,
    expected_policy_revision: 0,
    request_id: "request:interact-marker",
    mode: "PLAY" as const,
    operations: [{ kind: "remix.navigate" as const, transition: "interact" as const, target_id: "remix:coin", text: "Flip coin." }],
    declared_effects: [{ entity_id: "remix:coin", field: "remix:interact", change: "write" as const }],
    amendment: null,
  };
  const event = { kind: "remix.navigate", transition: "interact", anchor_id: room1, target_id: "remix:coin" };
  const makeRecord = (semantics: "archive-v1" | "archive-v2" | "interactive-v1"): DurableReceipt => DurableReceipt.parse({
    version: "1.0.0",
    receipt: {
      version: "1.0.0", owner_id: previous.checkpoint.owner_id, session_id: previous.checkpoint.session_id,
      branch_id: previous.checkpoint.branch_id, generation_id: previous.checkpoint.generation_id,
      request_id: proposal.request_id, status: "COMMITTED",
      revision: 3, policy_revision: 0, visibility: "player",
      pre_checkpoint: previous.checkpoint.checkpoint_id, post_checkpoint: previous.checkpoint.checkpoint_id,
      native_output: [], event_ids: ["event:1"], narration_facts: ["Attempted interaction with Coin."],
      time_cost: 1, in_fiction_result: "unresolved", warnings: [],
    },
    rule_ids: [],
    capability_ids: [genericRemixWorldCapability],
    generic_remix: {
      proposal,
      semantics,
      anchor: { location_scope: "native_room", anchor_id: room1, persists_on_revisit: true },
    },
    recovery: { retry: "same_request", checkpoint: previous.checkpoint.checkpoint_id },
  });

  const preservedOpening = makeTurnImage(priorState, { revision: 3, overlayClock: 1, openingActive: true });
  const deactivatedOpening = makeTurnImage(priorState, { revision: 3, overlayClock: 1, openingActive: false });
  assert.equal(persistedTransitionValid(previous, preservedOpening, [event], makeRecord("interactive-v1")), true);
  assert.equal(persistedTransitionValid(previous, deactivatedOpening, [event], makeRecord("interactive-v1")), false);
  assert.equal(persistedTransitionValid(previous, preservedOpening, [event], makeRecord("archive-v2")), true);
  assert.equal(persistedTransitionValid(previous, deactivatedOpening, [event], makeRecord("archive-v1")), true);
  assert.equal(persistedTransitionValid(previous, preservedOpening, [event], makeRecord("archive-v1")), false);
});

void test("Finding 4: image invariants enforce active dependencies and safe entity removal preserves historical provenance", () => {
  const roomPlanning = { location_scope: "native_room" as const, anchor_id: room1, persists_on_revisit: true };
  const activeState = GenericRemixState.parse({
    version: "1.0.0", rooms: {}, dynamic_rooms: [],
    entities: [
      { id: "remix:barnaby", kind: "character", label: "Barnaby", location_id: room1 },
      { id: "remix:lantern", kind: "item", label: "Lantern", location_id: room1 },
      { id: "remix:coin", kind: "item", label: "Coin", location_id: "remix:player" },
    ],
    facts: [{ id: "fact:barnaby", subject_id: "remix:barnaby", field: "role:job", value: "shopkeeper", visibility: "player" }],
    speech_log: [makeSpeech()],
    beliefs: [
      makeBelief({ id: "belief:barnaby", actor_id: "remix:barnaby" }),
      makeBelief({ id: "belief:player", actor_id: "remix:player" }),
    ],
    relationships: [makeRel()],
    offers: [makeOffer({ status: "open" })],
    rules: [makeRule()],
  });
  assert.equal(genericRemixImageValid(makeTurnImage(activeState)), true);

  // Image validation rejects broken active references (rule, open offer, relationship, belief).
  assert.equal(genericRemixImageValid(makeTurnImage({ ...activeState, rules: [makeRule({ owner_id: "remix:ghost" })] })), false);
  assert.equal(genericRemixImageValid(makeTurnImage({ ...activeState, offers: [makeOffer({ giver_id: "remix:ghost" })] })), false);
  assert.equal(genericRemixImageValid(makeTurnImage({ ...activeState, relationships: [makeRel({ actor_id: "remix:ghost" })] })), false);
  assert.equal(genericRemixImageValid(makeTurnImage({ ...activeState, beliefs: [makeBelief({ actor_id: "remix:ghost" })] })), false);
  const playerRelationship = { kind: "relationship.set", actor_id: "remix:player", target_id: "remix:barnaby", stance: "friendly" } as const;
  const revealLantern = { kind: "item.reveal", item_id: "remix:lantern" } as const;
  for (const [effect, valid] of [
    [playerRelationship, true], [revealLantern, true],
    [{ ...playerRelationship, actor_id: "remix:lantern" }, false],
    [{ ...revealLantern, item_id: "remix:barnaby" }, false],
  ] as const) {
    const rule = makeRule({ effects: [effect] });
    assert.equal(genericRemixImageValid(makeTurnImage({ ...activeState, rules: [rule] })), valid);
  }

  // Removal is blocked while an active rule references the entity.
  const blockedByRule = applyGenericRemixTransition(
    { checkpoint: baseCheckpoint, generic_remix: activeState },
    { kind: "remix.entity", op: "remove", entity_id: "remix:barnaby" },
    roomPlanning, "4".repeat(64),
  );
  assert.equal(blockedByRule.ok, false);
  if (!blockedByRule.ok) assert.equal(blockedByRule.error.status, "VALIDATION_FAILED");

  // Removal is still blocked while an open offer references the entity.
  const withoutRule = { ...activeState, rules: undefined };
  const blockedByOffer = applyGenericRemixTransition(
    { checkpoint: baseCheckpoint, generic_remix: withoutRule },
    { kind: "remix.entity", op: "remove", entity_id: "remix:barnaby" },
    roomPlanning, "5".repeat(64),
  );
  assert.equal(blockedByOffer.ok, false);
  if (!blockedByOffer.ok) assert.equal(blockedByOffer.error.status, "VALIDATION_FAILED");

  // Once the offer is resolved (historical provenance), removal succeeds:
  // Barnaby's own facts/beliefs/relationships are cleaned up, while speech_log, resolved offer, and player belief are preserved!
  const withResolvedOffer = { ...withoutRule, offers: [makeOffer({ status: "accepted", resolved_at_revision: 3 })] };
  const removed = applyGenericRemixTransition(
    { checkpoint: baseCheckpoint, generic_remix: withResolvedOffer },
    { kind: "remix.entity", op: "remove", entity_id: "remix:barnaby" },
    roomPlanning, "6".repeat(64),
  );
  assert.equal(removed.ok, true);
  if (removed.ok) {
    const next = removed.value.nextState!;
    assert.equal(next.entities.some((e) => e.id === "remix:barnaby"), false);
    assert.equal(next.facts.length, 0);
    assert.equal(next.relationships, undefined);
    assert.deepEqual(next.beliefs?.map((b) => b.id), ["belief:player"]);
    assert.deepEqual(next.speech_log?.map((s) => s.id), ["speech:1"]);
    assert.deepEqual(next.offers?.map((o) => o.id), ["offer:1"]);
    assert.equal(genericRemixImageValid(makeTurnImage(next)), true);
  }
});

void test("Finding 5: projectGenericRemixContext excludes owner-only beliefs in Play and surfaces them in Editor", () => {
  const verified1 = { compiler: "inform6" as const, object_count: 10, vocabulary_count: 20, room: { status: "verified" as const, id: room1, object_number: 1, short_name: "Hall", player_object: 3 }, visible_objects: [], inventory: [] };
  const state = GenericRemixState.parse({
    version: "1.0.0", rooms: {}, dynamic_rooms: [],
    entities: [{ id: "remix:barnaby", kind: "character", label: "Barnaby", location_id: room1 }],
    facts: [
      { id: "fact:pub", subject_id: "remix:barnaby", field: "clue:public", value: "Wears spectacles.", visibility: "player" },
      { id: "fact:sec", subject_id: "remix:barnaby", field: "clue:secret", value: "Secretly a spy.", visibility: "owner" },
    ],
    beliefs: [
      makeBelief({ id: "belief:pub", actor_id: "remix:barnaby", visibility: "player", summary: "Player seems friendly." }),
      makeBelief({ id: "belief:sec", actor_id: "remix:barnaby", visibility: "owner", summary: "Hidden vault code is 774." }),
    ],
  });
  const image = makeTurnImage(state);

  const playCtx = projectGenericRemixContext(image, verified1, false);
  assert.ok(playCtx);
  assert.equal(GenericPlayRemixContext.safeParse(playCtx).success, true);
  assert.deepEqual(playCtx.visible_beliefs?.map((b) => b.id), ["belief:pub"]);
  assert.equal("owner_beliefs" in playCtx, false);

  const editorCtx = projectGenericRemixContext(image, verified1, true);
  assert.ok(editorCtx);
  assert.deepEqual(editorCtx.visible_beliefs?.map((b) => b.id), ["belief:pub"]);
  assert.deepEqual(editorCtx.owner_beliefs?.map((b) => b.id), ["belief:sec"]);
});

const phase2Play = {
  requestId: RequestIdentity.shape.request_id.parse("request:phase2"),
  mode: "PLAY",
  anchor: { location_scope: "native_room", anchor_id: room1 },
} as const;
const phase2Editor = { ...phase2Play, mode: "EDITOR" } as const;

void test("#129 Editor can recover items held by a present character", () => {
  const state = interactiveScene();
  state.last_verified_room = room1;
  const image = makeTurnImage(state);
  const context = projectGenericRemixContext(image, undefined, true);
  assert.equal(context?.room_entities.find((entity) => entity.id === "remix:badge")?.holder_id, "remix:barnaby");
  const remove = applyGenericRemixTransition(image, { kind: "remix.entity", op: "remove", entity_id: "remix:barnaby" },
    { ...phase2Editor.anchor, persists_on_revisit: true }, "0".repeat(64));
  assert.ok(!remove.ok);
  assert.match(remove.error.message, /items held/);
  const move = applyGenericRemixTransition(image, { kind: "remix.entity", op: "update", entity_id: "remix:badge", holder: "player" },
    { ...phase2Editor.anchor, persists_on_revisit: true }, "0".repeat(64));
  assert.ok(move.ok);
  const moved = move.value.nextState?.entities.find((entity) => entity.id === "remix:badge");
  assert.ok(moved && moved.kind === "item");
  assert.equal(moved.location_id, "remix:player");
});

void test("#129 interaction rules can select both an item and its recipient", () => {
  const state = interactiveScene();
  state.rules = [makeRule({ owner_id: "remix:barnaby",
    when: { kind: "interact", verb: "give", target_id: "remix:lantern", with_target_id: "remix:barnaby" },
    effects: [{ kind: "fact.set", subject_id: "remix:barnaby", field: "clue:gift", value: "received" }] })];
  const image = makeTurnImage(state);
  const give = (recipient_id: string) => planGenericRemixInteraction(image,
    { kind: "remix.interact", verb: "give", item_id: "remix:lantern", recipient_id }, phase2Play);
  const matched = give("remix:barnaby");
  const other = give("remix:guide");
  assert.ok(matched.ok && other.ok);
  assert.ok(matched.value.changes.some((change) => change.field.field === "clue:gift"));
  assert.ok(!other.value.changes.some((change) => change.field.field === "clue:gift"));
});

function interactiveScene(): GenericRemixState {
  return GenericRemixState.parse({
    version: "1.0.0", rooms: {}, dynamic_rooms: [],
    entities: [
      { kind: "item", id: "remix:lantern", label: "Lantern", location_id: "remix:player" },
      { kind: "item", id: "remix:coin", label: "Coin", location_id: "remix:player" },
      { kind: "item", id: "remix:badge", label: "Badge", location_id: "remix:barnaby" },
      { kind: "character", id: "remix:barnaby", label: "Barnaby", location_id: room1 },
      { kind: "character", id: "remix:guide", label: "Guide", location_id: room1 },
      { kind: "character", id: "remix:absent", label: "Absent Keeper", location_id: room2 },
    ],
    facts: [
      { id: "fact:lantern-shape", subject_id: "remix:lantern", field: "clue:shape", value: "Round", visibility: "player" },
      { id: "fact:lantern-secret", subject_id: "remix:lantern", field: "clue:secret", value: "Owner only", visibility: "owner" },
    ],
  });
}

void test("Phase 2 examine, use and give produce isolated, deterministic remix candidates", () => {
  const before = makeTurnImage(interactiveScene());
  const original = structuredClone(before);
  const examine = planGenericRemixInteraction(before,
    { kind: "remix.interact", verb: "examine", target_query: "lantern" }, phase2Play);
  assert.ok(examine.ok);
  assert.deepEqual(examine.value.examination?.facts.map(fact => fact.field), ["clue:shape"]);
  assert.deepEqual(examine.value.changes, []);
  assert.deepEqual(examine.value.nextState, before.generic_remix);
  assert.notEqual(examine.value.nextState, before.generic_remix);
  assert.notEqual(examine.value.examination?.facts[0], before.generic_remix?.facts[0]);

  const use = { kind: "remix.interact", verb: "use", target_id: "remix:lantern", proposed_effects: [
    { kind: "fact.set", subject_id: "remix:lantern", field: "state:flame", value: "lit" },
  ] } satisfies RemixInteractAction;
  const lit = planGenericRemixInteraction(before, use, phase2Play);
  assert.ok(lit.ok);
  assert.deepEqual(lit, planGenericRemixInteraction(before, use, phase2Play));
  const planningAnchor = { ...phase2Play.anchor, persists_on_revisit: true, native_room_name: "Hall" };
  assert.deepEqual(lit, planGenericRemixInteraction(before, use, { ...phase2Play, anchor: planningAnchor }));
  assert.deepEqual(lit.value.effects, [{ entity_id: "remix:lantern", field: "state:flame", change: "write" }]);
  assert.equal(lit.value.nextState?.facts.find(fact => fact.field === "state:flame")?.value, "lit");

  const litImage = makeTurnImage(lit.value.nextState, { revision: 3 });
  const alreadyLit = planGenericRemixInteraction(litImage, use, phase2Play);
  assert.ok(alreadyLit.ok);
  assert.equal(alreadyLit.value.outcome, "unresolved");
  assert.deepEqual(alreadyLit.value.changes, []);
  const given = planGenericRemixInteraction(litImage,
    { kind: "remix.interact", verb: "give", item_query: "Lantern", recipient_id: "remix:barnaby" }, phase2Play);
  assert.ok(given.ok);
  const handedOver = given.value.nextState?.entities.find(entity => entity.id === "remix:lantern");
  assert.ok(handedOver?.kind === "item");
  assert.equal(handedOver.location_id, "remix:barnaby");
  assert.deepEqual(given.value.effects, [{ entity_id: "remix:lantern", field: "inventory:holder", change: "write" }]);
  assert.deepEqual(before, original);
});

void test("Phase 2 target resolution uses a single scene fence for IDs, queries and secondary targets", () => {
  const state = interactiveScene();
  state.entities.push({ id: "remix:spare", kind: "item", label: "Lantern", location_id: room1 });
  const before = makeTurnImage(state);
  const cases: [RemixInteractAction, string][] = [
    [{ kind: "remix.interact", verb: "examine", target_query: "Lantern" }, "NEEDS_CLARIFICATION"],
    [{ kind: "remix.interact", verb: "talk", target_id: "remix:absent", text: "Hello" }, "NEEDS_CLARIFICATION"],
    [{ kind: "remix.interact", verb: "use", target_id: "remix:lantern", with_target_id: "native:object:2" }, "CAPABILITY_MISSING"],
    [{ kind: "remix.interact", verb: "use", target_id: "remix:lantern", with_target_query: "Absent Keeper" }, "NEEDS_CLARIFICATION"],
    [{ kind: "remix.interact", verb: "give", item_id: "remix:spare", recipient_id: "remix:barnaby" }, "NEEDS_CLARIFICATION"],
  ];
  const original = structuredClone(before);
  for (const [action, status] of cases) {
    const failure = planGenericRemixInteraction(before, action, phase2Play);
    assert.ok(!failure.ok);
    assert.equal(failure.error.status, status);
    assert.doesNotMatch(failure.error.message, /Absent Keeper|remix:absent/u);
  }
  const ambiguous = planGenericRemixInteraction(before, cases[0]![0], phase2Play);
  assert.ok(!ambiguous.ok);
  assert.match(ambiguous.error.message, /Lantern \(remix:lantern\).*Lantern \(remix:spare\)/u);
  const given = planGenericRemixInteraction(before,
    { kind: "remix.interact", verb: "give", item_query: "Lantern", recipient_id: "remix:barnaby" }, phase2Play);
  assert.ok(given.ok);
  assert.equal(given.value.effects[0]?.entity_id, "remix:lantern");
  const missing = planGenericRemixInteraction(before,
    { kind: "remix.interact", verb: "give", item_query: "unknown", recipient_id: "remix:barnaby" }, phase2Play);
  assert.ok(!missing.ok);
  assert.match(missing.error.message, /remix:lantern/u);
  assert.doesNotMatch(missing.error.message, /remix:spare/u);
  assert.deepEqual(before, original);

  const fenced = makeTurnImage({ ...state, checkpoint_suspended: true, checkpoint_presentation: { name: "Earlier", updated_at_revision: 1 } });
  const atCheckpoint = { ...phase2Play, anchor: { location_scope: "checkpoint", anchor_id: "checkpoint" } } as const;
  assert.equal(planGenericRemixInteraction(fenced,
    { kind: "remix.interact", verb: "examine", target_id: "remix:lantern" }, atCheckpoint).ok, true);
  const disallowed = planGenericRemixInteraction(fenced, {
    kind: "remix.interact", verb: "use", target_id: "remix:lantern",
    proposed_effects: [{ kind: "fact.set", subject_id: "remix:coin", field: "state:mark", value: "done" }],
  }, atCheckpoint);
  assert.ok(!disallowed.ok);
  assert.equal(disallowed.error.status, "CAPABILITY_MISSING");
});

void test("Phase 2 records scoped speech, evaluates an authored rule and resolves a barter offer", () => {
  const before = makeTurnImage(interactiveScene());
  const install = { kind: "remix.rule", op: "install", rule: makeRule({
    effects: [
      { kind: "belief.record", actor_id: "remix:barnaby", topic: "topic:key", summary: "Heard the rumor.", confidence: "rumor" },
      { kind: "relationship.set", actor_id: "remix:barnaby", target_id: "remix:player", stance: "friendly" },
      { kind: "offer.create", giver_id: "remix:barnaby", recipient_id: "remix:player", item_id: "remix:badge",
        requested_item_id: "remix:coin", description: "Badge for coin." },
    ],
  }) } as const;
  const rule = RemixRuleAction.parse(install);
  const wrongMode = planGenericRemixInteraction(before, rule, phase2Play);
  assert.ok(!wrongMode.ok);
  assert.equal(wrongMode.error.status, "NEEDS_APPROVAL");
  const installed = planGenericRemixInteraction(before, rule, phase2Editor);
  assert.ok(installed.ok);
  assert.equal(installed.value.nextState?.rules?.length, 1);
  const afterInstall = makeTurnImage(installed.value.nextState, { revision: 3 });
  const talk = planGenericRemixInteraction(afterInstall,
    { kind: "remix.interact", verb: "talk", target_id: "remix:barnaby", topic: "topic:key", text: "The key is silver." }, phase2Play);
  assert.ok(talk.ok);
  const state = talk.value.nextState;
  assert.ok(state);
  assert.equal(state.speech_log?.[0]?.text, "The key is silver.");
  assert.deepEqual(state.speech_log?.[0]?.witness_ids, ["remix:player", "remix:barnaby", "remix:guide"]);
  assert.deepEqual(state.beliefs?.map(belief => [belief.actor_id, belief.visibility, belief.source_event_id]),
    [["remix:barnaby", "owner", talk.value.eventId]]);
  assert.equal(state.relationships?.[0]?.stance, "friendly");
  const offer = state.offers?.[0];
  assert.ok(offer);
  assert.deepEqual(talk.value.changes.map(change => change.origin.kind), ["action", "rule", "rule", "rule"]);

  const offerImage = makeTurnImage(state, { revision: 4 });
  const accepted = planGenericRemixInteraction(offerImage, { kind: "remix.interact", verb: "offer.accept", offer_id: offer.id }, phase2Play);
  assert.ok(accepted.ok);
  assert.deepEqual(accepted.value.nextState?.entities.filter(entity => entity.kind === "item")
    .map(entity => [entity.id, entity.location_id]), [
    ["remix:lantern", "remix:player"], ["remix:coin", "remix:barnaby"], ["remix:badge", "remix:player"],
  ]);
  assert.equal(accepted.value.nextState?.offers?.[0]?.status, "accepted");
  assert.equal(accepted.value.nextState?.offers?.[0]?.resolved_at_revision, 5);
  assert.deepEqual(accepted.value.event, {
    kind: "remix.interact", verb: "offer.accept", anchor_id: room1, target_id: "remix:barnaby",
    offer_id: offer.id, applied_effects: 3,
  });
  assert.equal(accepted.value.effects.length, 3);
  assert.equal(planGenericRemixInteraction(makeTurnImage(accepted.value.nextState, { revision: 5 }),
    { kind: "remix.interact", verb: "offer.accept", offer_id: offer.id }, phase2Play).ok, false);
  const declined = planGenericRemixInteraction(offerImage, { kind: "remix.interact", verb: "offer.decline", offer_id: offer.id }, phase2Play);
  assert.ok(declined.ok);
  assert.deepEqual(declined.value.nextState?.entities, state.entities);
  assert.equal(declined.value.nextState?.offers?.[0]?.status, "declined");

  const staleState = { ...state, entities: state.entities.map(entity =>
    entity.id === "remix:coin" && entity.kind === "item" ? { ...entity, location_id: room1 } : entity) };
  const staleOffer = planGenericRemixInteraction(makeTurnImage(staleState, { revision: 4 }),
    { kind: "remix.interact", verb: "offer.accept", offer_id: offer.id }, phase2Play);
  assert.ok(!staleOffer.ok);
  assert.equal(staleOffer.error.status, "VALIDATION_FAILED");
  const removed = planGenericRemixInteraction(offerImage,
    { kind: "remix.rule", op: "remove", rule_id: "behavior:barnaby-key" }, phase2Editor);
  assert.ok(removed.ok);
  assert.equal(removed.value.nextState?.rules, undefined);
});

void test("Phase 2 location actions require a declared player-visible feature in the active overlay", () => {
  const state = interactiveScene();
  const room = "remix:workshop";
  state.entities.push({ kind: "location", id: room, anchor_id: room1, label: "Workshop", description: "A workshop.", exit_label: "Enter" });
  state.active_overlay_room = { room_id: room, native_anchor_id: room1, capsule_id: `capsule:${"d".repeat(64)}`,
    native_payload_sha256: payloadSha, pending: "line" };
  state.facts.push(
    { id: "fact:switch", subject_id: room, field: "feature:switch", value: "off", visibility: "player" },
    { id: "fact:secret", subject_id: room, field: "feature:secret", value: "hidden", visibility: "owner" },
  );
  const before = makeTurnImage(state, { policyClock: "native_paused" });
  const context = { ...phase2Play, anchor: { location_scope: "overlay_room", anchor_id: room } } as const;
  const toggled = planGenericRemixInteraction(before, {
    kind: "remix.interact", verb: "feature", feature: "switch", target_query: "workshop",
    proposed_effects: [{ kind: "fact.set", subject_id: room, field: "feature:switch", value: "on" }],
  }, context);
  assert.ok(toggled.ok);
  assert.equal(toggled.value.nextState?.facts.find(fact => fact.id === "fact:switch")?.value, "on");
  assert.deepEqual(toggled.value.nextState?.active_overlay_room, state.active_overlay_room);
  for (const feature of ["missing", "secret"]) {
    const denied = planGenericRemixInteraction(before, { kind: "remix.interact", verb: "feature", feature }, context);
    assert.ok(!denied.ok);
    assert.equal(denied.error.status, "CAPABILITY_MISSING");
  }
});

void test("Phase 2 discards a speech or transfer draft when any effect fails or conflicts", () => {
  const before = makeTurnImage(interactiveScene());
  const original = structuredClone(before);
  const unseen = planGenericRemixInteraction(before, {
    kind: "remix.interact", verb: "talk", target_id: "remix:barnaby", topic: "topic:key", text: "Hello",
    proposed_effects: [{ kind: "belief.record", actor_id: "remix:absent", topic: "topic:key", summary: "Heard it." }],
  }, phase2Play);
  assert.ok(!unseen.ok);
  assert.equal(unseen.error.status, "CAPABILITY_MISSING");
  const reveal = planGenericRemixInteraction(before, {
    kind: "remix.interact", verb: "give", item_id: "remix:lantern", recipient_id: "remix:barnaby",
    proposed_effects: [{ kind: "item.reveal", item_id: "remix:badge" }],
  }, phase2Play);
  assert.ok(!reveal.ok);
  assert.equal(reveal.error.status, "CAPABILITY_MISSING");
  const conflict = planGenericRemixInteraction(before, {
    kind: "remix.interact", verb: "use", target_id: "remix:lantern",
    proposed_effects: [
      { kind: "fact.set", subject_id: "remix:lantern", field: "state:flame", value: "lit" },
      { kind: "fact.set", subject_id: "remix:lantern", field: "state:flame", value: "out" },
    ],
  }, phase2Play);
  assert.ok(!conflict.ok);
  assert.equal(conflict.error.status, "POLICY_CONFLICT");
  assert.deepEqual(before, original);
});

void test("Phase 2 orders authored rule writes and does not let derived offers trigger acceptance", () => {
  const state = interactiveScene();
  state.rules = [
    makeRule({ id: "behavior:z", conditions: [], effects: [{ kind: "fact.set", subject_id: "remix:lantern", field: "state:z", value: "set" }] }),
    makeRule({ id: "behavior:a", conditions: [], effects: [{ kind: "offer.create", giver_id: "remix:barnaby",
      recipient_id: "remix:player", item_id: "remix:badge", description: "A gift." }] }),
    makeRule({ id: "behavior:accepted", when: { kind: "offer.accepted" }, conditions: [],
      effects: [{ kind: "fact.set", subject_id: "remix:lantern", field: "state:accepted", value: "yes" }] }),
  ];
  const candidate = planGenericRemixInteraction(makeTurnImage(state),
    { kind: "remix.interact", verb: "talk", target_id: "remix:barnaby", topic: "topic:key", text: "Hello" }, phase2Play);
  assert.ok(candidate.ok);
  assert.deepEqual(candidate.value.changes.flatMap(change => change.origin.kind === "rule" ? [change.origin.ruleId] : []),
    ["behavior:a", "behavior:z"]);
  assert.equal(candidate.value.nextState?.offers?.[0]?.status, "open");
  assert.ok(!candidate.value.nextState?.facts.some(fact => fact.field === "state:accepted"));
});

void test("Phase 2 bounds matched rules and rejects a role-invalid rule install", () => {
  const state = interactiveScene();
  const wrong = planGenericRemixInteraction(makeTurnImage(state), {
    kind: "remix.rule", op: "install",
    rule: makeRule({ effects: [{ kind: "belief.record", actor_id: "remix:lantern", topic: "topic:key", summary: "Invalid actor." }] }),
  }, phase2Editor);
  assert.ok(!wrong.ok);
  assert.equal(wrong.error.status, "VALIDATION_FAILED");
  for (const mode of ["effects", "evaluations"] as const) {
    state.rules = Array.from({ length: mode === "effects" ? 5 : 15 }, (_, index) => makeRule({
      id: `behavior:limit-${index}`,
      conditions: mode === "effects" ? [] : Array.from({ length: 8 }, () => ({
        kind: "belief.known", actor_id: "remix:barnaby", topic: "topic:other",
      })),
      effects: Array.from({ length: 8 }, (_, effect) => ({
        kind: "fact.set", subject_id: "remix:lantern", field: `state:limit-${index}-${effect}`, value: "applied",
      })),
    }));
    const before = makeTurnImage(state);
    const original = structuredClone(before);
    const result = planGenericRemixInteraction(before,
      { kind: "remix.interact", verb: "talk", target_id: "remix:barnaby", topic: "topic:key", text: "Hello" }, phase2Play);
    assert.ok(!result.ok);
    assert.equal(result.error.status, "ABORTED", mode);
    assert.deepEqual(before, original);
  }
});

void test("an examination records the producing fact before an authored rule changes it", () => {
  const state = interactiveScene();
  state.rules = [makeRule({
    owner_id: "remix:lantern", when: { kind: "interact", verb: "examine", target_id: "remix:lantern" }, conditions: [],
    effects: [{ kind: "fact.set", subject_id: "remix:lantern", field: "clue:shape", value: "Oval" }],
  })];
  const result = planGenericRemixInteraction(makeTurnImage(state),
    { kind: "remix.interact", verb: "examine", target_id: "remix:lantern" }, phase2Play);
  assert.ok(result.ok);
  assert.equal(result.value.examination?.timing, "before_effects");
  assert.deepEqual(result.value.examination.facts.map(fact => fact.value), ["Round"]);
  assert.equal(result.value.nextState?.facts.find(fact => fact.field === "clue:shape")?.value, "Oval");
  assert.equal(result.value.changes[0]?.origin.kind, "rule");
});

void test("a contradictory fact slot cannot satisfy an authored equality condition", () => {
  const state = interactiveScene();
  state.rules = [makeRule({
    owner_id: "remix:lantern", when: { kind: "interact", verb: "use" },
    conditions: [{ kind: "fact.equals", subject_id: "remix:lantern", field: "clue:shape", value: "Round" }],
    effects: [{ kind: "fact.set", subject_id: "remix:lantern", field: "state:checked", value: "yes" }],
  })];
  const use = { kind: "remix.interact", verb: "use", target_id: "remix:lantern" } as const;
  const unique = planGenericRemixInteraction(makeTurnImage(state), use, phase2Play);
  assert.ok(unique.ok);
  assert.equal(unique.value.effects[0]?.field, "state:checked");

  state.facts.push({ id: "fact:shape-other", subject_id: "remix:lantern", field: "clue:shape", value: "Oval", visibility: "player" });
  const ambiguous = planGenericRemixInteraction(makeTurnImage(state), use, phase2Play);
  assert.ok(!ambiguous.ok);
  assert.equal(ambiguous.error.status, "VALIDATION_FAILED");

  state.rules = state.rules?.map(rule => ({ ...rule, when: { kind: "interact", verb: "talk" } }));
  const beforeTalk = makeTurnImage(state);
  const original = structuredClone(beforeTalk);
  const talk = planGenericRemixInteraction(beforeTalk,
    { kind: "remix.interact", verb: "talk", target_id: "remix:barnaby", text: "Is that lantern round?" }, phase2Play);
  assert.ok(!talk.ok);
  assert.equal(talk.error.status, "VALIDATION_FAILED");
  assert.deepEqual(beforeTalk, original);
});

void test("authored speech can establish an omitted topic and revise the current belief", () => {
  const state = interactiveScene();
  state.last_verified_room = room1;
  const topic = "topic:door";
  state.rules = [
    makeRule({ id: "behavior:opened", when: { kind: "speech" },
      conditions: [{ kind: "speech.contains", text: "open" }],
      effects: [{ kind: "belief.record", actor_id: "remix:player", topic, summary: "The door is open." }] }),
    makeRule({ id: "behavior:closed", when: { kind: "speech" },
      conditions: [{ kind: "speech.contains", text: "closed" }, { kind: "belief.known", actor_id: "remix:player", topic }],
      effects: [{ kind: "belief.record", actor_id: "remix:player", topic, summary: "The door is closed." }] }),
  ];
  const talk = { kind: "remix.interact", verb: "talk", target_id: "remix:barnaby" } as const;
  const opened = planGenericRemixInteraction(makeTurnImage(state), { ...talk, text: "The door is open." }, phase2Play);
  assert.ok(opened.ok);
  const previous = opened.value.nextState?.beliefs?.[0];
  assert.ok(previous);
  assert.equal(opened.value.nextState?.speech_log?.[0]?.topic, undefined);
  const openedImage = makeTurnImage(opened.value.nextState, { revision: 3 });
  const closed = planGenericRemixInteraction(openedImage, { ...talk, text: "The door is closed." }, phase2Play);
  assert.ok(closed.ok);
  assert.deepEqual(closed.value.changes.find(change => change.field.field === "belief:topic:door")?.before, previous);
  const projected = projectGenericRemixContext(makeTurnImage(closed.value.nextState, { revision: 4 }), undefined, false);
  assert.deepEqual(projected?.visible_beliefs?.map(belief => [belief.summary, belief.source_event_id]),
    [["The door is closed.", closed.value.eventId]]);

  const mismatched = planGenericRemixInteraction(openedImage, { ...talk, text: "Closed.", topic: "topic:key" }, phase2Play);
  assert.ok(!mismatched.ok);
  assert.equal(mismatched.error.status, "CAPABILITY_MISSING");
  const ungrounded = planGenericRemixInteraction(openedImage, {
    ...talk, text: "The weather is dull.", proposed_effects: [
      { kind: "belief.record", actor_id: "remix:player", topic: "topic:weather", summary: "Dull weather." },
    ],
  }, phase2Play);
  assert.ok(!ungrounded.ok);
  assert.equal(ungrounded.error.status, "CAPABILITY_MISSING");
});

void test("outgoing offers stay unavailable until there is a recipient resolution path", () => {
  const before = makeTurnImage(interactiveScene());
  const offer = { kind: "offer.create", giver_id: "remix:player", recipient_id: "remix:barnaby",
    item_id: "remix:coin", description: "Here is a coin." } as const;
  const proposed = planGenericRemixInteraction(before, {
    kind: "remix.interact", verb: "talk", target_id: "remix:barnaby", text: "Would you like a coin?",
    proposed_effects: [offer],
  }, phase2Play);
  assert.ok(!proposed.ok);
  assert.equal(proposed.error.status, "CAPABILITY_MISSING");
  const authored = planGenericRemixInteraction(before,
    { kind: "remix.rule", op: "install", rule: makeRule({ effects: [offer] }) }, phase2Editor);
  assert.ok(!authored.ok);
  assert.equal(authored.error.status, "CAPABILITY_MISSING");
  assert.equal(before.generic_remix?.offers, undefined);
  assert.equal(before.generic_remix?.speech_log, undefined);
});

void test("#118 policy checks generated and rule-derived writes against scoped authority", () => {
  const state = interactiveScene();
  const base = makeTurnImage(state);
  const policy = { ...base.snapshot.policy, story_sha256: storySha };
  const source = { source_id: policy.sources[0]!.id, start: 0, end: 1 };
  const anchor = { ...phase2Play.anchor, persists_on_revisit: true };
  const interaction_anchor_digest = interactionAnchorDigest(base, anchor);
  const snapshot = { ...base.snapshot, policy, trigger: "player_attempt" as const,
    generic_remix: { ...anchor, eligible: true, state, interaction_anchor_digest } };
  const talk = RemixInteractAction.parse({ kind: "remix.interact", verb: "talk", target_id: "remix:barnaby",
    text: "Greetings", proposed_effects: [{ kind: "relationship.set", actor_id: "remix:barnaby", target_id: "remix:player", stance: "friendly" }] });
  const candidate = planGenericRemixInteraction(base, talk, phase2Play);
  assert.ok(candidate.ok);
  const proposal = { ...snapshot.head, version: "1.0.0", request_id: phase2Play.requestId, mode: "PLAY",
    operations: [talk], amendment: null, interaction_anchor_digest, declared_effects: interactionEffects(candidate.value) };
  assert.equal(resolvePolicy(snapshot, proposal).ok, false);
  const allow = { id: "rule:allow-dialogue", source, supersedes: [], action: "dialogue.adapt" as const,
    decision: "allow" as const, triggers: ["player_attempt" as const],
    scope: { origins: ["remix" as const], entity_ids: ["remix:barnaby", "remix:player", "remix:lantern"], region_ids: [],
      domains: ["dialogue" as const, "characterization" as const] } };
  const allowed = { ...snapshot, policy: { ...policy, policy_amendment: { ...policy.policy_amendment, generation_rules: [allow] } } };
  const result = resolvePolicy(allowed, proposal);
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.plan.trace.rule_ids, [allow.id]);
  assert.equal(resolvePolicy(allowed, { ...proposal, declared_effects: candidate.value.effects }).ok, false);
  assert.equal(resolvePolicy(allowed, { ...proposal, interaction_anchor_digest: "0".repeat(64) }).ok, false);

  const denyActor = { ...allow, id: "rule:deny-affected-actor", decision: "deny", scope: { ...allow.scope, entity_ids: ["remix:player"] } };
  const denied = { ...allowed, policy: { ...policy, policy_amendment: {
    ...policy.policy_amendment, generation_rules: [allow, denyActor],
  } } };
  const deniedResult = resolvePolicy(denied, proposal);
  assert.ok(!deniedResult.ok);
  assert.equal(deniedResult.error.reason, "matching_deny");

  assert.ok(talk.verb === "talk");
  const use = RemixInteractAction.parse({ kind: "remix.interact", verb: "use", target_id: "remix:lantern",
    proposed_effects: talk.proposed_effects });
  const used = planGenericRemixInteraction(base, use, phase2Play);
  assert.ok(used.ok);
  const useProposal = { ...proposal, operations: [use], declared_effects: interactionEffects(used.value) };
  assert.ok(resolvePolicy(allowed, useProposal).ok);
  assert.equal(resolvePolicy(denied, useProposal).ok, false);
  const unknown = { ...allow, scope: { ...allow.scope, region_ids: ["region:unmapped"] } };
  const unresolved = resolvePolicy({ ...allowed, policy: { ...policy, policy_amendment: {
    ...policy.policy_amendment, generation_rules: [unknown],
  } } }, proposal);
  assert.ok(!unresolved.ok);
  assert.equal(unresolved.error.status, "NEEDS_CLARIFICATION");

  const authoredRule = makeRule({ when: { kind: "speech" },
    effects: [{ kind: "fact.set", subject_id: "remix:lantern", field: "clue:shape", value: "Square" }] });
  const withRule = makeTurnImage({ ...state, rules: [authoredRule] });
  const mundaneTalk = RemixInteractAction.parse({ kind: "remix.interact", verb: "talk", target_id: "remix:barnaby", text: "Greetings" });
  const derived = planGenericRemixInteraction(withRule, mundaneTalk, phase2Play);
  assert.ok(derived.ok);
  const guard = { id: "rule:protect-shape", source, supersedes: [], protected: true,
    scope: { origins: ["remix"], domains: ["progression"], entity_ids: ["remix:lantern"], region_ids: [] },
    guard: { id: "field.unchanged", enforcement: "structural", parameters: { field: "clue:shape" } } };
  const protectedSnapshot = { ...snapshot, generic_remix: { ...snapshot.generic_remix, state: withRule.generic_remix },
    policy: { ...policy, policy_amendment: { ...policy.policy_amendment, invariants: [guard] } } };
  const protectedResult = resolvePolicy(protectedSnapshot, {
    ...proposal, operations: [mundaneTalk], declared_effects: interactionEffects(derived.value),
  });
  assert.ok(!protectedResult.ok);
  assert.equal(protectedResult.error.status, "POLICY_CONFLICT");
  assert.equal(withRule.generic_remix?.facts.find(({ field }) => field === "clue:shape")?.value, "Round");

  const possession = { ...guard, id: "rule:keep-lantern",
    scope: { ...guard.scope, domains: ["inventory"] },
    guard: { id: "inventory.possession", enforcement: "structural", parameters: { item: "remix:lantern", holder: "remix:player" } } };
  const holding = { ...snapshot, policy: { ...policy, policy_amendment: { ...policy.policy_amendment, invariants: [possession] } } };
  const drop = { kind: "remix.navigate", transition: "drop", target_id: "remix:lantern" } as const;
  const give = RemixInteractAction.parse({ kind: "remix.interact", verb: "give", item_id: "remix:lantern", recipient_id: "remix:barnaby" });
  for (const move of [drop, give]) {
    const moved = planGenericRemixInteraction(base, move, phase2Play);
    assert.ok(moved.ok);
    const resolution = resolvePolicy(holding, { ...proposal, operations: [move], declared_effects: interactionEffects(moved.value) });
    assert.ok(!resolution.ok);
    assert.equal(resolution.error.reason, "invariant_violation");
  }
});

void test("#118 Phase 3 dialogue denies cover the addressee and every actual witness", () => {
  const state = interactiveScene();
  const base = makeTurnImage(state);
  const policy = { ...base.snapshot.policy, story_sha256: storySha };
  const anchor = { ...phase2Play.anchor, persists_on_revisit: true };
  const interaction_anchor_digest = interactionAnchorDigest(base, anchor);
  const action = RemixInteractAction.parse({ kind: "remix.interact", verb: "talk", target_id: "remix:barnaby", text: "Morning" });
  const candidate = planGenericRemixInteraction(base, action, phase2Play);
  assert.ok(candidate.ok);
  const snapshot = { ...base.snapshot, policy, trigger: "player_attempt" as const,
    generic_remix: { ...anchor, eligible: true, state, interaction_anchor_digest } };
  const proposal = { ...snapshot.head, version: "1.0.0", request_id: phase2Play.requestId, mode: "PLAY",
    operations: [action], amendment: null, interaction_anchor_digest, declared_effects: interactionEffects(candidate.value) };
  const speech = candidate.value.nextState?.speech_log?.[0];
  assert.deepEqual(speech?.witness_ids, ["remix:player", "remix:barnaby", "remix:guide"]);
  assert.ok(resolvePolicy(snapshot, proposal).ok);
  const scopedPolicy = (id: string, decision: "allow" | "deny"): typeof policy => ({ ...policy,
    policy_amendment: { ...policy.policy_amendment, generation_rules: [{
      id: "rule:scoped-speech", source: { source_id: policy.sources[0]!.id, start: 0, end: 1 },
      supersedes: [], action: "dialogue.adapt", decision, triggers: ["player_attempt"],
      scope: { origins: ["remix"], entity_ids: [id], region_ids: [], domains: ["dialogue"] },
    }] } });
  assert.ok(resolvePolicy({ ...snapshot, policy: scopedPolicy("remix:guide", "allow") }, proposal).ok);
  assert.ok(resolvePolicy({ ...snapshot, policy: scopedPolicy("remix:absent", "deny") }, proposal).ok);
  for (const id of ["remix:barnaby", "remix:guide"]) {
    const result = resolvePolicy({ ...snapshot, policy: scopedPolicy(id, "deny") }, proposal);
    assert.ok(!result.ok, `Expected dialogue denial for ${id}`);
    assert.equal(result.error.reason, "matching_deny");
  }
  assert.equal(base.generic_remix?.speech_log, undefined);
  assert.equal(base.checkpoint.clocks.overlay, 0);

  const legacy = planGenericRemixInteraction(base, action, { ...phase2Play, semantics: "interactive-v1" });
  assert.ok(legacy.ok);
  const legacyProposal = { ...proposal, declared_effects: interactionEffects(legacy.value) };
  assert.deepEqual(proposal.declared_effects.filter(({ field }) => field === "interaction:participant")
    .map(({ entity_id }) => entity_id), ["remix:barnaby", "remix:guide"]);
  const prior = { ...base, snapshot: { ...base.snapshot, policy: scopedPolicy("remix:guide", "deny") } };
  const next = makeTurnImage(legacy.value.nextState, { revision: 3, overlayClock: 1 });
  next.snapshot.policy = prior.snapshot.policy;
  next.checkpoint.checkpoint_id = TurnImage.shape.checkpoint.shape.checkpoint_id.parse("checkpoint:spoken");
  const record = DurableReceipt.parse({
    version: "1.0.0", rule_ids: [], capability_ids: [genericRemixWorldCapability],
    generic_remix: { proposal: legacyProposal, anchor, semantics: "interactive-v1" },
    recovery: { retry: "same_request", checkpoint: next.checkpoint.checkpoint_id },
    receipt: { ...RequestIdentity.strip().parse({ ...prior.snapshot.head, request_id: proposal.request_id }),
      version: "1.0.0", status: "COMMITTED", revision: 3, policy_revision: 0, visibility: "player",
      pre_checkpoint: prior.checkpoint.checkpoint_id, post_checkpoint: next.checkpoint.checkpoint_id,
      time_cost: 1, in_fiction_result: "success", native_output: [], warnings: [],
      event_ids: [legacy.value.eventId], narration_facts: interactionFacts(legacy.value),
    },
  });
  const events = [z.json().parse(interactionEventBody(legacy.value))];
  assert.ok(persistedTransitionValid(prior, next, events, record, canonicalDigest(legacyProposal)));
  const modern = DurableReceipt.parse({ ...record, generic_remix: { proposal, anchor, semantics: "interactive-v2" } });
  assert.equal(persistedTransitionValid(prior, next, events, modern, canonicalDigest(proposal)), false);
});

void test("#118 Phase 3 giving an item triggers its own rule and the recipient rule", () => {
  const state = interactiveScene();
  const rule = (id: string, owner_id: string, field: string) => makeRule({ id, owner_id,
    when: { kind: "interact", verb: "give", target_id: "remix:lantern", with_target_id: "remix:barnaby" },
    conditions: [{ kind: "item.held", item_id: "remix:lantern", holder_id: "remix:barnaby" }],
    effects: [{ kind: "fact.set", subject_id: "remix:barnaby", field, value: "received" }] });
  state.rules = [
    rule("behavior:given", "remix:lantern", "clue:gift"),
    rule("behavior:recipient", "remix:barnaby", "clue:thanks"),
    rule("behavior:other", "remix:badge", "clue:unrelated"),
  ];
  const base = makeTurnImage(state);
  const result = planGenericRemixInteraction(base,
    { kind: "remix.interact", verb: "give", item_id: "remix:lantern", recipient_id: "remix:barnaby" }, phase2Play);
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.value.changes.map(change => change.field.field), ["inventory:holder", "clue:gift", "clue:thanks"]);
  assert.equal(base.generic_remix?.entities.find(entity => entity.id === "remix:lantern" && entity.kind === "item" &&
    entity.location_id === "remix:player")?.id, "remix:lantern");

  const legacy = planGenericRemixInteraction(base,
    { kind: "remix.interact", verb: "give", item_id: "remix:lantern", recipient_id: "remix:barnaby" },
    { ...phase2Play, semantics: "interactive-v1" });
  assert.ok(legacy.ok);
  assert.deepEqual(legacy.value.changes.map(change => change.field.field), ["inventory:holder", "clue:thanks"]);
});

void test("#118 replay cannot move a label-resolved interaction to a different native room", () => {
  const state = interactiveScene();
  state.entities = state.entities.map((entity) => entity.id === "remix:absent" ? { ...entity, label: "Barnaby" } : entity);
  const prior = makeTurnImage(state);
  prior.snapshot.policy.story_sha256 = storySha;
  const visible = RemixInteractAction.parse({ kind: "remix.interact", verb: "examine", target_query: "Barnaby" });
  const anchor = { ...phase2Play.anchor, persists_on_revisit: true };
  const wrongAnchor = { ...anchor, anchor_id: room2 };
  const chosen = planGenericRemixInteraction(prior, visible, { ...phase2Play, anchor });
  const other = planGenericRemixInteraction(prior, visible, { ...phase2Play, anchor: wrongAnchor });
  assert.ok(chosen.ok && other.ok);
  assert.deepEqual(interactionEffects(chosen.value), interactionEffects(other.value));

  const next = makeTurnImage(state, { revision: 3 });
  next.snapshot.policy.story_sha256 = storySha;
  next.checkpoint.checkpoint_id = TurnImage.shape.checkpoint.shape.checkpoint_id.parse("checkpoint:examined");
  const proposal = { ...prior.snapshot.head, request_id: phase2Play.requestId, version: "1.0.0", mode: "PLAY",
    operations: [visible], declared_effects: interactionEffects(chosen.value), amendment: null,
    interaction_anchor_digest: interactionAnchorDigest(prior, anchor) };
  const { owner_id, session_id, branch_id, generation_id } = prior.snapshot.head;
  const recordFor = (value: typeof chosen.value, where: typeof anchor | typeof wrongAnchor) => DurableReceipt.parse({
    version: "1.0.0", rule_ids: [], capability_ids: [genericRemixWorldCapability],
    generic_remix: { proposal, anchor: where, semantics: "interactive-v1" },
    recovery: { retry: "same_request", checkpoint: next.checkpoint.checkpoint_id },
    receipt: {
      owner_id, session_id, branch_id, generation_id, request_id: proposal.request_id, version: "1.0.0", status: "COMMITTED",
      pre_checkpoint: prior.checkpoint.checkpoint_id, post_checkpoint: next.checkpoint.checkpoint_id, revision: 3, policy_revision: 0,
      time_cost: 0, visibility: "player", in_fiction_result: "success", native_output: [], warnings: [],
      event_ids: [value.eventId], narration_facts: interactionFacts(value),
    },
  });
  const body = (value: typeof chosen.value) => z.json().parse(JSON.parse(JSON.stringify(interactionEventBody(value))));
  assert.ok(persistedTransitionValid(prior, next, [body(chosen.value)], recordFor(chosen.value, anchor), canonicalDigest(proposal)));
  assert.ok(persistedTransitionValid(prior, next, [body(chosen.value)], recordFor(chosen.value, anchor)));
  assert.equal(persistedTransitionValid(prior, next, [body(chosen.value)], recordFor(chosen.value, anchor), "0".repeat(64)), false);
  const portable = encodePortable([
    { image: prior, parent: null, origin: null, receipt: null, events: [] },
    { image: next, parent: prior.checkpoint.checkpoint_id, origin: null, receipt: recordFor(chosen.value, anchor), events: [body(chosen.value)] },
  ], Buffer.alloc(32, 42));
  assert.ok(portable);
  assert.equal(decodePortable(portable, prior.checkpoint.owner_id, Buffer.alloc(32, 42))?.length, 2);
  assert.equal(persistedTransitionValid(prior, next, [body(other.value)], recordFor(other.value, wrongAnchor), canonicalDigest(proposal)), false);
});

void test("#129 interactive inventory receipts cannot downgrade to legacy replay without the anchor digest", () => {
  const state = interactiveScene();
  const previous = makeTurnImage(state);
  const anchor = { ...phase2Play.anchor, persists_on_revisit: true };
  const action = { kind: "remix.navigate", transition: "drop", target_id: "remix:lantern" } as const;
  const legacy = applyGenericRemixTransition(previous, action, anchor, "0".repeat(64));
  assert.ok(legacy.ok);
  const next = makeTurnImage(legacy.value.nextState, { revision: 3 });
  const proposal = { ...previous.snapshot.head, version: "1.0.0", request_id: phase2Play.requestId,
    mode: "PLAY", operations: [action], declared_effects: [], amendment: null };
  const record = DurableReceipt.parse({ version: "1.0.0", rule_ids: [], capability_ids: [genericRemixWorldCapability],
    generic_remix: { proposal, anchor, semantics: "archive-v2" },
    recovery: { retry: "same_request", checkpoint: next.checkpoint.checkpoint_id },
    receipt: { owner_id: previous.checkpoint.owner_id, session_id: previous.checkpoint.session_id,
      branch_id: previous.checkpoint.branch_id, generation_id: previous.checkpoint.generation_id,
      request_id: phase2Play.requestId, version: "1.0.0", status: "COMMITTED",
      revision: 3, policy_revision: 0, pre_checkpoint: previous.checkpoint.checkpoint_id,
      post_checkpoint: next.checkpoint.checkpoint_id, native_output: [], event_ids: ["event:legacy"],
      narration_facts: legacy.value.facts, time_cost: 0, in_fiction_result: "success", visibility: "player", warnings: [] },
  });
  const legacyEvent = z.json().parse(JSON.parse(JSON.stringify(legacy.value.event)));
  assert.ok(persistedTransitionValid(previous, next, [legacyEvent], record));
  const downgraded = DurableReceipt.parse({ ...record, generic_remix: { ...record.generic_remix, semantics: "interactive-v1" } });
  assert.equal(persistedTransitionValid(previous, next, [legacyEvent], downgraded), false);
});
