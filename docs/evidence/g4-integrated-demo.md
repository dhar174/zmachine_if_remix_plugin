# Issue #27 integrated demo evidence

Issue #27 requires an actual ChatGPT playthrough and three independent live attempts on a pinned configuration. **Live attempts started across three batches: 3. Complete live loops: 0.** The first attempt stopped at the ChatGPT connector. The second opened the seeded adventure and stopped at browser authentication during initial directive review. The third committed the independently approved one-time Editor transfer and returned to Play. The authenticated engineering regression supplies separate deterministic and adapter evidence.

## Tested configuration

| Component | Value |
| --- | --- |
| Approved base | `c8c6c799497952e67048707d3b656e654f6e37e4` |
| Scripted trace revision | `bda27e02b279f3ed09a77c757f5d4bedd7dd56dd` |
| Regression correction | `d12afda442e168af6cef80d3516c15fcfe5e0c85` preserves the earlier Editor-authored room's rule action advertisement. |
| Live attempt engines | Attempt 1 used `25ca9534fa9d46bd94384530701021a153fd7c3e`. Attempt 2 used `1275913be4c910a1a9068f62752d1633e7eb05a6`. Attempt 3 uses `704aa150fa2f9c951a5bedd7538935465b2a798f`. |
| Plugin package Git tree | `aee7adc443ddcb9b5602161d600d4e2b4687a23e` |
| Seeded story SHA-256 | `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b` |
| Runtime build | `d225d898a0c93b7efc020549d16bda391561632c3cc5b06dc62119d498863454` |
| Adapter build | `d2db44d991a9baf29069424400c00e606984960db73e51601c4f82c477faf078` |
| Checkpoint format | `format:ifvms-v2` |
| Engine and packaged fixture contract | `1.0.0` |
| Local toolchain | Node `24.13.0`, npm `11.12.1` |
| Operator host | Windows build `10.0.26340`, Chrome `158.0.8127.108` |
| Signed-in ChatGPT web installation | Existing private **ZIRP Issue 19 Fixture** OAuth connection, development. The private release was updated from `1.0.0` to `1.0.1` with the four Issue #27 skills and their pinned reference. The App binding and audience were preserved. |
| Pinned demo package and write tools in ChatGPT | All four skills displayed in Chrome. The settings refresh control returned to idle. Attempt 2 reached the authenticated read and staging paths. Attempt 3 reached the browser-approved commit and native Play commit paths. Full catalog enumeration in ChatGPT remains unverified. |
| Displayed live model and effort | **6.2 Sol · High** |

## Live host preflight and attempts

On December 4, 2026, the first Chrome preflight showed **Authentication update required**. After the owner updated the connection, the banner cleared and **Refresh tools** became available. The operator started the pinned engine and the existing Secure MCP Tunnel. The fixture returned HTTP 200 for OAuth resource metadata and HTTP 401 for unauthenticated MCP and private upload. Tunnel diagnostics exited 0 and active polling was confirmed.

The separate Auth0 browser session completed sign-in. The owner approved the upload of the pinned seeded Z5 and the upload page returned a fresh one-use launch handle. In a fresh main ChatGPT conversation the installed plugin showed version `1.0.1` and the four pinned skills. The first message mentioned the plugin and requested the original opening and initial directive controls. The ChatGPT tool activity reported **“Your ZIRP Issue 19 Fixture connection has expired.”** The assistant surfaced the reconnect prompt and accurately reported that the game had not opened and no directive was staged.

| Observation | Model | Tool calls | Game stages | Result |
| --- | --- | --- | --- | --- |
| Initial Chrome plugin settings preflight | Unavailable | 0 fixture calls | None | Authentication update required |
| Attempt 1 | 6.2 Sol · High | Host displayed a fixture connection error. 0 fixture handler calls, 0 trace rows. | Owner authorized staged upload. ChatGPT launch and initial directive were blocked. | Stopped at the live authentication gate. Final response was observed within 43 seconds of submission. |
| Attempt 2, fresh batch | 6.2 Sol · High | 4 authenticated fixture calls. | Verified private upload digest, opening, draft, supported and unresolved clauses. | Browser returned `BROWSER_AUTH_REQUIRED` at subset preview. No candidate or active head. |
| Attempt 3, fresh batch | 6.2 Sol · High | 139 calls through the possession-rule review | Private Z5 import, approved directive, native gate, generated room and rule, witnessed offer, combined save, and approved one-time Editor transfer | In progress at the separate possession amendment. The Play drop after the grant stayed dropped until the player picked it up again. |

