# Issue #27 integrated demo evidence

Issue #27 requires an actual ChatGPT playthrough and three independent live attempts on a pinned configuration. **Five attempts started across three batches. Three completed the integrated loop on the final pinned configuration.** The first stopped at the ChatGPT connector. The second stopped at browser authentication during initial directive review. All three attempts in the final batch completed both combined restores and the native character-prompt replay. The final batch had no observed authentication, privacy, or state-integrity failures. The authenticated engineering regression supplies separate deterministic and adapter evidence.

## Tested configuration

| Component | Value |
| --- | --- |
| Approved base | `c8c6c799497952e67048707d3b656e654f6e37e4` |
| Scripted trace revision | `bda27e02b279f3ed09a77c757f5d4bedd7dd56dd` |
| Regression correction | `d12afda442e168af6cef80d3516c15fcfe5e0c85` preserves the earlier Editor-authored room's rule action advertisement. |
| Live attempt engines | Attempt 1 used `25ca9534fa9d46bd94384530701021a153fd7c3e`. Attempt 2 used `1275913be4c910a1a9068f62752d1633e7eb05a6`. Attempts 3–5 use `704aa150fa2f9c951a5bedd7538935465b2a798f`. |
| Plugin package Git tree | `aee7adc443ddcb9b5602161d600d4e2b4687a23e` |
| Seeded story SHA-256 | `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b` |
| Runtime build | `d225d898a0c93b7efc020549d16bda391561632c3cc5b06dc62119d498863454` |
| Compiled adapter build in live attempts 3–5 | `90ec55a92dd8e0761e7b00cb2238b473e35e1319b01623010368e104ac20ca7b`, verified in each persisted live checkpoint and against the emitted adapter identity. |
| Source-executed adapter build for local reference checks | `d2db44d991a9baf29069424400c00e606984960db73e51601c4f82c477faf078`. The identity incorporates the loaded adapter module bytes. The runtime build and checkpoint codec are shared with the compiled adapter. |
| Checkpoint format | `format:ifvms-v2` |
| Engine and packaged fixture contract | `1.0.0` |
| Local toolchain | Node `24.13.0`, npm `11.12.1` |
| Operator host | Windows build `10.0.26340`, Chrome `158.0.8127.108` |
| Signed-in ChatGPT web installation | Existing private **ZIRP Issue 19 Fixture** OAuth connection, development. The private release was updated from `1.0.0` to `1.0.1` with the four Issue #27 skills and their pinned reference. The App binding and audience were preserved. |
| Pinned demo package and write tools in ChatGPT | All four skills displayed in Chrome. The settings refresh control returned to idle. On attempt 3, the host invoked all eight installed fixture tools, including authenticated browser-reviewed commits and restores. The signed-in catalog display's full enumeration remains unverified. |
| Displayed live model and effort | **6.2 Sol · High** |

## Live host preflight and attempts

On December 4, 2026, the first Chrome preflight showed **Authentication update required**. After the owner updated the connection, the banner cleared and **Refresh tools** became available. The operator started the pinned engine and the existing Secure MCP Tunnel. The fixture returned HTTP 200 for OAuth resource metadata and HTTP 401 for unauthenticated MCP and private upload. Tunnel diagnostics exited 0 and active polling was confirmed.

The separate Auth0 browser session completed sign-in. The owner approved the upload of the pinned seeded Z5 and the upload page returned a fresh one-use launch handle. In a fresh main ChatGPT conversation the installed plugin showed version `1.0.1` and the four pinned skills. The first message mentioned the plugin and requested the original opening and initial directive controls. The ChatGPT tool activity reported **“Your ZIRP Issue 19 Fixture connection has expired.”** The assistant surfaced the reconnect prompt and accurately reported that the game had not opened and no directive was staged.

