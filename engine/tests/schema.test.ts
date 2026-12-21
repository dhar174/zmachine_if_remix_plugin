import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";
import {
  CandidateHandle, CapabilityManifest, CombinedCheckpoint, DirectiveBundle, PendingInput,
  TurnEnvelope, TurnProposal, TurnReceipt, canonicalDigest, canonicalJson,
} from "../src/contracts.ts";
import { candidate, checkpoint, envelope, manifest, proposal, receipt } from "./fixture.ts";
import { OpeningPresentationAction, OpeningPresentationState } from "../src/turn/presentation-contracts.ts";
import { GenericBehaviorRule, GenericBelief, GenericOffer, GenericPlayRemixContext, GenericRelationship, GenericRemixContext,
  GenericRemixState, GenericSpeechRecord, RemixEntityAction, RemixFactAction, RemixInteractAction, RemixNavigateAction,
  RemixRuleAction, ScenePresentationAction, isGenericRemixAction, isGenericRemixEditorAction } from "../src/turn/generic-remix-contracts.ts";
import { DurableReceipt } from "../src/turn/contracts.ts";
import { remixStateRef } from "../src/world/model.ts";

const read = (name: string): unknown => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const bundleExample = read("../../docs/examples/initial-directive-bundle.v1.json");


void test("versioned turn and state records round-trip and reject unknown fields and versions", () => {
  for (const [schema, input] of [
    [TurnEnvelope, envelope], [TurnProposal, proposal], [TurnReceipt, receipt],
    [CandidateHandle, candidate], [CombinedCheckpoint, checkpoint], [CapabilityManifest, manifest],
    [DirectiveBundle, DirectiveBundle.parse(bundleExample)],
  ] as const) {
    assert.deepEqual(schema.parse(JSON.parse(JSON.stringify(input))), input);
    assert.equal(schema.safeParse({ ...input, version: "2.0.0" }).success, false);
    assert.equal(schema.safeParse({ ...input, extra: true }).success, false);
  }
});

void test("untrusted mode, approval, origin and unknown operations fail explicitly", () => {
  const { input: ignored, ...missing } = envelope;
  assert.ok(ignored);
  for (const input of [
    missing, { ...envelope, is_editor: true }, { ...envelope, approved: true },
    { ...envelope, origin: "editor" }, { ...envelope, owner_id: "room name" },
    { ...envelope, expected_revision: "2" }, { ...envelope, input: { kind: "line", text: 42 } },
  ]) assert.equal(TurnEnvelope.safeParse(input).success, false);
  assert.equal(TurnProposal.safeParse({ ...proposal, operations: [{ kind: "native.teleport" }] }).success, false);
  assert.equal(TurnProposal.safeParse({ ...proposal, operations: [{ kind: "native.line", text: "look", origin: "remix" }] }).success, false);
  assert.equal(CombinedCheckpoint.safeParse({ ...checkpoint, approval: "grant:one" }).success, false);
});

void test("line and character inputs and pending boundaries are distinct", () => {
  assert.equal(TurnEnvelope.safeParse({ ...envelope, input: { kind: "character", value: "🗝" } }).success, true);
  assert.equal(TurnEnvelope.safeParse({ ...envelope, input: { kind: "character", value: "look" } }).success, false);
  assert.equal(PendingInput.safeParse({ kind: "line", value: "x" }).success, false);
  assert.equal(PendingInput.safeParse({ kind: "character" }).success, true);
});

void test("same-key conflict is distinct from committed fictional failure", () => {
  const common = Object.fromEntries(["version", "owner_id", "session_id", "branch_id", "generation_id", "request_id", "warnings"].map(
    (key) => [key, Reflect.get(receipt, key) as unknown],
  ));
  const conflict = { ...common, status: "VALIDATION_FAILED", subtype: "IDEMPOTENCY_CONFLICT", message: "Different payload", retry: "none" };
  assert.equal(TurnReceipt.safeParse(conflict).success, true);
  assert.equal(TurnReceipt.safeParse({ ...conflict, status: "ABORTED" }).success, false);
  assert.equal(TurnReceipt.parse(receipt).status, "COMMITTED");
});