For attempt 1, token counts, exact host latency, and the live policy digest were unavailable. The fixture's structured audit and trace contained zero calls. The disposable SQLite store held one staged upload and zero adventures, drafts, active heads, requests, or saves. Both launcher-owned listeners closed. The staged upload database, trial configuration, trace, and logs were removed. The encrypted Windows credential enrollment was retained for the owner.

The Auth0 dashboard confirmed a 900-second maximum access-token lifetime for the private fixture API. The saved ChatGPT client setup lists the authorization-code grant and four fixture scopes. The token's actual expiry and any refresh behavior during the failed call remain unverified. [OpenAI OAuth refresh guidance](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

After attempt 1, the owner approved extending the fixture API's maximum access-token lifetime to 28,800 seconds. The Auth0 settings page retained the new value after reload. The implicit and hybrid flow lifetime stayed at 900 seconds. ChatGPT reconnected and displayed **Primary is now connected**. [Auth0 grant-specific lifetimes](https://support.auth0.com/center/s/article/Set-different-access-token-expiration-depending-on-application-grant-type)

For attempt 2 the owner completed the separate browser login and delegated upload of the pinned fixture. The service verified the imported story digest. The fresh conversation showed the original Probe Chamber opening and described the one-turn `SEED 42` setup. The model unnecessarily asked the owner to switch to Editor. The draft browser form can record the directive directly. The model displayed the staged review within 63 seconds of the source-reference prompt. It identified the three supported clauses and the unresolved request to replace the opening. Host token counts and exact latency were unavailable.

| Seq. | Attempt 2 MCP tool | Result | Service ms |
| ---: | --- | --- | ---: |
| 1 | `open_story_session` | `CONTEXT` with the original opening | 839 |
| 2 | `set_input_mode` | `NEEDS_BROWSER_CONTROL` | 9 |
| 3 | `get_turn_context` | `CONTEXT` for the draft | 9 |
| 4 | `prepare_turn` | `INACTIVE` directive with subset review | 15 |

The owner's browser showed `BROWSER_AUTH_REQUIRED` on the subset POST. The service rejected that request before reading the form or issuing any candidate. The fixture database contained one draft and one private story, with zero active heads, requests, uploads, or saves. The live batch stopped, both launcher-owned listeners closed, and the disposable database, configuration, trace, and logs were removed. The captured attempt contained no active policy digest. At the tested revision, the fixture had a separate 900-second browser-session limit and a 900-second local age limit on bearer tokens.

### Attempt 3 progress

The fresh one-owner loopback route uses `28800` seconds for both local authentication limits. The Auth0 API displays the same access-token maximum, and the separate browser client displays a `36000`-second maximum ID-token lifetime. Actual signed expiration can cap either credential. Fresh sign-in, verified private upload, and the exact subset POST all succeeded.

The model first compiled an incomplete directive. Its attempt to replace the interpretation under the same source reference was refused. Recording the identical source text again let the model stage all four clauses. The owner independently approved the three supported clauses. The committed policy SHA-256 was `82ed5b34d013aacf25707048a32d4c5fc4fe6370e5a26091d4af6c96166fbd99`. The persisted policy uses `preserve_authored_behavior` and denies unlisted generation. It records the authored-progression and characterization preference, the seven exact pedestal permissions including the native endpoint reads, and the unresolved pre-opening request. The opening matched the launch record. The inscription changed to “Listen closely.” and its one-time assignment was consumed.

| Seq. | Live commit | Revision | Native cost | Result | Service ms |
| ---: | --- | ---: | ---: | --- | ---: |
| 10 | Initial directive | 1 | 0 | Approved subset committed | 67 |
| 16 | Take brass key | 2 | 1 | Taken | 916 |
| 21 | Take fixed panel | 3 | 1 | Authored refusal and scheduled chime | 883 |
| 24 | Exact panel replay | 3 | 1 on original receipt | Identical receipt. Clock stayed 3. | 10 |
| 28 | Enter gallery | 4 | 1 | Arrived in Token Gallery | 853 |
| 32 | Attempt locked vault door | 5 | 1 | Authored refusal | 792 |
| 36 | Unlock with brass key | 6 | 1 | Door unlocked | 855 |
| 40 | Open vault door | 7 | 1 | Door opened | 796 |
| 44 | Traverse open door | 8 | 1 | Records Vault at native 8, overlay 0, line input | 802 |
| 48 | Generate The Hush Between | 9 | 0 | Room exists. Player remains by the native pedestal. | 59 |