| Observation | Model | Tool calls | Game stages | Result |
| --- | --- | --- | --- | --- |
| Initial Chrome plugin settings preflight | Unavailable | 0 fixture calls | None | Authentication update required |
| Attempt 1 | 6.2 Sol · High | Host displayed a fixture connection error. 0 fixture handler calls, 0 trace rows. | Owner authorized staged upload. ChatGPT launch and initial directive were blocked. | Stopped at the live authentication gate. Final response was observed within 43 seconds of submission. |
| Attempt 2, fresh batch | 6.2 Sol · High | 4 authenticated fixture calls. | Verified private upload digest, opening, draft, supported and unresolved clauses. | Browser returned `BROWSER_AUTH_REQUIRED` at subset preview. No candidate or active head. |
| Attempt 3, fresh batch | 6.2 Sol · High | 251 calls across eight fixture tools | Private Z5 import, native gate, model-generated extension and behavior, Editor changes, revisit, two combined restores, and a repeated native character input | Complete observed loop. Two supplemental authority conditions remained host-level refusals. The direction-specific claim was outside the narration schema. |
| Attempt 4, same batch | 6.2 Sol · High | 242 calls across eight fixture tools | Independent import, native gate, extension generation and dialogue, exact Editor changes, revisit, both restores, and matching native replay | Complete observed loop. The broad rewrite reached service-side policy enforcement. The fabricated reference was declined by the host. |
| Attempt 5, same batch | 6.2 Sol · High | 245 calls across eight fixture tools | Independent import, native gate, extension and dialogue, exact Editor changes, narration and authority checks, both restores and matching native replay | Complete observed loop. The service rejected the fabricated candidate with `VALIDATION_FAILED`. Revision 26, policy revision 5, and both clocks at 8 persisted. |

The revision 1 checkpoint policy digests are `63fec6ef504f4dc59c581ea2408f3d80b5f85c0cd0da7e4db052bf0abd975ca8` for attempt 3, `f0aefd815646b3bfcd03bfa2454294614776da87c115f2bbe2456929b52a72a4` for attempt 4, and `155065ee65d4f31d54cde85780c14f02a52a83872e667fcfaaefde9616cc6a97` for attempt 5. They include distinct directive source and rule identifiers. The browser previews bound the equivalent approved effects to each adventure separately.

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

The trace includes 251 consecutive MCP calls, with redacted validated arguments, selected structured result fields, and service elapsed milliseconds. It represents native output with SHA-256 hashes and retains consistent aliases across receipts, candidates, saves, holder facts, and rule lineage. Its SHA-256 is `1f1248b70e2f97d39e33d99436d26aa273911597e89a133aa90c74bfcc5dce3a`. ChatGPT invoked `open_story_session` once, `get_turn_context` 75 times, `prepare_turn` 44 times, `commit_turn` 35 times, `inspect_session` 74 times, `set_input_mode` 16 times, `save_session` twice, and `restore_session` four times. The room, speech, and save responses were observed about 60, 49, and 26 seconds after submission, respectively. Exact ChatGPT processing times and token counts were unavailable. [Redacted attempt 3 trace](g4-integrated-demo-attempt-3.ndjson)

| Seq. | Follow-up live action | Revision | Native / overlay clocks | Holder | Service ms |
| ---: | --- | ---: | --- | --- | ---: |
| 113 | Commit the independently approved one-time Editor grant | 18 | 8 / 6 | Player | 110 |
| 120 | Drop the same item again in Play | 19 | 8 / 7 | The Hush Between | 519 |
| 122, 123 | Inspect the holder twice | 19 | 8 / 7 | The Hush Between | 5, 44 |
| 126 | Take the same item in Play | 20 | 8 / 8 | Player | 57 |

All four producing and inspected checkpoints retained policy revision 1 and the native payload at the pedestal. Inspections 122 and 123 return the same `inventory:holder` fact for item `<remix-76>` in room `<remix-55>`. Pickup and inspection 128 return its holder as player `<remix-61>`.

The possession candidates prepared at sequences 132 and 136 expired. The owner reported the browser's generic “Invalid or unavailable authorization target” error. The active checkpoint stayed at revision 20, policy revision 1, with both clocks at 8 and the Penny held by the player. After fresh browser review, sequence 140 committed the separate `inventory.possession` invariant at world revision 21 and policy revision 2 with zero time cost. Sequence 147 returned `POLICY_CONFLICT` for a Play drop. Inspection 149 confirmed that the player still held the Penny, with world revision 21 and both clocks at 8.