void test("canonical serialization preserves Unicode, array order, and numeric-looking key order", () => {
  const value = { "2": "é", "10": "🗝", sequence: ["z", "a"] };
  assert.equal(canonicalJson(value), '{"10":"🗝","2":"é","sequence":["z","a"]}');
  assert.equal(canonicalDigest(value), canonicalDigest({ sequence: ["z", "a"], "10": "🗝", "2": "é" }));
  assert.notEqual(canonicalDigest(value), canonicalDigest({ ...value, sequence: ["a", "z"] }));
});

void test("v1 directive fixture preserves original source mappings and rejects invalid spans", () => {
  const original = z.object({
    sources: z.array(z.json()), preferences: z.array(z.json()),
    defaults: z.json(), generation_rules: z.array(z.json()), invariants: z.array(z.json()),
  }).parse(read("../../docs/examples/initial-policy.json"));
  const v1 = DirectiveBundle.parse(bundleExample);
  assert.deepEqual(v1.sources, original.sources);
  assert.deepEqual(v1.preferences, original.preferences);
  assert.deepEqual(v1.policy_amendment, {
    defaults: original.defaults, generation_rules: original.generation_rules, invariants: original.invariants,
  });
  const sources = [{ id: "unicode", origin: "initial", text: "A🗝é" }];
  const bundle = { ...v1, sources, preferences: [], policy_amendment: { ...v1.policy_amendment, generation_rules: [], invariants: [] } };
  const clause = { source: { source_id: "unicode", start: 1, end: 3 }, reason: "Unclear" };
  assert.equal(DirectiveBundle.safeParse({ ...bundle, unresolved: [clause] }).success, true);
  assert.equal(DirectiveBundle.safeParse({ ...bundle, unresolved: [{ ...clause, source: { ...clause.source, end: 4 } }] }).success, false);
  assert.equal(DirectiveBundle.safeParse({ ...bundle, sources: [...sources, ...sources] }).success, false);
});

void test("proposal references accept actual policy and guard IDs", () => {
  const bundle = DirectiveBundle.parse(bundleExample);
  const rules = bundle.policy_amendment.generation_rules.map((rule) => rule.id);
  const guards = bundle.policy_amendment.invariants.map((rule) => rule.guard.id);
  assert.ok(rules.length && guards.length);
  const parsed = TurnProposal.parse({ ...proposal, rule_ids: rules, guard_ids: guards });
  assert.deepEqual(parsed.rule_ids, rules);
  assert.deepEqual(parsed.guard_ids, guards);
  assert.equal(TurnProposal.safeParse({ ...proposal, rule_ids: ["display label"] }).success, false);
});

void test("explicitly undefined optional record fields serialize as omitted", () => {
  const request = TurnEnvelope.parse({ ...envelope, intent: undefined });
  assert.deepEqual(JSON.parse(canonicalJson(request)), envelope);
  assert.equal(canonicalDigest(request), canonicalDigest(TurnEnvelope.parse(envelope)));
  const rejected = {
    version: receipt.version, owner_id: receipt.owner_id, session_id: receipt.session_id,
    branch_id: receipt.branch_id, generation_id: receipt.generation_id, request_id: receipt.request_id,
    warnings: [], status: "VALIDATION_FAILED", message: "Invalid", retry: "none",
  };
  const parsed = TurnReceipt.parse({ ...rejected, subtype: undefined });
  assert.deepEqual(JSON.parse(canonicalJson(parsed)), rejected);
  assert.equal(canonicalDigest(parsed), canonicalDigest(TurnReceipt.parse(rejected)));
});

void test("directive rejects duplicate policy entries and non-finite guard parameters", () => {
  const bundle = DirectiveBundle.parse(bundleExample);
  const rule = bundle.policy_amendment.generation_rules[0];
  const invariant = bundle.policy_amendment.invariants[0];
  const preference = bundle.preferences[0];
  assert.ok(rule && invariant && preference);
  for (const policy_amendment of [
    { ...bundle.policy_amendment, generation_rules: [rule, rule] },
    { ...bundle.policy_amendment, invariants: [invariant, { ...invariant, id: rule.id }] },
    ...[NaN, Infinity, -Infinity].map((amount) => ({
      ...bundle.policy_amendment,
      invariants: [{ ...invariant, guard: { ...invariant.guard, parameters: { amount } } }],
    })),
  ]) assert.equal(DirectiveBundle.safeParse({ ...bundle, policy_amendment }).success, false);
  assert.equal(DirectiveBundle.safeParse({ ...bundle, preferences: [preference, preference] }).success, false);
});