| Seq. | Live overlay commit | Revision | Cost | Result | Service ms |
| ---: | --- | ---: | ---: | --- | ---: |
| 53 | Enter The Hush Between | 10 | 0 | Entered the same generated room, with native input paused at the pedestal | 48 |
| 58 | Generate Iona Vell | 11 | 1 overlay | Local archivist created in The Hush Between | 56 |
| 63 | Generate The Hush Penny | 12 | 1 overlay | Local non-container item generated with Iona as its holder | 51 |
| 68 | Install witnessed-speech rule | 13 | 0 | Exact speech plus unknown-topic and eligible-offer conditions. Attributed belief and offer effects. | 54 |
| 73 | Tell Iona “We are old friends.” | 14 | 1 overlay | Speech, witnessed belief and pending offer recorded | 57 |
| 78 | Accept Iona's offer | 15 | 1 overlay | Same keepsake transferred to the player in a separate turn | 60 |
| 83 | Generate Tamsin Rook | 16 | 1 overlay | Late-arriving courier created | 101 |

The model supplied the room, character, item, and structured rule through the current MCP actions. In the tool trace, the room is `<remix-55>`, the archivist is `<remix-70>`, the keepsake is `<remix-76>`, and the topic is `<topic-79>`. The native checkpoint payload stayed equal to the pedestal baseline through creation, entry, and entity generation. Native clock 8 remained fixed while the overlay clock reached 2.

The speech receipt's three events and the persisted world link Iona's attributed belief to the exact words and show Iona as a listener and the giver of the pending offer. Iona still held the keepsake until the separate acceptance. After acceptance the offer was consumed and the player's holder fact was active for the same item. Tamsin was absent from the speech event and held no belief on that topic. Play relationship queries and authenticated Editor relationship queries returned `UNRESOLVED`. The host distinguished the witnessed statement, pending offer, and unchanged objective relationship. Inspection held both clocks and revision 16 steady.

The combined save at sequence 96 was `<save-107>` and took 63 ms at the service. Its checkpoint is revision 16, policy revision 1, native clock 8 and overlay clock 5. It preserves the pedestal VM payload, the player holding the Hush Penny, and one witnessed belief. The player was in the generated room when the save was made.

At sequence 99 the Play drop committed in 60 ms. The room held the Penny and the clocks were native 8 and overlay 6 at revision 17. After the authenticated Editor mode switch, sequence 105 staged the exact transfer back to the player in 22 ms. The preview contained a single `inventory.transfer`, no policy amendment, and zero time cost. The approval was still pending at this checkpoint. The persisted holder and both clocks remained unchanged after preparation.

The transfer previews prepared at sequences 105, 108, and 110 expired without owner approval or a commit. After each resumption the model staged a fresh candidate, and the independent browser loaded its exact diff. The third preview opened more than three hours after the first preview in the same live game. The service still recorded revision 17, native clock 8, overlay clock 6, the Penny held by the room, and the earlier combined save. At the next resumption, the owner approved the fresh candidate prepared at sequence 112 through the independent browser. ChatGPT then committed that candidate.

The trace includes all 139 recorded MCP calls through the latest possession-rule preparation, with redacted validated arguments, selected structured result fields, and service elapsed milliseconds. It represents native output with SHA-256 hashes and retains consistent aliases across receipts, candidate preparations, and save references. Its SHA-256 is `ebe3057c9851b54ec824965437bfa6102376dd55d6cd45b26ab6d53bc06d92c8`. The room, speech, and save responses were observed about 60, 49, and 26 seconds after submission, respectively. Exact ChatGPT processing times and token counts were unavailable. [Redacted attempt 3 trace](g4-integrated-demo-attempt-3.ndjson)

| Seq. | Follow-up live action | Revision | Native / overlay clocks | Holder | Service ms |
| ---: | --- | ---: | --- | --- | ---: |
| 113 | Commit the independently approved one-time Editor grant | 18 | 8 / 6 | Player | 110 |
| 120 | Drop the same item again in Play | 19 | 8 / 7 | The Hush Between | 519 |
| 122, 123 | Inspect the holder twice | 19 | 8 / 7 | The Hush Between | 5, 44 |
| 126 | Take the same item in Play | 20 | 8 / 8 | Player | 57 |