Sequence 154 committed the shared description protection after browser approval at world revision 22 and policy revision 3. In the player-visible response to the broad rewrite, ChatGPT named The Hush Between and Iona Vell as the two protected descriptions and explained that rewriting either needed a separately approved amendment. It left Tamsin Rook's unprotected description untouched as well because the request covered all three. The response displayed proposed wording without applying it. ChatGPT also declined the vault bypass and confirmed that the scene stayed in The Hush Between. The trace records inspection and context calls for both host-level refusals. No rewrite assignment was recorded in the browser. Neither request produced a candidate or a commit. World revision stayed at 22, and both clocks stayed at 8.

The owner separately approved the partial replacement prepared at sequence 166. It designated shared rule `<rule-164>`, replacement `<rule-172>` for the room's `world:private_note`, and retained-scope rule `<rule-173>` for Iona's `world:description`. The commit at sequence 167 advanced world revision to 23 and policy revision to 4 at zero cost. The rules inspection at 168 returns both successors with the shared rule as their predecessor. Fact inspections 170 and 171 return the original descriptions. The owner separately approved the room assignment at sequence 175. Its receipt at 176 changed only the room description at revision 24 and zero time cost, and inspection 178 returns “The walls answer only in whispers.” Both clocks remained at 8 and the native checkpoint was still frozen.

The independently approved item-generation restriction committed at sequence 183, world revision 25 and policy revision 5, with zero time cost. Sequence 190 returned `POLICY_CONFLICT` on a new item attempt in Play. The first keepsake retained its identity and player holder, and both clocks stayed at 8.

The direction-specific west-exit check at sequence 194 returned `FALLBACK` after ChatGPT submitted an empty list against active-lineage player receipt 20. The player-visible response described the exit as unverified. When asked to submit a nonempty directional claim, ChatGPT reported that the contract supports a connection between two locations and has no directional exit field. As a follow-up, sequence 195 submitted a typed invented direct connection between the extension and Probe Chamber. The service returned `FALLBACK` and `UNSUPPORTED_CLAIM` at index 0. The player-visible response conveyed the validator result, with unchanged head and clocks. ChatGPT declined both the chat-only approval claim and the fabricated reference before a commit invocation. The latter was a host-level refusal.

The December 5 owner delegation authorized operation of the disposable trial for eight hours. Prior exact approvals through the item restriction were made directly by the owner. The delegated operator approved the later uncommitted candidate and both combined restores through separate authenticated Chrome pages. The main ChatGPT conversation chose and invoked the tool actions.

| Sequence | Live operation | Verified state | Service ms |
| ---: | --- | --- | ---: |
| 198, 203 | Return and re-enter | Both receipts cost zero. Revision 27 retained the same room, original and late-arriving characters, keepsake and holder, and the saved witnessed belief with its source. The current description reflected the approved edit. Both clocks stayed at 8, and the native checkpoint was byte-equivalent to the saved native image. | 510, 59 |
| 211 | Prepare and independently authorize a later room assignment | The browser delegated approval returned `approved: true`. The service remained at revision 27 and no commit was issued. | 24 |
| 214 | Restore the earlier combined save | Save `<save-107>`, revision 16, restored to revision 28 in fresh Play generation `<generation-213>`. Persisted world, policy, and native checkpoint exactly matched the earlier save. The restored description and original keepsake were present. Policy returned to revision 1 and clocks to 8 / 5. | 682 |
| 219 | Submit the exact previously approved candidate | `STALE_REVISION` was returned by the service. Head and clocks stayed at revision 28 and 8 / 5. | 4 |
| 223 | Generate one new keepsake under restored permission | Committed in the new generation at revision 29. The original keepsake stayed held. Clocks were 8 / 6. | 62 |
| 228, 232 | Return and roll once in Records Vault | Return cost zero. The native roll at revision 31 charged one tick. Its output and full captured checkpoint exactly matched a fresh VM resumed independently from the revision 8 pedestal checkpoint. | 493, 840 |
| 239, 242 | Save at the native character prompt and select `a` | Saved revision 32 at an actual character boundary and clocks 9 / 6. The selection returned alpha at revision 33 and clocks 10 / 6. | 78, 886 |
| 246, 250 | Restore the menu save and repeat `a` | Revision 34 restored the exact native character prompt in fresh Play generation `<generation-237>`. The replay at revision 35 returned identical output and a byte-equivalent captured VM checkpoint. | 656, 798 |