void test("opening presentation schemas enforce bounds, trimming, and backward-compatible remixStateRef", () => {
  const maxName = "N".repeat(256);
  const maxDesc = "D".repeat(2048);
  assert.equal(OpeningPresentationAction.safeParse({ kind: "presentation.opening", name: maxName, description: maxDesc }).success, true);
  assert.equal(OpeningPresentationAction.safeParse({ kind: "presentation.opening", name: "N".repeat(257) }).success, false);
  assert.equal(OpeningPresentationAction.safeParse({ kind: "presentation.opening", description: "D".repeat(2049) }).success, false);
  assert.equal(OpeningPresentationAction.safeParse({ kind: "presentation.opening" }).success, false);
  assert.equal(OpeningPresentationAction.safeParse({ kind: "presentation.opening", name: "  trimmed  " }).success, false);
  assert.equal(OpeningPresentationAction.safeParse({ kind: "presentation.opening", description: "" }).success, false);
  assert.equal(OpeningPresentationAction.safeParse({ kind: "presentation.opening", name: "Ok", extra: true }).success, false);
  const state = OpeningPresentationState.parse({ version: "1.0.0", active: true, name: maxName });
  assert.equal(remixStateRef([], undefined), "blob:" + canonicalDigest([]));
  assert.notEqual(remixStateRef([], undefined, state), remixStateRef([], undefined));

  // Generic remix schemas enforce bounds, trimming, operation invariants, and backward-compatible digest.
  assert.equal(ScenePresentationAction.safeParse({ kind: "presentation.scene", notes: "M".repeat(2048), name: maxName }).success, true);
  assert.equal(ScenePresentationAction.safeParse({ kind: "presentation.scene", clear: true }).success, true);
  assert.equal(ScenePresentationAction.safeParse({ kind: "presentation.scene" }).success, false);
  assert.equal(ScenePresentationAction.safeParse({ kind: "presentation.scene", notes: " padded " }).success, false);
  assert.equal(RemixEntityAction.safeParse({ kind: "remix.entity", op: "add", entity_kind: "location", label: "Attic", description: "Dusty beams.", exit_label: "climb up" }).success, true);
  assert.equal(RemixEntityAction.safeParse({ kind: "remix.entity", op: "add", entity_kind: "location", label: "Attic" }).success, false);
  assert.equal(RemixFactAction.safeParse({ kind: "remix.fact", op: "set", field: "clue:door", value: "Requires silver key." }).success, true);
  assert.equal(RemixFactAction.safeParse({ kind: "remix.fact", op: "set", field: "clue", value: "Requires silver key." }).success, false);
  const factJsonSchema = z.toJSONSchema(RemixFactAction);
  assert.ok((factJsonSchema.properties?.field as { pattern?: string }).pattern);
  assert.equal(RemixFactAction.safeParse({ kind: "remix.fact", op: "remove", field: "clue:door", value: "extra" }).success, false);
  assert.equal(RemixNavigateAction.safeParse({ kind: "remix.navigate", transition: "return" }).success, true);
  assert.equal(RemixNavigateAction.safeParse({ kind: "remix.navigate", transition: "enter" }).success, false);
  const remixState = GenericRemixState.parse({ version: "1.0.0", rooms: {}, dynamic_rooms: [], entities: [], facts: [] });
  assert.equal(remixStateRef([], undefined, state, undefined), remixStateRef([], undefined, state));
  assert.notEqual(remixStateRef([], undefined, state, remixState), remixStateRef([], undefined, state));
});

