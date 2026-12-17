# Issue #120 Implementation Plan: Guide AI Input Handling and Immersive Narration While Preserving the Exact Native Transcript

> **Issue:** #120 — Guide AI input handling and immersive narration while preserving the exact native transcript
> **Base commit:** `b7a8e20` (`main`, post-PR #117 & #121)
> **Estimated effort:** 18–32 coding hours (~600–1,100 LoC across engine, tests, skills, and docs)
> **Recommended order:** **1st** (establishes the ordered native transcript and receipt-grounded narration baseline used to evaluate #118, #123, and #119)

---

## 1. Objective & Architectural Outcome

Use faithful native output in Original and **seamless blended narration** by default in Modified (integrating committed native events and active remix scene/entity/fact content in one coherent adventure voice), while guaranteeing that:

1. **Exact verbatim native output** is preserved untouched in durable storage and remains separately retrievable in strict `(generation_id, revision, sequence)` order across turns, multi-output responses, and save/restore boundaries.
2. **Generated prose never becomes world state** and never asserts unsupported outcomes, invented facts, or unearned puzzle spoilers.
3. **Host AI skills and tool contracts** give crisp, consistent direction for natural-language input translation, ambiguity clarification, refusal/error narration, and transcript retrieval—while honestly documenting host-model limits.

---

## 2. Current-State Gaps (Grounded in `b7a8e20`)

| Area | Current State | Gap for #120 |
| --- | --- | --- |
| **Transcript retrieval** (`engine/src/fixture/read-contracts.ts`, `engine/src/turn/sqlite-turns.ts`) | `inspectionQuery` only has `history` (capped at `contextLimits.recent = 10` receipts) and single-receipt `receipt`. `fixtureContext.native_latest` holds at most 2 strings. | No dedicated, paginated/bounded **ordered native transcript** query across turns and restores, and no clean separation of verbatim native text vs. remix events vs. errors vs. opening output. |
| **Narration verification** (`engine/src/fixture/narration.ts`, 60 lines) | `groundedReceipt` / `checkNarration` only checks `WorldNote` claims from the seeded fixture (`snapshot.world`) + `outcome`. | Does not cover `generic_remix` events/facts, `opening_presentation`, or structured refusal/error/unresolved states (`generic` native turns have `in_fiction_result: "unresolved"`). |
| **Skill & contract guidance** (`plugin/skills/play-remix-story/SKILL.md`, `gemini/skills/play-remix-story/SKILL.md`, `docs/decisions/decision-register.md` D18) | `play-remix-story/SKILL.md` line 8 states *"Preserve the story's prose, dialogue, clues, and parser refusals verbatim in readable paragraphs or quotations."* | Conflicts with the #120 desired default of seamless rewritten narration + separately retrievable exact transcript. Needs explicit D18 contract reconciliation and synchronized updates across `plugin/skills/` and `gemini/skills/`. |
| **Browser UI transcript view** (`engine/src/auth/browser-control.ts`) | `/private-session` shows latest turn state and save/load controls, not a dedicated ordered native transcript view. | Adding an optional read-only transcript section/endpoint on `/private-session` gives players direct, model-independent access to exact native output. |

---

## 3. Pre-Implementation Decisions (Lock Before Coding)

1. **D18 contract addendum (owner approved 2026-12-17):** Original presents exact output with separate host notes; Modified defaults to a fidelity-checked blend with an optional, default-off original-output section. See the decision register for precedence, fallbacks, preference scope, and fidelity limits.
2. **Intended live-evaluation host(s):** Name the exact host client(s) (e.g., ChatGPT web, Gemini web/desktop) for the required live-model walkthrough so supported vs. unverified clients are recorded explicitly.
3. **Transcript spoiler/privacy boundaries:** Confirm that transcript retrieval returns only **committed, player-visible native outputs** on the active branch lineage (never uncommitted speculative candidates, never hidden Editor inspection outputs, never cross-branch or other-owner data).

---

## 4. Detailed Technical Design

### 4.1 Ordered Native Transcript Contract & Query
- **Files:** `engine/src/fixture/read-contracts.ts`, `engine/src/turn/sqlite-turns.ts`, `engine/src/turn/service.ts`, `engine/src/mcp/tools.ts`
- **Add `transcript` variant to `inspectionQuery`** in `read-contracts.ts`:
  ```ts
  z.strictObject({
    kind: z.literal("transcript"),
    from_revision: z.int().nonnegative().optional(),
    limit: z.int().min(1).max(64).optional(),
    include_opening: z.boolean().optional(),
  })
  ```
- **Define `TranscriptEntry` and `NativeTranscript` schemas** in `read-contracts.ts`:
  - Each entry captures: `revision`, `generation_id`, `request_id` (nullable for opening), `input` (player's submitted command/key, verbatim), `native_output` (`string[]`, verbatim), `status` (`"opening" | "native" | "remix_only" | "restored"`), `remix_events` (compact summary IDs/kinds, kept strictly separate from `native_output`), and `warnings` / `error_note` if applicable.
  - Top-level `NativeTranscript` includes `entries`, `truncated: boolean`, `next_from_revision: number | null`, `total_native_turns: number`, `lineage_head: publicHead`.
- **Lineage-aware SQLite query** in `sqlite-turns.ts`:
  - Reuse the existing recursive `checkpoint_links` ancestry CTE (`lineage`) so transcript retrieval follows the **active branch lineage across restores** in chronological order (oldest → newest, or sliced from `from_revision`), never leaking abandoned branches or discarded candidates.
  - Include the opening output from `nativePayload.opening` when `include_opening !== false` and `from_revision` is `0` or omitted.
  - Keep strict byte/entry caps (`limit <= 64`, reuse `contextLimits.bytes` guard or explicit `32 KiB` transcript cap) so huge sessions paginate cleanly without blowing host context windows.
- **Browser endpoint (optional but high value)** in `engine/src/auth/browser-control.ts`:
  - Add a read-only `GET /private-session/transcript?session_id=...&branch_id=...` (authenticated via existing session cookie, owner-scoped) rendering the exact verbatim native transcript in `<pre>` / accessible `<ol>` markup, linked from `/private-session`.

### 4.2 Receipt-Grounded Narration Checking for Generic & Combined Scenes
- **Files:** `engine/src/fixture/narration.ts`, `engine/src/fixture/read-contracts.ts`, `engine/src/turn/service.ts`
- Extend `supportedClaim` / `groundedReceipt` so narration verification works for **both** seeded fixture worlds (`snapshot.world`) and `generic_remix` turns:
  - Support grounded claim kinds for `generic_remix` transitions (`scene_presentation`, `remix.entity` visibility/take/drop, `remix.navigate` enter/move/return, `generic_native` observation with `unresolved` outcome).
  - Ensure `checkNarration` cleanly distinguishes:
    - `GROUNDED`: all submitted consequential claims match committed receipt evidence.
    - `FALLBACK`: one or more claims lack evidence (`UNSUPPORTED_CLAIM`), returning a deterministic fallback summary + exact `native_output` + allowed claims.
    - `UNRESOLVED`: receipt missing or no grounded evidence available.
  - Guarantee failed, stale, interrupted, or unsupported tool responses never manufacture a `GROUNDED` check or mutate state.

### 4.3 Host AI Skills, Tool Descriptions & Contract Docs
- **Files:**
  - `plugin/skills/play-remix-story/SKILL.md`
  - `gemini/skills/play-remix-story/SKILL.md`
  - `gemini/skills/play-remix-story/references/fixture-mcp.v1.md` (and `plugin/skills/` references)
  - `engine/src/mcp/tools.ts` (update `inspect_session` and `play_adventure_turn` descriptions to advertise `transcript` retrieval)
  - `docs/decisions/decision-register.md` (D18 addendum if approved) & `docs/contracts/fixture-mcp.md`
- **Guidance updates:**
  - **Input handling:** Translate natural language into the simplest faithful parser command (e.g., `lantern` → `lamp` when visible in the scene), resolve targets from current context, ask one concise clarification on real ambiguity, and never execute speculative multi-turn guesses without refreshing head.
  - **Modified blended narration:** Present native events and active remix content as one coherent, engaging scene in the player's preferred tone/style; keep internal tool names, revision IDs, and schema jargon out of prose.
  - **Truthfulness & failure narration:** Convey parser refusals, failed attempts, and unsupported capabilities in-fiction or plainly without faking success, hiding failures, or leaking unrevealed spoilers from model pretraining.
  - **Exact transcript on demand:** When the player asks for the original text/transcript, call `inspect_session(query: { kind: "transcript" })` (or link `/private-session/transcript`) and display the verbatim native lines separately without losing the blended scene.
  - **Honest host limits:** Explicitly note in contract docs that skills guide but cannot mathematically guarantee LLM output fidelity outside engine-checked receipts.

---

## 5. Phased Implementation Checklist

- [ ] **Phase 1 — Contract & Schema (3–5 hrs):** Record D18 addendum; add `transcript` query + `NativeTranscript` schema to `read-contracts.ts` and `inspection` output in `tools.ts`.
- [ ] **Phase 2 — Lineage Transcript Query & Browser View (4–6 hrs):** Implement recursive-lineage transcript reader in `sqlite-turns.ts` + `service.ts`; add read-only authenticated transcript view in `browser-control.ts`.
- [ ] **Phase 3 — Narration Grounding Expansion (2–4 hrs):** Extend `narration.ts` to cover `generic_remix` receipts, `unresolved` generic native outcomes, and error/unsupported states.
- [ ] **Phase 4 — Skill & Reference Rewrite (4–7 hrs):** Update `plugin/skills/play-remix-story/SKILL.md`, `gemini/skills/play-remix-story/SKILL.md`, references, and `docs/contracts/fixture-mcp.md`; keep `plugin/` and `gemini/` copies strictly in sync.
- [ ] **Phase 5 — Deterministic Tests & Live-Model Evaluation (5–10 hrs):** Add unit/integration tests; run and document live-host evaluation trials under `docs/evidence/`.

---

## 6. Verification & Acceptance Plan

### Deterministic Tests (`engine/tests/fixture-mcp.test.ts`, `engine/tests/schema.test.ts`)
- Exact verbatim preservation of opening + multi-turn native outputs, including multi-line parser responses and prompts.
- Strict ordering across multiple outputs, overlay-only turns (which must not corrupt or duplicate native output), and **save/restore** (restoring to an earlier save returns the restored lineage's transcript, excluding abandoned future turns).
- Distinction between `native_output`, `remix_events`, errors/failures, and generated narration in receipts and transcript views.
- Narration check rejects a consequential claim absent from the receipt (`FALLBACK` + `UNSUPPORTED_CLAIM`), handles failed/unsupported actions, ambiguous input, and hidden/owner-only information without leaking spoilers or mutating state.
- Privacy & authorization: second principal cannot read another owner's transcript via MCP or `/private-session/transcript`.
- Full gate: `npm --prefix engine run typecheck`, `npm --prefix engine run lint` (`--max-warnings 0`), `node --test engine/tests/*.test.ts`.
- **Zero diff in `engine/src/native/`** (preserves all hashed native adapter builds).

### Live-Model Evaluation (`docs/evidence/issue-120-narration-eval.md`)
- Run documented trials on the designated host client(s) covering: (1) native-only scene, (2) remix-only overlay scene, (3) combined native + remix scene, (4) parser refusal & unsupported action, (5) ambiguous input, (6) player requesting exact original transcript and then resuming integrated narration.
- Score and log actual prompts, tool traces, committed receipts, visible responses, failures, and untested clients separately from deterministic CI evidence.

---

## 7. Explicit Non-Goals
- Does **not** require printing raw original text inline on every turn.
- Does **not** claim perfect automated hallucination detection on free-form prose.
- Does **not** authorize native VM state mutations or binary patching.
- Does **not** certify untested chat hosts or mobile clients without separate live evidence.


**D18 scope update:** Original is always transcript-faithful. Modified defaults to blended narration with a separate host fidelity pass and per-branch, default-off `show_original_alongside` preference. Native output, rewritten Adventure prose, and Host notes have distinct boundaries. The structured selector does not verify omitted claims. Live-host evaluation remains required.