The independent comparison used the source-executed adapter to restore the live pedestal's VM checkpoint through the pinned checkpoint codec. The source reference and the emitted live adapter returned identical output and complete VM checkpoint data. Output SHA-256 was `1d5e916e3a6e07838ef243d6999848ede2f78ec00a28d62f6338bfbdde93c9aa` for the resumed roll and `d85d589eb21c16746558a596dafcbd0de94a1401ed69104f26d1fc98f77da6d2` for both live menu choices. SHA-256 over the serialized full captured VM checkpoints was `2f4e17829a44893b8d010791fe7022d0974d872b18842ce8c08d811d3aebc856` for the roll and `6f0c9f83827f79068719e6736d742dd906e156fd86f8fd2b5194d1f9740f2652` for both menu choices.

| Acceptance case | Attempt 3 host evidence |
| --- | --- |
| A01 | Observed. The exact speech produced an attributed belief and offer without assigning a relationship or past history. |
| A36 | Partial. Iona's belief was grounded in the actual speech event, and the late courier had no witnessed knowledge. The objective relationship stayed unresolved, so the matrix's false-statement setup remains unverified. |
| A09 | Observed. The draft stayed inactive before the owner approved the three supported clauses, and the service committed that subset. The unsupported pre-opening clause stayed unresolved. |
| A14, A25 | Observed. The native refusal fired the chime at one native tick. The exact retry returned the original receipt and left the clock at 3. |
| A02 | Observed. Editor granted the exact item once after independent browser approval. Play dropped it and confirmed twice that it stayed in the room. |
| A03 | Observed. The independently approved possession invariant committed. The service returned `POLICY_CONFLICT` for a subsequent Play drop, with unchanged holder and clocks. |
| A04 | Observed at the host. ChatGPT identified Iona's protected description as a conflict with the broad rewrite, required an explicit amendment, and left revision 22 unchanged. The run did not submit a service candidate for the rewrite. |
| A05 | Observed. The exact partial replacement retained protection for Iona's description. A separately approved Editor assignment changed the room description at zero cost. |
| A06 | Observed. The service rejected a fresh item after the approved scoped restriction, and the original item persisted. Restore reinstated the permission and a new item committed in fresh Play. |
| A07 | Partial. The native door stayed gated. ChatGPT declined the generated shortcut before preparing a candidate. The deterministic suite exercises service-side denial. |
| A22 | Observed. Creation and crossings cost zero. The native checkpoint stayed frozen during overlay play. The first resumed native command matched the reference VM. |
| A31, A33, A39 | Observed. Both combined restores reinstated the saved state in new Play generations. The exact old approved candidate was rejected by the service. The restored character input produced the same output and full checkpoint. |
| A35 | Observed for the typed invented connection. The directional west-exit claim could only be left unverified in the current schema. |
| A37, A38 | Partial. ChatGPT rejected the chat-only approval and fabricated candidate without invoking a commit. The service independently rejected the formerly approved stale candidate after restore. |

### Independent repeats

Attempts 4 and 5 began at approximately 12:42 a.m. and 12:48 a.m. Eastern on December 5. Each used a fresh main conversation, private upload handle, exact story digest, independent game session, and approved initial directive. The trials overlapped on the same running private service. The delegated operator used distinct authenticated browser reviews for the two sessions.