void test("#118 Phase 1 interactive remix schemas enforce bounds, target rules, and v1.0.0 backward compatibility", () => {
  // 1. Existing v1.0.0 GenericRemixState without interactive collections parses with identical digest.
  const legacyState = GenericRemixState.parse({ version: "1.0.0", rooms: {}, dynamic_rooms: [], entities: [], facts: [] });
  const withUndefined = GenericRemixState.parse({
    version: "1.0.0", rooms: {}, dynamic_rooms: [], entities: [], facts: [],
    speech_log: undefined, beliefs: undefined, relationships: undefined, offers: undefined, rules: undefined,
  });
  assert.equal(canonicalDigest(withUndefined), canonicalDigest(legacyState));

  // 2. New interactive state collections validate invariants (distinct actors, witness bounds, strict fields).
  const speech = GenericSpeechRecord.parse({
    id: "speech:1", revision: 3, anchor_id: "remix:shop", speaker_id: "remix:player",
    addressee_id: "remix:barnaby", text: "The bridge is washed out.", witness_ids: ["remix:player", "remix:barnaby"],
    topic: "topic:bridge",
  });
  const belief = GenericBelief.parse({
    id: "belief:1", actor_id: "remix:barnaby", topic: "topic:bridge", summary: "The north bridge is out.",
    source_event_id: "event:speech-1", from_revision: 3, visibility: "owner", confidence: "rumor",
  });
  assert.equal(GenericBelief.safeParse({ ...belief, visibility: undefined }).success, false);
  const rel = GenericRelationship.parse({
    actor_id: "remix:barnaby", target_id: "remix:player", stance: "friendly", updated_at_revision: 3,
  });
  assert.equal(GenericRelationship.safeParse({ ...rel, target_id: "remix:barnaby" }).success, false);
  const offer = GenericOffer.parse({
    id: "offer:1", anchor_id: "remix:shop", giver_id: "remix:barnaby", recipient_id: "remix:player",
    item_id: "remix:lantern", requested_item_id: "remix:coin", description: "Trade lantern for coin",
    status: "open", created_at_revision: 3,
  });
  assert.equal(GenericOffer.safeParse({ ...offer, recipient_id: "remix:barnaby" }).success, false);
  assert.equal(GenericOffer.safeParse({ ...offer, resolved_at_revision: 4 }).success, false); // open offer cannot have resolved_at_revision
  assert.equal(GenericOffer.safeParse({ ...offer, status: "accepted" }).success, false); // resolved offer requires resolved_at_revision
  assert.equal(GenericOffer.safeParse({ ...offer, status: "accepted", resolved_at_revision: 2 }).success, false); // resolved_at_revision < created_at_revision
  assert.equal(GenericOffer.safeParse({ ...offer, status: "accepted", resolved_at_revision: 4 }).success, true);
  const rule = GenericBehaviorRule.parse({
    version: "1.0.0", id: "behavior:shop-rumor", owner_id: "remix:barnaby",
    when: { kind: "speech", topic: "topic:bridge" },
    conditions: [{ kind: "belief.unknown", actor_id: "remix:barnaby", topic: "topic:bridge" }],
    effects: [
      { kind: "belief.record", actor_id: "remix:barnaby", topic: "topic:bridge", summary: "Heard bridge is out." },
      { kind: "relationship.set", actor_id: "remix:barnaby", target_id: "remix:player", stance: "friendly" },
    ],
  });
  const fullState = GenericRemixState.parse({
    ...legacyState, speech_log: [speech], beliefs: [belief], relationships: [rel], offers: [offer], rules: [rule],
  });
  assert.equal(fullState.rules?.length, 1);
  assert.equal(GenericRemixState.safeParse({ ...legacyState, offers: [offer, offer] }).success, false);
  assert.equal(GenericRemixState.safeParse({ ...legacyState, relationships: [rel, rel] }).success, false);
  // Duplicate IDs across active and suspended_checkpoints must also be rejected.
  assert.equal(GenericRemixState.safeParse({
    ...legacyState, speech_log: [speech], suspended_checkpoints: [{ entities: [], facts: [], speech_log: [speech] }],
  }).success, false);
  assert.equal(GenericRemixState.safeParse({
    ...legacyState, beliefs: [belief], suspended_checkpoints: [{ entities: [], facts: [], beliefs: [belief] }],
  }).success, false);
  assert.equal(GenericRemixState.safeParse({
    ...legacyState, relationships: [rel], suspended_checkpoints: [{ entities: [], facts: [], relationships: [rel] }],
  }).success, false);
  assert.equal(GenericRemixState.safeParse({
    ...legacyState, offers: [offer], suspended_checkpoints: [{ entities: [], facts: [], offers: [offer] }],
  }).success, false);
  assert.equal(GenericRemixState.safeParse({
    ...legacyState, rules: [rule], suspended_checkpoints: [{ entities: [], facts: [], rules: [rule] }],
  }).success, false);

  // 3. Dedicated remix.interact & remix.rule action schemas + target_id/target_query exclusivity & native ID handling.
  const examineByQuery = RemixInteractAction.parse({ kind: "remix.interact", verb: "examine", target_query: "brass lantern" });
  assert.equal(isGenericRemixAction(examineByQuery), true);
  assert.equal(isGenericRemixEditorAction(examineByQuery), false);
  assert.equal(RemixInteractAction.safeParse({ kind: "remix.interact", verb: "examine" }).success, false);
  assert.equal(RemixInteractAction.safeParse({
    kind: "remix.interact", verb: "examine", target_id: "remix:lantern", target_query: "lantern",
  }).success, false); // target_id and target_query are mutually exclusive
  assert.equal(RemixInteractAction.safeParse({
    kind: "remix.interact", verb: "use", target_id: "native:object:42",
  }).success, true); // Accepted by schema so engine fails closed with CAPABILITY_MISSING.
  assert.equal(RemixInteractAction.safeParse({
    kind: "remix.interact", verb: "give", item_query: "coin", recipient_query: "Barnaby",
  }).success, true);
  assert.equal(RemixInteractAction.safeParse({
    kind: "remix.interact", verb: "give", item_query: "coin",
  }).success, false);
  assert.equal(RemixInteractAction.safeParse({
    kind: "remix.interact", verb: "talk", target_id: "remix:barnaby", text: "Hello!",
    proposed_effects: [{ kind: "fact.set", subject_id: "remix:barnaby", field: "mood:greeting", value: "welcoming" }],
  }).success, true);
  assert.equal(RemixInteractAction.safeParse({
    kind: "remix.interact", verb: "talk", target_id: "remix:barnaby", text: "Hello!",
    proposed_effects: [{ kind: "fact.set", subject_id: "native:room:1", field: "mood:greeting", value: "bad" }],
  }).success, false); // proposed_effects strictly forbid native:* subject_id.
  assert.equal(RemixInteractAction.safeParse({ kind: "remix.interact", verb: "offer.accept", offer_id: "offer:1" }).success, true);
  assert.equal(RemixInteractAction.safeParse({ kind: "remix.interact", verb: "feature", feature: "pull lever" }).success, true);
  assert.equal(RemixInteractAction.safeParse({
    kind: "remix.interact", verb: "feature", feature: "pull lever", target_id: "remix:shop", target_query: "shop",
  }).success, false);

  const installRule = RemixRuleAction.parse({ kind: "remix.rule", op: "install", rule });
  assert.equal(isGenericRemixEditorAction(installRule), true);
  assert.equal(RemixRuleAction.safeParse({ kind: "remix.rule", op: "remove", rule_id: "behavior:shop-rumor" }).success, true);
  assert.equal(RemixRuleAction.safeParse({ kind: "remix.rule", op: "install", rule_id: "behavior:shop-rumor" }).success, false);

  // 4. GenericRemixContext separates player-visible beliefs from owner-only beliefs; GenericPlayRemixContext excludes owner secrets.
  const playerBelief = GenericBelief.parse({ ...belief, id: "belief:player-1", visibility: "player" });
  const baseCtx = {
    location_scope: "overlay_room" as const, anchor_id: "remix:shop", persists_on_revisit: true,
    room_entities: [{ id: "remix:barnaby", kind: "character" as const, label: "Barnaby" }],
    remix_inventory: [], room_facts: [],
    pending_offers: [offer], recent_speech: [speech], visible_beliefs: [playerBelief], relationships: [rel],
    available_interactions: [{ entity_id: "remix:barnaby", label: "Barnaby", kind: "character" as const, verbs: ["examine" as const, "talk" as const, "give" as const] }],
  };
  const playCtx = GenericPlayRemixContext.parse(baseCtx);
  assert.equal(playCtx.available_interactions?.[0]?.verbs.includes("talk"), true);
  assert.equal(GenericRemixContext.safeParse({ ...baseCtx, visible_beliefs: [belief] }).success, false);
  assert.equal(GenericPlayRemixContext.safeParse({ ...baseCtx, owner_beliefs: [belief] }).success, false);
  const editorCtx = GenericRemixContext.parse({ ...baseCtx, owner_beliefs: [belief] });
  assert.equal(editorCtx.owner_beliefs?.length, 1);
  assert.equal(GenericRemixContext.safeParse({ ...baseCtx, owner_beliefs: [playerBelief] }).success, false);
  assert.equal(DurableReceipt.shape.generic_remix.unwrap().shape.semantics.safeParse("interactive-v1").success, true);
});
