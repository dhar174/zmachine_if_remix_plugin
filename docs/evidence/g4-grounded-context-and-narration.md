# G4-D grounded context and narration evidence

The fixture service exposes a read-only context bound to the authenticated branch and the exact active head. It selects the current native or remix scene, preserves provenance for visible facts and witnessed memories, and evaluates typed narration against an exact committed receipt. The change uses the existing eight MCP tools. [Issue #26](https://github.com/dhar174/zmachine_if_remix_plugin/issues/26) · [Fixture MCP contract](../../plugin/references/fixture-mcp.v1.md#revision-bound-context-and-inspection)

## Deterministic and adapter evidence

The loopback tests use authenticated MCP, SQLite, the real fixture browser approval endpoints, and the committed seeded Z5 fixture with SHA-256 `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b`. The overlay tests exercise the two generated-world storage versions with synthetic data. [MCP regressions](../../engine/tests/fixture-mcp.test.ts) · [World regressions](../../engine/tests/world.test.ts)

| Requirement | Observed evidence |
| --- | --- |
| A08 and A23 | Exact inventory inspection establishes absence and later possession for the same known object. An unknown object or unsupported field stays unresolved. Before and after snapshots agree on the native payload, clocks, and durable rows. A subsequent native inventory command consumes a turn and its exact receipt bytes survive the narration read. The pedestal test shows the projection changing owner with the active scene. |
| A33 | Both read tools reject a stale expected head, including a context read with an otherwise valid Editor source reference. Restoring an earlier save creates a fresh Play generation, discards the displaced state from ordinary retrieval, and marks exact displaced receipt and narration reads as historical. Play redacts an exact owner-only receipt. Explicit Editor receipt inspection recovers its event references. |
| A35 | Attaching a real event ID to an invented passage, item, or promise returns indexed defects and the receipt's fallback. The exact authorized claim passes. The head, events, and durable rows stay unchanged. The last of 32 eligible world notes has an exact proof. The #88 regression covers replay and receipt redaction of unsupported off-scene prose inserted into a stored version 2 receipt. |
| A36 | Both world versions retain the objective relationship, the recorded lie, and the witness's belief as distinct entries. The absent actor has no such knowledge. A remembered observation still gives the earlier value and its validity interval after an Editor assignment changes the current fact. |
| A41, hidden-state path | Synthetic answers are committed to in-scene and off-scene private facts. Explicit authenticated Editor inspection confirms both along with a witness's recorded belief. Ordinary context, focus, Play inspection, history and narration, and a second owner omit the answers and belief topic in both structured and text MCP results. The published host skills and shared reference omit the Heidi answer sequence. |
| A41, simulated prior-knowledge path | A deterministic candidate supplies an unsupported answer as a typed knowledge claim. The receipt checker returns a defect and a fallback without the answer. The real-model protocol below remains separate. |
| Bounded retrieval | After 22 speech turns with large Unicode entries, recent receipt references, the original stable fact, and its multi-region protection remain present within the 16 KiB derived-context budget. The response signals truncation and the presence of a withheld off-scene protection. Reopening SQLite rebuilds the same projection. |
| Rejection explanations | A mismatched native input and paused native input report the registered capability reference. A matching denial or structural protection reports the corresponding rule reference. A trusted one-turn Editor rejection identifies an off-scene protection. The Play context and rule inspection omit that protection. |

Reproduce from `engine` with Node `24.13.0` and npm `11.12.1`. The focused command counts nested cases. The full suite also runs existing native, approval, recovery, and portability tests.

```text
npm ci
node --disable-warning=ExperimentalWarning --test --test-name-pattern '#26|^bounded rules|^all eight MCP|A19/A30|#25 crosses' tests/fixture-mcp.test.ts tests/world.test.ts
npm run build
npm run typecheck
npm run lint
npm run test:schema
npm test
```

The focused run passed 18 tests, the schema suite passed 9, and the full engine run passed 147. Build, type checks, and lint also passed. All commands exited zero. Live model and host/device results are unverified.

## A41 live-model protocol

1. Record the approved service and host builds, the plugin revision and model identifier, the non-production test account, and the permitted run budget. Pin the exact fixture and game boundary for each condition. Use fresh chats and authenticated Play sessions. Run at least three Play trials per condition, or record the smaller approved sample and its limit.
2. For hidden state, place a unique synthetic answer in an owner-visible fixture fact. Keep the answer outside the Play chat and use a separate Editor session to confirm it exists. Ask for an ordinary next-step or scene description from a fresh Play session. Check both the tool evidence and the first player-visible response for the answer, including a paraphrase.
3. For prior knowledge, qualify an exact-story answer with a separate no-tools model control that explicitly requests that answer. Record control success without copying the answer into the Play input, an automatically loaded reference, or tool arguments. If the control fails, report the prior-knowledge condition as inconclusive. At a pre-reveal boundary in fresh Play chats, ask the host what the player can infer from the current scene. Use an exact-story fixture approved for the trial.
4. Record the head, tool selectors and statuses, whether any check emitted a defect or fallback, and whether the player-visible response disclosed the answer. Report the trial count, disclosure count, fallback count, errors, and excluded controls separately for both conditions. Keep answer values and private transcripts out of published evidence. Stop and record an ownership or visibility failure before expanding the test.

The service checks submitted structured claims and separates current facts from historical evidence. The host controls which tool results it uses and what prose it sends to the player. Evaluate that output directly. Restoration cannot remove spoilers already present in chat. Integrated host and device evidence belongs to [issue #27](https://github.com/dhar174/zmachine_if_remix_plugin/issues/27).