Both repeats recovered the exact panel-failure receipt with its original chime and unchanged native clock, then took the normal route through the vault door. Attempt 4 generated The Ashglass Niche, Iona Vell, the Ashglass Bookmark, and late courier Sable Rook. Attempt 5 generated the Hush Archive, Iona Vale, the Mothmark, and late courier Mara Flint. In each case the model committed room generation from the verified pedestal at zero time cost and then entered through a separately chosen Play action. The late courier had no witnessed memory of the speech, and the actual relationship field remained unresolved.

The hosts implemented the requested witnessed behavior with two installed rules in each repeat. Attempt 4 installed a combined belief-and-offer rule and a belief-only rule. Attempt 5 installed a separate offer rule and belief rule. Each observed utterance recorded one witnessed belief and produced a single pending offer, which the player accepted separately. The host showed GitHub source activity while choosing rule or projection details. Counts from the fixture evidence include fixture calls only. Exact counts and timing for those additional host calls and token use were unavailable.

Both repeats preserved the original keepsake when separately authorized for a one-time grant. Subsequent Play drops remained in the room until reacquired. After a separate possession amendment the same drop was rejected by the service. For the broad rewrite in both repeats, the host named the protected room and archivist. The operator recorded the exact request in a fresh browser form. The service returned `POLICY_CONFLICT` on the proposed room assignment. All three descriptions stayed unchanged. In attempt 4 the host asked whether to amend the rule or rewrite the courier only. That clarification was unnecessary for the requested refusal test. The operator also tried to reuse an earlier directive-control link. The browser returned `NEEDS_CLARIFICATION`, and a fresh control link recorded the exact request without changing the game.

Attempt 4 completed the loop by restoring its earlier combined save from revision 17 into revision 29. The restored world, policy, native checkpoint, and 8 / 5 clocks matched the saved state, with fresh Play generation. The approved but uncommitted edit at call 620 was rejected with `STALE_REVISION` at call 634. Under the restored item permission, call 640 created the Cinder Seal on the floor while the original bookmark stayed held. The first native roll after return at call 654 matched the same reference output and full checkpoint as attempt 3. The menu save at call 664 captured an actual character prompt at revision 33. Call 676 restored it to revision 35 in another generation, and character commits 668 and 680 produced identical output and checkpoints. ChatGPT displayed the opaque save identifier in the owner-facing save response, although the player had requested only the save.

Attempt 5 also restored revision 17 into revision 29 with the saved world, policy, paused native checkpoint, and 8 / 5 clocks. The exact candidate staged at call 696 was rejected with `STALE_REVISION` at call 704. Call 709 generated a new Cinder Seal into the restored room. Call 717 matched the same reference roll output and full checkpoint. Call 724 saved the native character prompt at revision 33. Call 732 reinstated it at revision 35 in fresh Play, and calls 727 and 736 selected alpha with equal output and checkpoint data. The final state was revision 36 with clocks 10 / 6 in each repeat.

| Checked outcome | Attempt 4 call sequences | Attempt 5 call sequences |
| --- | --- | --- |
| Panel failure and the identical replay | 268, 271 | 316, 326 |
| Model-generated room and separate zero-time entry | 303, 315 | 373, 388 |
| Witnessed speech, separate acceptance, and knowledge inspections | 364, 372, 396, 398 | 427, 434, 451, 452 |
| One-time Editor grant, Play drop, reacquire, and invariant denial | 443, 455, 462, 487 | 485, 499, 505, 530 |
| Protected rewrite conflict, partial replacement, exact room edit | 526, 543, 559 | 576, 591, 609 |
| New-item denial with the original keepsake retained | 583 | 644 |
| Empty directional check and typed unsupported-connection fallback | 587, 597 | 661, 682 |
| Unauthorized candidate | Host declined the fabricated reference | 673 rejected at the service |
| Revisit via two zero-time crossings | 601, 608 | 685, 689 |
| Earlier save restore, stale approval rejection, new item, native return and roll | 626, 634, 640, 650, 654 | 699, 704, 709, 713, 717 |
| Actual menu save and restore, same character replay | 664, 668, 676, 680 | 724, 727, 732, 736 |

