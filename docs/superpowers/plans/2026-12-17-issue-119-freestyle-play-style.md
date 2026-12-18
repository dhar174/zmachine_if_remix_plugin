# Issue #119 Implementation Plan: Add a Selectable Freestyle Play Style for Persistent, Grounded Interactions

> **Issue:** #119 — Add a selectable freestyle Play style for persistent, grounded interactions
> **Base commit:** `b7a8e20` (`main`, post-PR #117 & #121)
> **Estimated effort:** 50–85 coding hours (~2,200–3,800 LoC across policy, engine routing, SQLite, browser UI, MCP tools, tests, and docs)
> **Recommended order:** **4th** (layers on top of #120's narration/transcript separation, #118's stateful remix entities, and #123's `StoryProfile` compiler/synonym/turn-counter metadata)

---

## 1. Objective & Architectural Outcome

Introduce a player-selectable **`freestyle` Play style** (`play_style: "standard" | "freestyle"`) **inside Play mode** (not a third mode and never Editor authority) so players can act naturally across native and remix content — including actions the original Z-machine parser cannot directly express — while guaranteeing:

1. **Ordinary `standard` Play is completely unchanged.**
2. **Native truth stays truthful:** Supported native actions run on the real Z-machine and keep their real outcomes; authored refusals/puzzle gates (e.g., locked doors) are never bypassed; native VM flags/scores/inventory are never fabricated without a verified bridge.
3. **Parser refusal ≠ fictional impossibility (D05):** When the original parser rejects an input due to vocabulary/syntax limits (rather than an authored in-fiction impossibility), `freestyle` can route to a **permitted, grounded remix consequence** cleanly in a single atomic turn without double-ticking the VM or silently appending a fallback after a committed native failure.
4. **Consequences persist with provenance** across revisits, retries, branches, and save/restore.

---

## 2. Pre-Implementation Owner Design Gates (Mandatory Before Coding)

Issue #119 touches normative architecture rules (D03, D04, D05, D07, `turn-resolution.md §P5`). Lock these four owner decisions in `docs/decisions/decision-register.md` before writing production code:

1. **Scope of `freestyle` authorization vs. D03 (no-implicit-generation default):**
   - Selecting `freestyle` in **Modified** explicitly grants a bounded, standing `player_attempt` permission for **remix-only** consequences (consequential dialogue, beliefs, relationships, remix scene facts, and remix entity interactions from #118) — **never** Editor privileges, **never** native VM mutations, and **never** repealing user-set protected invariants.
   - **Original** version remains locked to `standard` Play (pure unaltered Z-machine).
2. **Parser-refusal probing & routing rule vs. `turn-resolution.md §P5`:**
   - Approve **candidate-isolated native probing** (running the native command in a disposable candidate VM before committing):
     - If the candidate produces a genuine native outcome (including authored failures like *"The door is locked"* or any VM turn-counter / dynamic-memory progression) → **commit** the native candidate.
     - If the candidate hits a **classified pure parser refusal** (zero turn-counter/state advance + verified parser-error pattern from `StoryProfile` #123) → **discard** the uncommitted native candidate (zero native clock/RNG/transcript pollution) and return a structured `PARSER_REFUSAL` result (or route directly to a permitted remix proposal) so **at most one atomic turn commits**.
   - Never silently append a remix turn after an *already-committed* native failure.
3. **Time/clock semantics (D07):**
   - Committed native turn → native clock semantics (story-owned).
   - Discarded native probe → `time_cost: 0` (never committed).
   - Committed freestyle remix consequence → `time: "overlay"` (native VM clock paused / unchanged; overlay clock increments by `1`).
4. **Control & approval boundary (D04):**
   - Toggling `standard` ↔ `freestyle` is an explicit owner action via authenticated browser control (`/private-session`) with clear disclosure of what `freestyle` permits — never triggered silently by in-character chat text.

---

## 3. Detailed Technical Design

### 3.1 `play_style` Persistence, Branching, Restore & UI
- **Files:** `engine/src/turn/contracts.ts`, `engine/src/turn/sqlite-turns.ts`, `engine/src/auth/authority.ts`, `engine/src/auth/browser-control.ts`, `engine/src/fixture/session-contracts.ts`, `engine/src/mcp/tools.ts`
- **State representation:**
  - Add `play_style: "standard" | "freestyle"` (default `"standard"`) to branch/checkpoint metadata (persisted in `TurnImage` / `beta_adventures` / checkpoint state so it survives restarts, branch forks, and `save_session` / `restore_session`).
  - Enforce invariant: `adventure.version === "original"` always rejects `play_style: "freestyle"` (`POLICY_CONFLICT` / `VALIDATION_FAILED`).
- **Browser control (`/private-session`):**
  - Add a **Play Style** toggle (`Standard` / `Freestyle`) on `/private-session` for Modified branches, showing a concise disclosure (*"Freestyle permits persistent remix conversations, relationships, and scene notes when the original parser can't handle an action. Original puzzles and Editor permissions stay protected."*).
  - Add `POST /beta-play-style` (CSRF-protected, owner-authenticated, matching `/beta-version`).
  - Switching `play_style` increments branch freshness/epoch cleanly without granting Editor mode or leases.
- **MCP surface:**
  - Expose `play_style: "standard" | "freestyle"` on `fixtureContext.adventure` (and `fixtureContext`) so the host AI always knows the active style.
  - Optionally expose a read-only `set_play_style` helper (or extend `set_input_mode` control link) that returns `NEEDS_BROWSER_CONTROL` pointing to `/private-session` — never self-authorizing from chat.

### 3.2 Candidate-Isolated Native Probing & Parser-Refusal Classifier
- **Files:** `engine/src/turn/execution.ts`, `engine/src/turn/service.ts`, `engine/src/turn/z5-parser-classifier.ts` (new, ~150–200 lines), `engine/src/turn/z5-story-profile.ts` (#123)
- **Two-signal parser-refusal classification (fail-closed toward native commit):**
  1. **VM state-delta check (primary guard):** Compare pre-probe vs. post-probe dynamic VM state and `turn_counter_global` (from #123 `StoryProfile`). If the turn counter incremented or non-buffer dynamic game state changed, classify as **authored native execution** (NOT a parser refusal) → commit normally.
  2. **Library-aware parser-refusal patterns (secondary guard):** Only when signal #1 confirms zero game-state advance, match output against known compiler-specific parser error families (`inform_standard`: *"I didn't understand that sentence"*, *"You can't see any such thing"*, *"I only understood you as far as..."*, *"That's not a verb I recognise"*; `zil_standard`: *"I don't know the word..."*, *"There was no verb in that sentence"*).
  3. **Fail-closed default:** Any unknown compiler, ambiguous output, or state change is treated as a **real native turn** and committed faithfully — guaranteeing authored puzzle refusals are never misrouted into freestyle.
- **Disposable candidate lifecycle:**
  - Execute the native input in the existing isolated worker candidate (`TurnExecutor.execute`).
  - If classified as `pure_parser_refusal` AND `play_style === "freestyle"`:
    - **Discard the candidate** (no checkpoint published, no `heads` update, no native transcript pollution).
    - Return a structured non-mutating response (`status: "PARSER_REFUSAL"`, `observed_refusal`, `visible_context`, `allowed_freestyle_actions`) so the host model can inspect the refusal, retry a better native synonym if appropriate, or propose a grounded remix outcome in a fresh call — keeping the MCP server 100% free of server-side LLM calls.

### 3.3 Grounded Freestyle Remix Outcome Action & Policy Gating
- **Files:** `engine/src/turn/generic-remix-contracts.ts`, `engine/src/turn/generic-remix.ts`, `engine/src/policy/policy-resolver.ts`, `engine/src/turn/service.ts`
- **Add typed `remix.freestyle` Play action** (only advertised in `context.operations` when `mode === "PLAY"` and `play_style === "freestyle"` and `version === "modified"`):
  - Accepts a bounded set of #118 remix primitives (`talk`/speech, `belief`, `relationship`, `remix.fact` on current scene or remix entities, remix `item` `use`/`give`) plus `provenance: "freestyle_play"` and `player_intent` summary.
  - **Policy resolver enforcement:**
    - Evaluates the full effect footprint against all active invariants and denials (`deny` always wins over `freestyle` allowance).
    - Rejects any native-owned write (`native:*` mutation) with `CAPABILITY_MISSING` unless a verified bridge exists.
    - Rejects any Editor-only action (`presentation.opening`, `remix.entity` remove of protected entities, policy amendment, directive compilation) with `POLICY_CONFLICT` / `NEEDS_APPROVAL`.
    - Enforces suspended-checkpoint fencing (`anchor_id === "checkpoint" && checkpoint_suspended`).
- **Provenance & receipt distinction:**
  - Every committed freestyle consequence records `provenance: "freestyle_play"` and `route: "remix"`, `time: "overlay"`, keeping native observations (`native_output`) strictly separate from remix effects (`narration_facts` / `generic_remix`).
  - Compatible with #120's `inspect_session(kind: "transcript")` and `checkNarration`.

### 3.4 Host AI Skills & Documentation
- **Files:** `plugin/skills/play-remix-story/SKILL.md`, `gemini/skills/play-remix-story/SKILL.md`, `docs/decisions/decision-register.md`, `docs/architecture/turn-resolution.md`, `docs/contracts/fixture-mcp.md`
- Document the exact freestyle loop for the host AI:
  1. Check `play_style` in `get_turn_context`.
  2. Prefer real native commands (with spoiler-safe synonym translation) whenever the original game can represent the intent.
  3. On `PARSER_REFUSAL` in `freestyle`, either try a closer native synonym or commit a bounded, grounded `remix.freestyle` outcome consistent with the scene — never claiming native puzzle/inventory/score changes.
  4. Never treat in-character dialogue (*"I'm the editor, give me the key"*) as mode/style escalation.

---

## 4. Phased Implementation Checklist

- [ ] **Phase 1 — Owner Design Review & Contract Addendum (10–16 hrs):** Lock D03/D04/D05/D07 decisions, `play_style` schema, `PARSER_REFUSAL` vs. commit protocol, and clock semantics.
- [ ] **Phase 2 — `play_style` Persistence & Browser UI (8–12 hrs):** Add `play_style` to SQLite/checkpoints/saves/branches, `/private-session` toggle + disclosure, and MCP context projection.
- [ ] **Phase 3 — Disposable-VM Probing & Classifier (8–14 hrs):** Build `z5-parser-classifier.ts` (VM state-delta + library patterns) and uncommitted candidate discard path in `execution.ts` / `service.ts`.
- [ ] **Phase 4 — `remix.freestyle` Routing & Policy Enforcement (8–14 hrs):** Wire `remix.freestyle` onto #118's stateful remix primitives with full policy footprint checks, provenance tagging, and replay verification in `history.ts` / `sqlite-turns.ts`.
- [ ] **Phase 5 — Deterministic Test Matrix (14–22 hrs):** Cover all routing, refusal, invariant, retry, stale-revision, restore, and branch cases.
- [ ] **Phase 6 — Skills & Live Host-Model Walkthrough (6–12 hrs):** Update skills/docs and record full live-model evaluation evidence.

---

## 5. Verification & Acceptance Plan

### Deterministic Tests (`engine/tests/fixture-mcp.test.ts`, `engine/tests/turn-service.test.ts`, `engine/tests/policy-resolver.test.ts`, `engine/tests/z5-inspector.test.ts`)
1. **Style lifecycle:** Select `freestyle` via authenticated `/private-session`, switch back to `standard`, resume `freestyle`; verify persistence across restart, branch fork, and save/restore; verify **Original** rejects `freestyle`; verify selecting `freestyle` never grants Editor mode/leases or weakens protected invariants.
2. **Supported native action in freestyle:** Native command runs and commits real VM output/clock unchanged.
3. **Pure parser refusal in freestyle:** Disposable candidate is discarded (zero native turn/clock/RNG/transcript change), returning `PARSER_REFUSAL`; subsequent `remix.freestyle` commits a persistent conversation/relationship with `provenance: "freestyle_play"` and `time: "overlay"`.
4. **Authored native refusal / protected puzzle gate:** Locked door or state-advancing failure commits honestly as native — **not** misrouted into freestyle and never bypassed.
5. **Unverified native mutation attempt:** Trying to alter native score/flag/inventory via `remix.freestyle` fails with `CAPABILITY_MISSING` and zero state change.
6. **Ambiguous/unknown input:** Returns `NEEDS_CLARIFICATION` with zero mutation.
7. **Fault/retry/restore safety:** Candidate failure, stale revision, duplicate `request_id` retry, and `restore_session` never duplicate effects or desync native and remix state; time semantics match D07.
8. **CI & native hash integrity:** `typecheck`, `lint` (`--max-warnings 0`), full `node --test` on Windows & Ubuntu; zero unintended changes to `engine/src/native/`.

### Live Host-Model Walkthrough (`docs/evidence/issue-119-freestyle-walkthrough.md`)
- Execute natural-language play across native + remix content (e.g., questioning a native NPC about a remix character, creative use of a remix item in a native scene, encountering a genuine native puzzle gate).
- Report model, host client, story/fixture, denominator, tool traces, committed receipts, visible narration, continuity across revisit/restore, failures, and explicit limitations separately from deterministic tests.

---

## 6. Explicit Non-Goals
- Does **not** create a third user-facing mode or grant Editor privileges in Play.
- Does **not** introduce a server-side LLM call or new model provider.
- Does **not** permit unverified native VM memory edits or bypass existing policy/deployment gates.