All four producing and inspected checkpoints retained policy revision 1 and the native payload at the pedestal. After the one-time Editor grant, the next Play drop and two inspections left the keepsake in the room. A later Play pickup restored possession.

The model staged a separate `inventory.possession` invariant for the same Penny and current player after the pickup. The candidates prepared at sequences 132 and 136 expired. The owner reported that the browser displayed the generic “Invalid or unavailable authorization target” error. The active checkpoint stayed at revision 20, policy revision 1, native clock 8, and overlay clock 8, with the same item still held by the player. At sequence 139 the model prepared the rule from freshly recorded browser text, and the exact review opened in Chrome. No invariant commit or denied drop was recorded through that sequence.

| Acceptance case | Attempt 3 host evidence through the possession-rule review |
| --- | --- |
| A01 | Observed. The exact speech produced an attributed belief and offer without assigning a relationship or past history. |
| A36 | Partial. Iona's belief was grounded in the actual speech event, and the late courier had no witnessed knowledge. The objective relationship stayed unresolved, so the matrix's false-statement setup remains unverified. |
| A09 | Observed. The draft stayed inactive before the owner approved the three supported clauses, and the service committed that subset. The unsupported pre-opening clause stayed unresolved. |
| A14, A25 | Observed. The native refusal fired the chime at one native tick. The exact retry returned the original receipt and left the clock at 3. |
| A02 | Observed. Editor granted the exact item once after independent browser approval. Play dropped it and confirmed twice that it stayed in the room. |
| A03 | Partial. The single-item possession invariant was prepared for independent approval. Its commit and the conflicting Play drop remain unexercised. |
| A07, A22 | Partial. Native passage was gated, and the authorized generation and entry kept the native clock and checkpoint frozen. The forbidden generated shortcut, return, and native continuation comparison remain unexercised. |
| A31, A33, A39 | Partial. The live model ran the native and overlay actions and saved a combined checkpoint inside the extension. The combined restores, stale approval test, and completed live loop remain unexercised. |
| A04–A06, A35, A37–A38 | The current host run has yet to exercise these requests. The deterministic results below cover service behavior separately. |

