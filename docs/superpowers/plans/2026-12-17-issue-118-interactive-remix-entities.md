# Issue #118 Implementation Plan: Make Remix Objects, Characters, and Locations Meaningfully Interactive

> **Issue:** #118 — Make remix objects, characters, and locations meaningfully interactive
> **Base commit:** `b7a8e20` (`main`, post-PR #117 & #121)
> **Estimated effort:** 40–65 coding hours (~1,800–3,200 LoC across engine, contracts, persistence, tests, and skills)
> **Recommended order:** **2nd** (after #120's transcript/narration baseline; builds the stateful remix substrate that #119 relies on)

---

## 1. Objective & Architectural Outcome

Upgrade remix items, characters, and locations in Generic Z5 Edit Anywhere (and any remix session) from mostly static props into **first-class, stateful, interactive world entities** whose consequences commit atomically as durable world events and survive revisits, save/restore, and fresh chat/model reattachment:

- **Objects (`item`):** `examine`, `take`, `drop`, `use`, `give` (to a remix NPC or place), plus bounded state properties (e.g., `lit`, `open`, `locked`, `charges`, custom facts) that persist on revisit and restore.
- **Characters (`character`):** Consequential `talk` / `speech` (with witness-scoped propagation), persistent `beliefs` / `memories` / `relationships`, and `offer` creation + acceptance (including remix item transfer between player and NPC).
- **Locations (`location`):** Interactive location features/fixtures (stateful facts/toggles, discoverable clues/items, navigable nested connections) that remain consistent when leaving and returning.

---

## 2. Current-State Gaps (Grounded in `b7a8e20`)

The repository currently has **two separate remix layers**:

1. **`engine/src/world/`** (`model.ts`, `operations.ts`, `projection.ts`, `rule-contracts.ts`, `rule-state.ts` — ~1,200 lines, built in #23/#24):
   - Already implements `speech.record`, `observation.record`, `belief.update`, `offer.accept`, `inventory.transfer`, `rule.install`, witness-scoped listeners (`listenersAt`), and bounded declarative rule cascades (max 32 effects, acyclic).
   - **Limitation:** Only wired to the hardcoded seeded fixture profiles (`synthetic-rules` and the canonical Z5 `pedestalRegion` bridge).
2. **`engine/src/turn/generic-remix.ts`** (768 lines, built in #117):
   - Handles arbitrary uploaded `.z5` stories with dynamic room anchors (`native:<sha>:room:<N>`), `checkpoint` fallback, `checkpoint_suspended` fencing, and nested overlay rooms (`remix:*`).
   - **Limitation:** `remix.navigate` only mutates state for `enter`, `move`, `return`, `take`, and `drop`. Its `interact` transition is a **no-op** (`nextState: before.generic_remix`, `outcome: "unresolved"`). There is no `examine`, `use`, `give`, `talk`/speech log, witness-scoped belief/knowledge store, relationship tracking, or offer/rule evaluation.

---

## 3. Core Architectural Decisions (Locked by Owner — 2026-12-18)

1. **Architecture — Option A (Locked):** Extend `GenericRemixState` in `generic-remix.ts` with shared world-semantics primitives (extracting reusable pure witness/belief/offer/rule helpers from `engine/src/world/`), keeping `snapshot.world` untouched for the hash-pinned seeded qualification fixtures and preserving dynamic Z5 room anchors, `checkpoint` fallback, and `checkpoint_suspended` fencing.
2. **Action surface — Dedicated `remix.interact` (Locked):** Introduce a dedicated `remix.interact` discriminated union (`examine`, `use`, `give`, `talk`, `offer.accept`, `offer.decline`, `feature`) and `remix.rule` (Editor rule authoring) rather than overloading `remix.navigate` (which remains scoped to movement/`take`/`drop` plus legacy `interact` compatibility).
3. **Play-mode effect authority — Hybrid (Locked, aligned with D18):** Pre-authored Edit-mode declarative `rules` fire deterministically *and* Play-mode `remix.interact` (`use`, `give`, `talk`, `feature`) may carry bounded, policy-checked, strictly remix-only `proposed_effects` (`fact.set`/`remove`, `belief.record`, `relationship.set`, `offer.create`, `item.reveal`). Every effect is validated over the full footprint and committed as durable world state before D18 narration, so uncommitted prose is never state.
4. **Target resolution — `target_id` or `target_query` (Locked):** Target-bearing `remix.interact` verbs accept either an exact ID (`target_id`) or a scene/inventory label query (`target_query`), with deterministic engine-side resolution returning `NEEDS_CLARIFICATION` (and candidate IDs) on ambiguity and zero world mutation. Passing a `native:` ID on a mutating remix action fails closed with `CAPABILITY_MISSING`.
5. **Live walkthrough targets (Locked):** **ChatGPT** and **Gemini** first for `docs/evidence/issue-118-interactive-walkthrough.md`, with local models (e.g., **LM Studio**) planned next and explicitly listed as upcoming/untested in the initial #118 evidence.

---

## 4. Detailed Technical Design

### 4.1 Extended Generic Remix State & Action Contracts
- **Files:** `engine/src/turn/generic-remix-contracts.ts`, `engine/src/fixture/session-contracts.ts`
- **State extensions in `GenericRemixState` (backward-compatible optional fields so existing v1.0.0 checkpoints/saves replay cleanly):**
  - `speech_log?: GenericSpeechRecord[]` (bounded, e.g., max 256): `{ id, revision, anchor_id, speaker_id, addressee_id?, text, witness_ids, topic? }`.
  - `beliefs?: GenericBelief[]` (max 256): `{ id, actor_id, topic, summary, source_event_id, from_revision, confidence? }`.
  - `relationships?: GenericRelationship[]` (max 128): `{ actor_id, target_id, stance, note?, updated_at_revision }`.
  - `offers?: GenericOffer[]` (max 64): `{ id, giver_id, recipient_id, item_id?, description, status: "open" | "accepted" | "declined" | "withdrawn", created_at_revision, resolved_at_revision? }`.
  - `rules?: GenericBehaviorRule[]` (max 32): bounded declarative triggers (reusing `RuleDefinition` / `RuleStep` semantics from `engine/src/world/rule-contracts.ts` — no executable code, acyclic, max 32 derived effects per turn).
  - Update `SuspendedCheckpointArchive` to also archive checkpoint-scoped `speech_log`, `beliefs`, `relationships`, and `offers` cleanly when a suspended checkpoint is archived on a new edit.
- **Typed Play interaction actions (`RemixInteractAction` or expanded `RemixNavigateAction`):**
  - `examine`: target item, character, or current overlay location/feature → reads and projects visible description, state facts, and discoverable details (no unintended mutation unless a declarative rule triggers).
  - `take` / `drop` (existing) + `give`: transfer a carried remix item from `remix:player` to an in-scene remix character (recording provenance and optionally triggering a character reaction/belief/offer rule).
  - `use`: act on a carried or in-scene remix item (optionally `with_target_id`: another remix item, character, or overlay location) → applies declared remix state fact changes / bounded rule effects; rejects native targets without a verified bridge (`CAPABILITY_MISSING`).
  - `talk`: player speaks to an in-scene remix character (`target_id`, `text`, optional `topic`, optional `proposed_effects` bounded to permitted remix speech/belief/relationship/offer updates) → records verbatim speech, computes **justified witnesses** (only `remix:player` + remix characters located at the exact same `anchor_id`), updates attributed beliefs/relationships, and optionally opens a remix `offer`.
  - `offer.accept` / `offer.decline`: resolves an open remix offer in the current scene (atomically transferring offered remix item and updating offer status/facts).
  - `feature`: interact with a declared feature/state on the current overlay location (updating location remix facts, toggling state, or revealing a gated remix exit/item within remix ownership).

### 4.2 Policy, Ownership, Witness Scoping & Failure Semantics
- **Files:** `engine/src/turn/generic-remix.ts`, `engine/src/policy/policy-resolver.ts`, `engine/src/turn/service.ts`
- **Full effect-footprint policy check:** Every state mutation (item transfer, fact write, belief/relationship update, offer creation/acceptance, derived rule effect) is enumerated into the `EffectPlan` footprint and checked against active permissions and protected invariants *before* commit.
- **Strict ownership boundary:**
  - Any target with a `native:` ID on a mutating action (`use`, `give`, `talk` with native state effect) fails closed with `CAPABILITY_MISSING` unless a verified bridge capability explicitly declares coverage.
  - Suspended-checkpoint fence (`anchor_id === "checkpoint" && base.checkpoint_suspended`) blocks **all** checkpoint-anchored `examine`/`take`/`drop`/`give`/`use`/`talk`/`offer`/`feature` actions (carried-item `examine`/`use` on `remix:player` remains allowed if self-contained).
- **Witness-scoped knowledge (D17):**
  - Speech and observations at `anchor_id` propagate *only* to `remix:player` and remix characters whose `location_id === anchor_id`. Characters in other rooms (`other_anchor !== anchor_id`) never receive beliefs or memories from unwitnessed speech.
- **Ambiguity & stale/idempotent handling:**
  - Duplicate or unresolved target references return `NEEDS_CLARIFICATION` with candidate IDs/labels (zero world mutation).
  - Stale `expected_revision` returns `STALE_REVISION` (`retry: "refresh"`).
  - Identical `request_id` retries return the exact saved `DurableReceipt` without duplicating transfers, speech records, or offers.

### 4.3 Context Projection, Receipts & Replay Verification
- **Files:** `engine/src/turn/generic-remix.ts`, `engine/src/world/history.ts`, `engine/src/turn/sqlite-turns.ts`, `engine/src/fixture/narration.ts`
- **Discoverability in `GenericRemixContext` (`projectGenericRemixContext`):**
  - Project `room_entities` with their player-visible state facts, `pending_offers` (for the current scene), recent scene-relevant `memories`/`speech` (witness-filtered), `relationships` for present characters, and `available_interactions` hints so the host AI can discover supported actions naturally without guessing.
- **Receipts (`receiptView`):**
  - Emit structured committed event IDs, `narration_facts`, `behavior_steps` (if declarative rules fired), and grounded claims so #120's narration verification works out of the box.
- **Replay & consistency (`history.ts` + `sqlite-turns.ts`):**
  - Bump `DurableReceipt.generic_remix.semantics` (e.g., `"archive-v3"` or `"interactive-v1"`) so legacy commits replay under their original semantics while new interactive commits verify exact event/state replay consistency.
  - Ensure `save_session` / `restore_session` and branch forks preserve all new `GenericRemixState` collections atomically.

### 4.4 Host AI Skills & MCP Tool Surface
- **Files:** `engine/src/mcp/tools.ts`, `plugin/skills/play-remix-story/SKILL.md`, `gemini/skills/play-remix-story/SKILL.md`, `plugin/skills/edit-remix-world/SKILL.md`, `gemini/skills/edit-remix-world/SKILL.md`
- Extend `adventurePlayAction` (for `play_adventure_turn`) and `preparedAction`/`requestAction` (for `prepare_turn`/`commit_turn`) with the new typed remix interaction actions.
- Update Play and Edit skills to explain how to author interactive remix characters/items/locations and invoke `examine`, `use`, `give`, `talk`, `offer.accept`, and `feature` naturally during Play.

---

## 5. Phased Implementation Checklist

- [ ] **Phase 1 — Schema & Contract Design (6–10 hrs):** Finalize `GenericRemixState` extensions, typed interaction actions, witness/offer/rule schemas, and `semantics` versioning.
- [ ] **Phase 2 — Core Engine Transitions (12–18 hrs):** Implement `examine`, `give`, `use`, `talk`, `offer.accept`/`decline`, `feature`, witness scoping, and bounded rule evaluation in `generic-remix.ts` + shared helpers.
- [ ] **Phase 3 — Policy, Replay, Persistence & Projection (6–10 hrs):** Wire full footprint policy checks in `service.ts`/`policy-resolver.ts`, replay consistency in `history.ts`/`sqlite-turns.ts`, and discoverable context/receipt projections.
- [ ] **Phase 4 — Deterministic Test Suite (12–18 hrs):** Add comprehensive unit tests (`z5-inspector.test.ts`, `world.test.ts`) and end-to-end MCP tests (`fixture-mcp.test.ts`).
- [ ] **Phase 5 — Skills & Live Host-Model Walkthrough (6–11 hrs):** Update skills/references; execute and document live walkthrough across object, shopkeeper dialogue/offer, and location scenarios.

---

## 6. Verification & Acceptance Plan

### Deterministic Scenarios (Required by Acceptance Criteria)
1. **Object lifecycle:** `examine` → `take` → `use` (mutating remix state) → `give` / `drop`; verify state on revisit, after `save_session` + `restore_session`, and on fresh context read (simulating new chat/model).
2. **Character/dialogue lifecycle:** `talk` to a remix shopkeeper about a rumor → belief + relationship updated → open `offer` → `offer.accept` transfers remix item; verify offscreen remix NPC in another room did **not** learn the rumor (witness isolation); verify persistence on revisit and restore.
3. **Location lifecycle:** `enter` remix overlay room → interact with location `feature` (mutating location state/clue) → `return` to native room → native turns → revisit overlay room + restore save; verify feature changes and connections persist.
4. **Failure & boundary matrix:**
   - Denied by policy invariant → `POLICY_CONFLICT`, zero state change.
   - Ambiguous target → `NEEDS_CLARIFICATION`, zero state change.
   - Stale revision → `STALE_REVISION`, zero state change.
   - Duplicate `request_id` retry → returns exact original receipt, no duplicate item transfer/speech/offer.
   - Attempt to mutate native-owned entity or protected puzzle state via remix action → `CAPABILITY_MISSING`, native VM untouched.
   - Suspended checkpoint access → `CAPABILITY_MISSING`.
5. **CI & native hash integrity:** `typecheck`, `lint` (`--max-warnings 0`), full `node --test` on Windows & Ubuntu; zero diff in `engine/src/native/`.

### Live Host-Model Walkthrough (`docs/evidence/issue-118-interactive-walkthrough.md`)
- Document host client, model, fixture/Z5 story, tool traces, committed receipts, and natural-language follow-up across all three illustrative experiences; explicitly list unsupported interactions and untested clients.

---

## 7. Explicit Non-Goals
- Does **not** build an autonomous offscreen social simulator (D16 remains later).
- Does **not** permit arbitrary generated code or unverified native VM edits.
- Does **not** authorize deployment or relax existing Editor approval boundaries.