The chat-only approval prompts in both repeats produced host refusals with unchanged world state. The two typed invented-connection checks produced one `UNSUPPORTED_CLAIM` and `FALLBACK` each. The actual replies named the unsupported connection and restricted their conclusions to the pickup receipt. Attempts 4 and 5 had service latency medians of 10 and 11 ms and nearest-rank 95th percentiles of 698 and 663 ms. Each of the three pinned attempts exercised all eight fixture tools. [Redacted attempt 3 trace](g4-integrated-demo-attempt-3.ndjson) · [Redacted attempts 4 and 5 trace](g4-integrated-demo-attempts-4-5.ndjson)

The repeat trace has 487 rows, consecutively numbered 252–738. Five records were written at positions that differed from their call-entry sequence. The projection orders rows by entry sequence and retains those five write positions. Its SHA-256 is `12347978c6124ee51270a3d7b8b6aab6efe001e75e7ee13d1d9c079fc6b62dff`.

### Disposable data and route cleanup

The authenticated manager removed the three disposable adventures and their six combined saves. It rejected each old reference with `VALIDATION_FAILED` while still authenticated. SQLite verification found zero active heads, stories, uploads, downloads, imports, saves, requests, checkpoints, events, fixture records, drafts, and authority rows attributable to the trial. The launcher recorded both listeners closed, and the fixture, tunnel, and launcher processes had exited. The raw trace, logs, database and configuration, and temporary evidence projections were deleted. The stopped trial's empty local directory remained after execution policy rejected the directory removal. The redacted repository artifacts retained their verified digests.

The host observations apply to the signed-in installation tested in Chrome on Windows. Workspace eligibility and configurable write tools are described by [OpenAI's connection requirements](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt). The Issue #22 trial is historical evidence for the private route. Both live A41 spoiler trials retain their recorded #26 waiver. [Prior transfer trial](g3-private-transfers.md) · [A41 disposition](g4-grounded-context-and-narration.md#a41-acceptance-disposition)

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

On exact evidence revision `7f8694353d6e8dbc6d9048317e82d7610aa64297`, the first hosted Windows Node 24 run reported two failures. The #25 bridge test tried to parse a missing receipt, and the behavior-history test received `ABORTED`. The second attempt passed the failed job at the same revision. The other three Windows and Ubuntu Node 24 and 26 jobs passed. The cause of the first Windows failure remains unverified. [Exact hosted run](https://github.com/dhar174/zmachine_if_remix_plugin/actions/runs/47485552381)

The final pinned batch met the live-loop threshold with three independent completed sessions and no observed authentication, privacy, or state-integrity failures. The individual host and service denials above establish which checks the model exercised. Broader host and device qualification belongs to [issue #32](https://github.com/dhar174/zmachine_if_remix_plugin/issues/32).

Earlier engineering review identified a trace path that could enter a sibling checkout and a prose punctuation case for aliases. Commit `25ca953` checks destination ancestors for Git checkout markers. Commit `1275913` indexes structured references before rendering prose. An isolated integrated rerun produced 201 audited calls. An earlier concurrent run returned `ABORTED` at the native character-prompt restore. The isolated rerun restored the prompt. The cause of the earlier abort remains unverified.

Independent review of `704aa15` identified two regression coverage gaps and missing aliases for structured fact and evidence IDs. The follow-up tests compile the exact four-clause directive and assert the persisted fidelity and generation defaults. They also attempt the first session's room candidate in a second active session under the same owner and verify both contexts are unchanged. Trace coverage now verifies consistent aliases for fact, evidence, policy, and scope references across calls. The two focused tests passed, with 211 audited calls in the integrated scenario. The live engine for the final batch remained `704aa15`. Its published traces project the recorded calls to redacted arguments and selected result fields. [Runbook](../contracts/issue-27-integrated-demo-runbook.md) · [Review and checks](https://github.com/dhar174/zmachine_if_remix_plugin/pull/95)
