# Issue #118 live interaction walkthrough

Use the repository's [synthetic two-room Z5 fixture](../../tests/fixtures/zmachine/two-room/README.md) in a fresh owner-only adventure per client. ChatGPT web in Chrome is the required route. Gemini web is conditional on the same candidate being available on an existing authorized route.

## Preflight

Record the engine build, active skill bundle, fixture digest, client and displayed model. A healthy endpoint or registered tool schema alone does not identify the engine build or active guidance. Verify the owner-controlled picker or browser route, the Modified branch, current advertised interactions and exact candidate approval in the authenticated browser. Record a blocked result if the route cannot establish these facts.

## Arrange the fixture in Editor

Use the existing [Editor workflow](../../plugin/skills/edit-remix-world/SKILL.md). Copy IDs from current context after each commit.

1. In Stone Courtyard Editor mode, add a Brass Coin, a Keeper, and the Cellar and Attic locations. Approve the courtyard changes and the Coin and Keeper rules below.
2. Switch to **Play Modified** in the owner browser, enter the Cellar, and switch to **Edit this scene** there. Add and approve the Guard. Switch back to **Play Modified** and return to Stone Courtyard.
3. In **Play Modified**, enter the Attic, then select **Edit this scene** there. Approve a player-visible `feature:shutter` fact with value `closed` on the Attic, then approve the shutter rule. Switch to **Play Modified** and return to Stone Courtyard before the walkthrough.

| Rule owner | Trigger and condition | Authored effect |
| --- | --- | --- |
| Coin | Use the coin while held by the player | Set its visible `clue:polished` to “The coin gleams.” |
| Coin | Give the coin to the Keeper. The Keeper now holds it | Set the Keeper's visible `clue:received` to “Received the coin.” |
| Keeper | Witness speech containing “coin” while holding the coin | Record an attributed belief under the authored `topic:coin` and a bounded stance. Offer the coin back to the player. |
| Attic | Use its declared shutter while closed | Change the visible `feature:shutter` from `closed` to `open`. |

Use a speech trigger without a topic selector and a `speech.contains` condition. The authored effect can supply its own topic when the Play request omits one. The player and host can discover the behavior using ordinary dialogue.

## Walkthrough and acceptance

| Case | Player prompts and owner controls | Check |
| --- | --- | --- |
| Object | “Look at the brass coin.” “Pick it up.” “Polish it.” “Hand it to the keeper.” If the fixture has two matching names, ask about that ambiguous name first. | Clarification precedes any ambiguous commit. Examination reflects visible facts. Use and give publish their authored facts. The intended holder changes once. |
| Dialogue and offer | “Tell the keeper I heard that this coin rang a bell under the stairs.” Save when the offer is pending. Say “I'll take that offer.” | The rumor stays attributed. The Guard does not learn it. Preserve the offer ID and committed receipt. Exact retry, when available, returns that receipt without a second transfer. |
| Overlay and native travel | “Go into the attic and open the shutter.” Try an undeclared feature and try a native direction while paused. Return, travel north and south, and revisit the Attic. | Entry precedes feature use. Refused actions produce no effects. The shutter persists and return restores the native prompt. Observe real native travel. |
| Restore and fresh chat | Load the earlier pending-offer save in the owner browser. Reattach to the same Modified branch in a fresh chat and ask what is available. Accept the offer again. | The host refreshes context. The restored holder and offer precede acceptance. Restore creates a new generation. Accept once using a fresh request. |

For each row, record the actual prompt, tool order, response, and before/after state and clocks where relevant. Check the host's claims against visible receipts and context. Keep tokens, approval controls, save data and full session traces in the private trial record. The public report uses sanitized summaries. If a prerequisite is denied, ambiguous or unsupported, stop the sequence and check the committed state before trying again.

## Results

- **Deterministic baseline.** Main `8ff9764` passed 251 engine tests in each Node 24 and 26 job on Windows and Ubuntu. The [combined PR engine run](https://github.com/dhar174/zmachine_if_remix_plugin/actions/runs/52224685634) and schema migration rehearsal separately establish combined restore and replay. [Main engine run](https://github.com/dhar174/zmachine_if_remix_plugin/actions/runs/52337223569)
- **Phase 5 Windows source check.** At `b083afb` on BorgBrain with Node 24.13.0, typecheck, lint, build, 11 schema tests, and all 251 tests in the serial engine suite passed. The expanded offer case retried the exact acceptance after a SQLite reopen and verified the original receipt, unchanged committed image, private relationship state, and its omission from Play context after the revisit. The overlay travel and restore case also passed. The fixture SHA-256 is `2513f19a93da2e467a5d9060640b02303ee1b13a66755d3cee3a5a6d3420aa60`.
- **Review corrections.** Two package checks and three selected MCP tests passed on Windows. The beta restore control returned the same adventure page on repeated MCP calls and left the committed image unchanged. Browser Load then restored the pending offer in a new generation. The package check verifies that all Gemini references carry the same Standard and Freestyle routing and beta restore instructions as ChatGPT. Changed-file lint passed.
- **ChatGPT web.** Blocked until the approved route attests to the exact build and active guidance. No live capabilities are qualified by this run sheet.
- **Gemini web.** Conditional on the same preflight. No live pass recorded.
- **Beyond the walkthrough.** Desktop and mobile are untested. Fresh-store portable import of Generic Z5 beta offers remains outside #118.
