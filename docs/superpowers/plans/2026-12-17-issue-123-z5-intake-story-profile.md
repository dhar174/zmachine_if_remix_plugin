# Issue #123 Implementation Plan: Lightweight Server-Side Z5 Intake and `StoryProfile` Indexing

> **Issue:** #123 — Implement initial intake preprocessing step for never-seen Z5 files
> **Base commit:** `b7a8e20` (`main`, post-PR #117 & #121)
> **Estimated effort:** 6–10 coding hours (~150–300 LoC engine + ~200–350 LoC tests)
> **Recommended order:** **3rd** (non-blocking for #120/#118; ideal right before or alongside #119 to power reliable disposable-VM probing and spoiler-safe visible-object synonym resolution)

---

## 1. Objective & Architectural Outcome

When a user uploads or registers a previously unseen `.z5` story file, run a **single, bounded, deterministic server-side intake pass** that produces and caches a versioned `StoryProfile` keyed by `(story_sha256, inspector_build, profile_version)`:

1. **Compiler & standard-library fingerprinting** (Inform 6.x, Inform 7, Infocom ZIL, PunyInform, Dialog, or `generic_v5` fallback), including structurally verified turn-counter global candidates and parser-refusal metadata for #119.
2. **Server-side dictionary & per-object noun/synonym index**, never dumped to Play mode — projected **only** for objects already established as visible in the current scene or carried in inventory to assist natural-language-to-parser synonym matching (`lantern` → `lamp`).
3. **Upfront topology & capability baseline** so room-tracking reliability (verified vs. checkpoint-only) is surfaced immediately at upload rather than mid-game.
4. **Static Z5 metadata caching** so per-turn inspection skips re-parsing immutable header, alphabet, Unicode, abbreviation, and dictionary tables.

---

## 2. Current-State Gaps (Grounded in `b7a8e20`)

| Area | Current State | Gap for #123 |
| --- | --- | --- |
| **Per-turn re-parsing** (`engine/src/turn/z5-inspector.ts`) | Re-parses Z5 header, alphabet/Unicode tables, dictionary (up to 4,096 words), and compiler signature from the raw story buffer on demand. | No cached `StoryProfile` keyed by `story_sha256` in SQLite (`sqlite-turns.ts`). |
| **Compiler/library metadata** | Only classifies `inform6`, `zil_rooms`, or `generic_v5`. | Does not detect PunyInform/Inform 7/Dialog nuances, turn-counter global slot, or parser-refusal family needed by #119's disposable-VM probe. |
| **Object synonyms** | Extracts only object `short_name` and flat `native_vocabulary` (Editor-only). | Does not index per-object static noun/adjective vocabulary references (e.g., Inform `name` property / ZIL synonym properties) for spoiler-safe visible-object synonym lookup. |
| **Upload capability feedback** (`service.ts`, `browser-control.ts`) | Upload succeeds without summarizing room-tracking capability or static story profile. | Player only discovers checkpoint-only limitations later during editing/play. |

---

## 3. Detailed Technical Design

### 3.1 `StoryProfile` Contract & SQLite Cache
- **Files:** `engine/src/turn/z5-story-profile.ts` (new, ~180–250 lines), `engine/src/turn/sqlite-turns.ts`
- **Zod schema (`StoryProfile`, `version: "1.0.0"`):**
  ```ts
  {
    version: "1.0.0",
    story_sha256: digest,
    inspector_build: digest, // hash of z5-inspector + z5-story-profile logic
    header: {
      z_version: 5,
      release: number,
      serial: string,          // 6-char ASCII serial
      ifid: string | null,     // ZCODE-<release>-<serial>-<checksum> if valid
      checksum: number,
      object_count: number,
      vocabulary_count: number,
    },
    compiler: {
      family: "inform6" | "inform7" | "punyinform" | "zil_rooms" | "dialog" | "generic_v5",
      version: string | null,
      turn_counter_global: number | null, // e.g. G02 (Inform 6/7) when structurally verified; null if unknown
      parser_profile: "inform_standard" | "punyinform" | "zil_standard" | "unknown",
    },
    topology_baseline: {
      room_tracking: "verified_candidate" | "checkpoint_only",
      player_object_candidate: number | null,
      rooms_container: number | null,
      notes: string[], // bounded human-readable capability notes
    },
    // Server-internal only — NEVER serialized directly into Play-mode MCP responses:
    static_tables: {
      dictionary_words: string[], // bounded <= 4096
      object_synonyms: Record<string, string[]>, // object_number -> up to 16 dictionary words
    },
  }
  ```
- **SQLite persistence (`sqlite-turns.ts`):**
  - Bump `PRAGMA user_version` from `5` → `6` (supporting existing versions `0..5` cleanly on upgrade).
  - Add table:
    ```sql
    CREATE TABLE IF NOT EXISTS story_profiles (
      story_sha256 TEXT NOT NULL,
      profile_version TEXT NOT NULL,
      inspector_build TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY(story_sha256, profile_version, inspector_build)
    ) STRICT;
    ```
  - Lookup by `(story_sha256, "1.0.0", inspectorBuild)` at upload (`uploadBeta` / `openFixture`) and turn inspection; compute once on cache miss and store atomically.

### 3.2 Deterministic Intake Analyzer
- **Files:** `engine/src/turn/z5-story-profile.ts`, `engine/src/turn/z5-inspector.ts`
- **Reuse & factor static parsers out of `z5-inspector.ts`:**
  - Header/serial/release/IFID extraction, alphabet/Unicode tables, abbreviation table, dictionary word map (byte address → decoded lowercase word).
- **Compiler & turn-counter detection (strictly fail-closed):**
  - Check Inform 6/7 header bytes (`0x3C–0x3F` compiler version string like `6.33`, `6.36`, plus Inform 7 / PunyInform markers in header/serial/library patterns) and ZIL `ROOMS` container heuristics already in `z5-inspector.ts`.
  - Set `turn_counter_global` **only** when the compiler/library layout is structurally verified (e.g., Inform 6 standard library global layout with verified `G00` location / `G01` score / `G02` turns); otherwise set `null` (`unknown`).
- **Per-object noun/synonym extraction (bounded & fail-closed):**
  - Walk object property tables up to `object_count` (bounded by `maxPropertyWalk = 64` per object, `maxSynonymsPerObject = 16`).
  - For Inform 6/7 (`name` property #1, array of 2-byte dictionary word addresses): map each 2-byte pointer that lands cleanly on a valid dictionary entry address to its decoded word.
  - For ZIL: extract dictionary word pointers from synonym/adjective properties only when pointers resolve cleanly into the parsed dictionary address set; otherwise omit (never guess).
- **Strict adversarial budgets:**
  - Respect `storyLimitBytes` (256 KiB), `maxVocabularyEntries` (4,096), bounded loop iterations, bounds-checked buffer reads, and catch/convert any structural anomaly into a safe `generic_v5` / `checkpoint_only` fallback without throwing or hanging.

### 3.3 Spoiler-Safe Visibility-Gated Projection
- **Files:** `engine/src/turn/z5-inspector.ts`, `engine/src/turn/service.ts`, `engine/src/fixture/session-contracts.ts`
- **Play-mode invariant (D17 / D26):**
  - `static_tables` is **strictly server-internal** and must never appear in `fixtureContext`, `receiptView`, or `inspect_session` in Play mode.
  - When `object_visibility` is **verified and visible** (for objects already confirmed in the current room or player inventory — or when validating a player's candidate noun server-side):
    - Project at most the visible object's own `synonyms` (`<= 16` words) or expose a server-side helper `matchVisibleSynonym(profile, visibleObjectNumbers, candidateWord)` used by #119/#120.
    - When `object_visibility === "withheld"` (unqualified/unverified stories in Play), emit **zero** object synonyms and **zero** dictionary words.
- **Upfront capability summary:**
  - Surface `topology_baseline.room_tracking` and `notes` on `/private-session` after upload and in `GenericRemixContext.limitation` when `checkpoint_only`, so the user knows upfront what tracking level the uploaded `.z5` supports.

---

## 4. Phased Implementation Checklist

- [ ] **Phase 1 — Refactor Static Parsers & `StoryProfile` Schema (2–3 hrs):** Export reusable static header/dictionary/property helpers from `z5-inspector.ts`; create `z5-story-profile.ts` with Zod schema and bounded analyzer.
- [ ] **Phase 2 — SQLite Cache & Upload Hook (2–3 hrs):** Add `story_profiles` table (`user_version = 6`) in `sqlite-turns.ts`; invoke intake once on upload/registration in `service.ts` and reuse cached static tables in `z5-inspector.ts`.
- [ ] **Phase 3 — Spoiler-Safe Projection & Upfront Capability Surface (1–2 hrs):** Wire `matchVisibleSynonym` / visibility-gated projection and display upfront capability status on `/private-session`.
- [ ] **Phase 4 — Deterministic & Adversarial Tests (2–3 hrs):** Add unit + integration tests covering caching, Inform 6 / ZIL synonym extraction, spoiler isolation, and malformed/adversarial `.z5` binaries.

---

## 5. Verification & Acceptance Plan

- **Caching & determinism (`engine/tests/z5-inspector.test.ts`):** Uploading a `.z5` story creates one `story_profiles` row keyed by `(story_sha256, version, inspector_build)`; subsequent turns/sessions hit the cache without re-running full static parsing.
- **Compiler & synonym accuracy:** Verified against `two-room.z5` (Inform 6) and synthetic Inform 6.33 / ZIL binary fixtures — confirms compiler family, `turn_counter_global`, `ifid`, and per-object `name` property synonyms.
- **Strict spoiler-boundary tests (`engine/tests/fixture-mcp.test.ts`):**
  - Assert that Play-mode `get_turn_context` and `play_adventure_turn` responses **never** contain `static_tables`, hidden-room object names/synonyms, or full dictionary words.
  - Assert `object_visibility: "withheld"` emits zero synonyms.
- **Adversarial/malformed binary tests:** Truncated headers, bogus dictionary pointers, cyclic/out-of-bounds property chains, and >4,096 dictionary entries fail closed cleanly in <50ms without throwing or hanging.
- **CI & native hash integrity:** `typecheck`, `lint` (`--max-warnings 0`), full `node --test`; **zero diff in `engine/src/native/`**.

---

## 6. Explicit Non-Goals
- Does **not** disassemble Z-code bytecode or infer native puzzle rules/mutation bridges.
- Does **not** expose the full object table or dictionary to the host AI during Play.
- Does **not** replace #118 (remix-owned entity interactivity).
