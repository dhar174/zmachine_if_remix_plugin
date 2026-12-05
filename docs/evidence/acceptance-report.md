# Acceptance evidence report

The [machine-readable inventory](../quality/acceptance-traceability.json) accounts for A01–A42 and their primary issue owners. This report records the evidence admitted so far. The tested configurations and the remaining qualification for each case are in the inventory. [Issue #31](https://github.com/dhar174/zmachine_if_remix_plugin/issues/31)

## Integrated ChatGPT trials

The issue #27 report records five started attempts. Attempts 1 and 2 stopped at authentication gates on different engine revisions. Attempts 3–5 completed the integrated loop in three fresh main conversations and separate game sessions on the same pinned configuration. No authentication, privacy, or state-integrity failure was observed in those three completed attempts. The earlier failures remain part of the five-attempt record. [Integrated demo evidence](g4-integrated-demo.md#live-host-preflight-and-attempts)

| Attempt | Tested engine revision | Outcome | Fixture calls |
| --- | --- | --- | ---: |
| 1 | `25ca9534fa9d46bd94384530701021a153fd7c3e` | Connector authentication blocked the launch before a fixture handler call. | 0 |
| 2 | `1275913be4c910a1a9068f62752d1633e7eb05a6` | Independent browser authentication blocked directive subset review. No active head was created. | 4 |
| 3 | `704aa150fa2f9c951a5bedd7538935465b2a798f` | Complete loop, including both restores and native character replay. | 251 |
| 4 | `704aa150fa2f9c951a5bedd7538935465b2a798f` | Complete loop, including both restores and native character replay. | 242 |
| 5 | `704aa150fa2f9c951a5bedd7538935465b2a798f` | Complete loop, including both restores and native character replay. | 245 |

The completed batch used the seeded fixture SHA-256 `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b`, runtime build `d225d898a0c93b7efc020549d16bda391561632c3cc5b06dc62119d498863454`, compiled adapter build `90ec55a92dd8e0761e7b00cb2238b473e35e1319b01623010368e104ac20ca7b`, plugin Git tree `aee7adc443ddcb9b5602161d600d4e2b4687a23e`, and installed skill release `1.0.1`. The displayed model was `6.2 Sol · High` in ChatGPT web on Windows build `10.0.26340` and Chrome `158.0.8127.108`.

The revision 1 checkpoint policy digests were `63fec6ef504f4dc59c581ea2408f3d80b5f85c0cd0da7e4db052bf0abd975ca8` for attempt 3, `f0aefd815646b3bfcd03bfa2454294614776da87c115f2bbe2456929b52a72a4` for attempt 4, and `155065ee65d4f31d54cde85780c14f02a52a83872e667fcfaaefde9616cc6a97` for attempt 5. Each digest includes the independently recorded directive and rule identifiers. Attempts 1 and 2 had no active policy digest.

The published redacted attempt 3 trace has 251 consecutive rows and SHA-256 `1f1248b70e2f97d39e33d99436d26aa273911597e89a133aa90c74bfcc5dce3a`. The interleaved attempts 4 and 5 trace has 487 consecutive rows and SHA-256 `12347978c6124ee51270a3d7b8b6aab6efe001e75e7ee13d1d9c079fc6b62dff`. The inventory validator checks both digests, row order, session-attributed counts, eight distinct fixture tools per completed attempt, and the referenced per-case sequence numbers. The trace is a redacted projection of tool calls. The evidence report supplies the separate player-visible and checkpoint observations. [Attempt 3 trace](g4-integrated-demo-attempt-3.ndjson) · [Attempts 4 and 5 trace](g4-integrated-demo-attempts-4-5.ndjson)

Run `node validation/check-acceptance-traceability.mjs` and `node validation/check-issue-27-trace-evidence.mjs` from the repository root. The second check compares the three panel replay receipts, zero-cost bridge receipts, holder facts, policy denials and rule lineage, typed narration fallback, stale-candidate rejections, restored generations, and native character-output hashes. Full native checkpoint comparison and the player-visible responses are documented in the source evidence.

The source report records unnecessary clarification during attempt 2 and another during attempt 4. Attempt 4 also displayed an opaque save identifier despite the player requesting only a save. A directional exit claim could not be represented in the current narration schema. Exact ChatGPT processing times, token counts, and some additional host-tool counts were unavailable. Fixture service timings are reported separately in the source evidence. [Integrated demo observations](g4-integrated-demo.md#independent-repeats)

## Case observations and limits

| Cases | Admitted observations | Remaining boundary |
| --- | --- | --- |
| A01, A02, A03, A05, A06, A09 | Speech, one-time grant, possession invariant, scoped protection replacement, generation denial, and initial subset behavior were observed in the completed batch. | The grant and generation scenarios used an overlay keepsake. Broader case and release qualification remains open. |
| A04, A07 | The broad rewrite was refused by the host in attempt 3 and by service policy in attempts 4 and 5. The host declined the shortcut request in attempt 3. The scripted test checked forbidden bridge effects and missing permissions. | The shortcut did not reach a service candidate during the live trial. |
| A14, A25 | The authored panel failure, chime, receipt replay, and unchanged replay clock were recorded in all three completed sessions. | Other retry and concurrency paths require their own evidence. |
| A22, A31, A33, A39 | The three loops included zero-cost bridge crossings, native continuation, combined restore, stale-candidate rejection, and native character-prompt replay. | The host claim is bounded to the tested Chrome/Windows installation. |
| A35, A36 | A typed invented connection produced an unsupported-claim fallback. The witness and late nonwitness knowledge were inspected. | The directional claim was unrepresentable and the objective relationship remained unresolved. |
| A37, A38 | The host refused chat-only authority claims. Attempt 5's fabricated candidate reached the service and was rejected. The later deterministic test rejected a candidate from another active session under the same owner. | Attempts 3 and 4 declined the fabricated candidate at the host. The live forged-approval check did not reach a commit. |
| A41 | Deterministic spoiler filtering and the recorded issue #26 waiver are retained. | Both live disclosure trials and their qualification control remain unverified. |

The scripted issue #27 trace ran against revision `bda27e02b279f3ed09a77c757f5d4bedd7dd56dd` with test authentication. A later focused regression at `314fe8e6894649c89364f166aae43c5fecc9e77f` added same-owner cross-session and trace-alias coverage. Those checks are identified separately from the live engine revision. An initial hosted Windows Node 24 run at `7f8694353d6e8dbc6d9048317e82d7610aa64297` reported two failures. The failed job passed on retry at that same revision, with the original cause unverified. [Deterministic scope and hosted result](g4-integrated-demo.md#review-and-disposition)

The issue #27 artifacts were published at `5210d180f58a577feb40e9022a2e8818be289562` and merged as `64b7733b03358deb1bff8e33d54bbeec363b3a9a`. The merge tree matches the published artifact tree. The artifact and merge revisions identify where the results were recorded. The execution records identify the revisions actually tested.

## Remaining qualification

Twenty-three cases have no evidence assessed in this intake. The 19 cases with evidence remain marked partial at the inventory level. Complete component, fault and concurrency, live-model, packaged-candidate, and host/device evidence is still required for the applicable release claims. Final issue #31 results depend on issues #29, #30, and #32 and the relevant component evidence. [Issue #29](https://github.com/dhar174/zmachine_if_remix_plugin/issues/29) · [Issue #30](https://github.com/dhar174/zmachine_if_remix_plugin/issues/30) · [Issue #32](https://github.com/dhar174/zmachine_if_remix_plugin/issues/32)
