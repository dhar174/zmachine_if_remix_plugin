import assert from "node:assert/strict";
import { test } from "node:test";
import { HeadExpectation, canonicalDigest } from "../src/contracts.ts";
import { fixtureImage } from "../src/fixture/synthetic-world.ts";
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
