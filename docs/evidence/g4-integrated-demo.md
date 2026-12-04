# Issue #27 integrated demo evidence

Issue #27 requires an actual ChatGPT playthrough and three independent live attempts. The Windows Chrome preflight stopped at an authentication update for the installed private fixture. **Live attempts started: 0. Complete live loops: 0.** The seeded engineering regression uses the actual VM and test-authenticated MCP and browser endpoints. It supplies deterministic and adapter evidence for the approved scenario.

## Tested configuration

| Component | Value |
| --- | --- |
| Approved base | `c8c6c799497952e67048707d3b656e654f6e37e4` |
| Scripted trace revision | `bda27e02b279f3ed09a77c757f5d4bedd7dd56dd` |
| Regression correction | `d12afda442e168af6cef80d3516c15fcfe5e0c85` preserves the earlier Editor-authored room's rule action advertisement. |
| Plugin package Git tree | `aee7adc443ddcb9b5602161d600d4e2b4687a23e` |
| Seeded story SHA-256 | `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b` |
| Runtime build | `d225d898a0c93b7efc020549d16bda391561632c3cc5b06dc62119d498863454` |
| Adapter build | `d2db44d991a9baf29069424400c00e606984960db73e51601c4f82c477faf078` |
| Checkpoint format | `format:ifvms-v2` |
| Engine and packaged fixture contract | `1.0.0` |
| Local toolchain | Node `24.13.0`, npm `11.12.1` |
| Operator host | Windows build `10.0.26340`, Chrome `158.0.8127.108` |
| Signed-in ChatGPT web installation | Existing **ZIRP Issue 19 Fixture**, displayed version `1.0.0`, OAuth, development |
| Pinned demo package and write tools in ChatGPT | Unverified on the installed connection |
| Displayed live model and effort | Unavailable. No live game chat opened. |

## Live host preflight and attempts

On December 4, 2026, the signed-in Chrome plugin settings showed the previously used development installation. The connected primary account displayed **Authentication update required** and a **Reconnect** button. The preflight stopped at that screen. Authenticated catalog refresh, pinned skills, modern write actions, private upload, and independent browser approval through this installation remain unverified. The host supplied no tool events, service latency, tokens, live policy digest, or game output to assess. No live service, tunnel, upload, or disposable game was started for this preflight.

| Observation | Model | Tool calls | Game stages | Result |
| --- | --- | --- | --- | --- |
| Chrome plugin settings preflight | Unavailable | 0 | None | Authentication update required |
| Independent live attempts 1, 2 and 3 | Unavailable | None | None | Unstarted at the preflight gate |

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

The live authentication gate prevents acceptance. The project requires an independent review of the exact revision and evidence. Codex has the [documented read-only admission limit](../agents/codex-agents.md). Antigravity CLI 1.5.19's agent list did not expose the acceptance reviewer and a direct role-admission check returned HTTP 429 for the individual quota. No substantive independent review ran. Issue #27 and the G4 tracker remain open. The [runbook](../contracts/issue-27-integrated-demo-runbook.md) records the approved prompts, browser approvals, evidence, and cleanup for resumption.