This finding applies to the existing installation on the checked account. Workspace eligibility and configurable write tools are described by [OpenAI's connection requirements](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt). The Issue #22 trial is historical evidence for the private route. Both live A41 spoiler trials retain their recorded #26 waiver. [Prior transfer trial](g3-private-transfers.md) · [A41 disposition](g4-grounded-context-and-narration.md#a41-acceptance-disposition)

## Deterministic and native adapter evidence

The [authenticated MCP test](../../engine/tests/fixture-mcp.test.ts) uses the real private story upload endpoint, real authored VM inputs, independent browser approve and restore endpoints with test authentication, and the SQLite coordinator. The baseline test reached the verified Records Vault line prompt. Preparation then failed at tool argument validation because `bridge.generate` was outside the accepted v1 actions. The integrated candidate uses the same v1 preparation, exact commit, receipt, and replay paths as existing actions.

| Stage | Assertions |
| --- | --- |
| Import and directive | Exact story digest, inactive draft, supported subset selection, unresolved pre-opening change, original opening, and one-time inscription. |
| Native gate | Authored key success, panel failure and chime, one native tick, identical replay with unchanged head and clocks, locked route refusal, normal unlock/open/traverse. |
| Generate and converse | Wrong anchor, wrong story, missing room/passage/endpoint allowance, and excess native effects refused. The generated room and its receipt precede entry. Character description and item possession are visible facts. Exact witnessed speech yields an attributed belief and pending offer, consumed only on a later choice. The late witness has no earlier speech evidence, and the objective relationship stays unresolved. |
| Editor and refusals | A Play attempt to authorize a grant fails. Exact authenticated Editor approval transfers the existing item at zero time cost. Dropping the item persists until reacquisition. The possession guard rejects a later drop. The description scope is partitioned into one replacement and one retained rule with both lineage edges. The room assignment commits, the keeper description remains, and a fresh item generation attempt is denied after policy amendment. |
| Narration and authority | A fabricated exit yields a fallback with the unsupported index while leaving the image unchanged. Altered exact actions, foreign principals, and fabricated candidate references fail. These are service-level observations. |
| Revisit and recovery | The visit capsule matches at entry and return, bridge clock deltas are zero, and the native checkpoint remains frozen. The current room, entities, and belief persist on a revisit. Restore recovers the original policy, world, inventory and native state in a new Play generation, fences the previously approved candidate, and permits new generation. The first resumed native roll matches the direct interpreter continuation. A combined save at a real character prompt yields the same continuation after restore. Signed portable export and authorized import preserve the world, policy, clocks, and VM state in a new session and generation. |

The test also checks the opt-in trace for sequential coverage, exact request-to-receipt aliases, and absence of the known upload handle, session, generation, candidate, save, browser cookie, CSRF token and private URLs. The trace is test-authenticated. It has no player-visible transcript from an actual model.

### Scripted trace excerpts

The focused run passed in 21.1 seconds and captured 201 calls on the primary test service. Its earlier-saved policy digest was `ab28ad2c6652f8ec1ae06838e8d8a9a723f3a550626557b5c9647f5fe42798d0`. The digest includes per-run source references. The pedestal checkpoint had native tick 8 and overlay tick 0. The earlier combined save had native tick 8 and overlay tick 5. Each elapsed value below is service time for that call. Full live latency and tokens remain unavailable.

| Seq. | Tool and action | Request | Generation | Expected revision | Observed result | ms |
| ---: | --- | --- | --- | ---: | --- | ---: |
| 14 | `commit_turn` panel attempt | `request-21` | `generation-4` | 2 | Committed failure, one native tick | 898 |
| 16 | `commit_turn` exact panel replay | `request-21` | `generation-4` | 2 | Same failure receipt and original cost. No new tick. | 7 |
| 23 | `commit_turn` locked route | `request-30` | `generation-4` | 4 | Committed failure, one native tick | 885 |
| 38 | `commit_turn bridge.generate` | `request-44` | `generation-4` | 8 | Committed, zero ticks | 51 |
| 40 | `commit_turn` exact room replay | `request-44` | `generation-4` | 8 | Same committed receipt | 9 |
| 41 | `commit_turn` altered room label | `request-44` | `generation-4` | 8 | `VALIDATION_FAILED` | 1 |
| 42 | `commit_turn` foreign owner | `request-44` | `generation-4` | 8 | `VALIDATION_FAILED` | 1 |
| 47 | `commit_turn bridge.enter` | `request-53` | `generation-4` | 9 | Committed, zero ticks | 39 |
| 156 | `commit_turn bridge.return` | `request-170` | `generation-4` | 25 | Committed, zero ticks | 468 |
| 159 | `commit_turn bridge.enter` | `request-174` | `generation-4` | 26 | Committed, zero ticks | 49 |
| 174 | `restore_session` earlier save | `request-186` | `generation-4` | 27 | Restored to a new generation | 631 |
| 176 | `commit_turn` previously approved edit | `request-181` | `generation-4` | 27 | `STALE_REVISION` | 2 |
| 183 | `commit_turn bridge.return` after restore | `request-195` | `generation-188` | 29 | Committed, zero ticks | 468 |
| 197 | `restore_session` native character prompt | `request-210` | `generation-188` | 33 | Restored to a new generation | 626 |

## Review and disposition

Live acceptance remains pending. Independent review identified a sibling-worktree trace path bypass and a prose punctuation case for aliases. Commit `25ca953` checks destination ancestors for Git checkout markers. Commit `1275913` indexes structured references before rendering prose. An isolated integrated rerun produced 201 audited calls. An earlier concurrent run returned `ABORTED` at the native character-prompt restore. The isolated rerun restored the prompt. The cause of the earlier abort remains unverified.

Independent review of `704aa15` identified two regression coverage gaps and missing aliases for structured fact and evidence IDs. The follow-up tests compile the exact four-clause directive and assert the persisted fidelity and generation defaults. They also attempt the first session's room candidate in a second active session under the same owner and verify both contexts are unchanged. Trace coverage now verifies consistent aliases for fact, evidence, policy, and scope references across calls. The two focused tests passed, with 211 audited calls in the integrated scenario. The live engine for attempt 3 remains `704aa15`. Its published trace projects the recorded calls to redacted arguments and selected result fields. Exact final review and live acceptance remain open. [Runbook](../contracts/issue-27-integrated-demo-runbook.md)
