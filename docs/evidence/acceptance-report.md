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

From an LF checkout, run `node validation/check-acceptance-traceability.mjs` and `node validation/check-issue-27-trace-evidence.mjs` at the repository root. The first command hashes the exact trace bytes. The engine CI runs its existing LF checkout normalization on a clean checkout before both checks on Windows and Ubuntu. The second check compares the three panel replay receipts, zero-cost bridge receipts, holder facts, policy denials and rule lineage, typed narration fallback, stale-candidate rejections, restored generations, and native character-output hashes. Full native checkpoint comparison and the player-visible responses are documented in the source evidence.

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

## Component and earlier host intake

At revision `6d0e8d350fbb3c34b22f85cbd095e88d7108b289`, 52 focused tests passed on Windows with Node 24.13.0. The count comprises 31 synthetic authorization and turn tests, 14 combined-restore tests, one seeded native sequence, one native invalid-save test, two native projection tests, and three synthetic bounded-rule tests. The combined-restore set includes eight process-death cases across synthetic and seeded native profiles. Exact commands, fixture identities and result limits are in the [component intake](acceptance-component-intake-2026-12-05.md).

| Cases | Component or earlier host observation | Remaining boundary |
| --- | --- | --- |
| A08, A10, A11, A12 | Unknown native objects and fields remained unresolved, startup mutation was refused, and synthetic authority rejected quoted mode commands and ambiguous mixed control. | The exact windowsill creation and live-model ambiguity scenarios need their own evaluation. |
| A13, A15, A16, A19, A23, A24, A32 | The seeded native sequence compared committed transcripts and checkpoints with a reference, discarded a staged turn, resumed a character input, distinguished same-name objects, preserved read-only inspection, stopped after a failed subturn, and refused native save/restore/undo/restart. | Qualification is limited to the registered fixture and legacy object identities. |
| A17, A18 | Unsupported native assignment and an altered fixture with the same release and serial were rejected. The exact-story read-only catalog is merged and its focused checks passed. The later #29 tests accepted one approved seeded relocation. | Other native edits and broader story compatibility remain open. |
| A21, A26–A30, A34 | Synthetic tests checked bounded rule cascades, duplicate and stale requests, authority rollback, and publication faults. Combined-restore interruption tests and corrupt native-image tests retained the appropriate active or restored head. | The recorded fault points and fixtures do not cover every possible runtime, storage failure, or final release candidate. |
| A40, A42 | Three issue #27 private imports were observed on ChatGPT web in Chrome. The earlier issue #22 web trial recorded bounded export/publication and unrelated-tool observations. | Android and other hosts remain unverified. The earlier A42 follow-up used a test-only response preload and lacked backend host traces. |

The inspector and hardening supplement records exact-story read-only checks and the open hardening draft's bounded resource and recovery results. The inspector registry rejects personality takeover, while A20's conflicting native NPC dialogue scenario remains unexercised. The hardening intake retains an earlier failed run whose source changed during execution and whose cause remains unverified. [Inspector and hardening intake](acceptance-draft-branches-2026-12-05.md)

The initial #29 candidate at `9d192f13fd2928e37a9b925e9c87be37bea15d8e` records four focused tests and a compiled-adapter smoke for the approved seeded brass-key relocation. A separate local #30 cancellation follow-up ran at `c2ea10c82299a3c7dd0f1fbe52edbbc6e95d5539`; its report is at `d93761b71cf0a94fd2c30e5f290b5ab8431397b5`. These are earlier bounded checks; the final combined #29/#30 candidate remains pending. [Native edit intake](acceptance-native-edit-intake-2026-12-05.md)

The #29 follow-up `f3e91bd5b4a420d0c5b3c50ed4eaafdd9deaac2a` added the focused protection and history checks identified during review. Its later head `368f4863ec12a27e0ce9da421b9c69e5055405d5` failed four hosted engine jobs on an unsupported timed-continuation rejection. The fix at `b5d399fee4160a38f8d7c1c9b4dcee917924933c` received coordinator-recorded author-separated review and passed 15 hosted checks. It merged as `155f765120d3ec894181ef4b341fc7af50c1f5dc` with the same tree. Seven selected tests also passed on this #31 branch merge. [Accepted native intake](acceptance-merged-native-2026-12-05.md)

The #30 report is published at `f0150be5ed72dddd18a6350ac7119dafbd3a0348`, and #32 records a compiled-service restore rehearsal on earlier staged source `03a1e21ab8e5cddcfd96fd818110e60ee78a9b22`. Those results remain separate from a final composed candidate and actual-host qualification. [Candidate revision follow-up](acceptance-revision-followup-2026-12-05.md)

The draft #30 source combined with accepted #29 at `a7553bb8c8d59d78fcaf8dc22c9b47ba153bc0ea` passed 16 selected Windows tests. The exact selection expression was not retained. A later full Windows Node 24.13.0 suite on the documentation-only head `ba01a83ac68486d26eb437fa97be859a346a7ae9` passed 171/171 according to the coordinator and all 15 hosted PR checks passed. Worker permission and fixture-level request controls have bounded earlier observations; corrected-head review, deployment controls, packaging, and device checks remain open. [Provisional hardening intake](acceptance-hardening-candidate-2026-12-05.md)

The #32 service-package preview used source `fd36a797376c8993fed693bd1c1eb699ab58662d` and checker `9dddef584e5e937b376e5c3c300df09bd63f9650`. Its Windows Node 24 and 26 local runs produced matching archives and exercised the installed compiled service with test identities. This is not a selected release candidate or actual-host evidence. [Package preview intake](acceptance-revision-followup-2026-12-05.md#local-hardened-service-package-preview)

The December 5 A40 discovery checkpoint for licensed composition `0a8d28734b133fd683c789532b565c2fe904dd0c` reached the private upload link in ChatGPT web on Windows Chrome. The existing installation showed four skills and eight tool controls. The trial expired at the owner sign-in gate, with zero uploads, stories, session heads, and requests in the final store. The installed app version was visible. The exact installed skill package and companion plugin archive were unverified. Private import and device qualification remain open. [Discovery and shutdown evidence](https://github.com/dhar174/zmachine_if_remix_plugin/blob/3b2addba44d2fe14d9d7cabe1277f2eaf3675b26/docs/evidence/release-readiness.md#december-5-licensed-package-discovery)

All 42 cases now have partial evidence. Their remaining case-specific gaps stay open in the inventory, including A20's native NPC dialogue conflict.

The traceability inventory remains at version 1.0.0 and records component evidence for each case. Case-level passes require a case-specific completion contract that identifies the required evidence layers and applicable host trials. Qualification version 2.0.0 binds future candidate results to individual package, compiled-service, model and host executions. The original #27 five-attempt cohort and both unrun #26 waivers remain fixed historical records.

## Confined native-worker retry

On December 5, the packaged native fixture from licensed composition `0a8d28734b133fd683c789532b565c2fe904dd0c` used compiled adapter `dcd0848a105798679f43c542a8402ea4df28cd1b7ced4aea843f2251430b4e49`. A dedicated loopback-only Linux Node 24.23.0 container ran the [resource fault probe](../../validation/probe-confined-native-retry.mjs) against the production turn coordinator and a disposable SQLite database. The probe injected a fixed busy loop before one native worker script started and verified a one-second soft and hard CPU limit for that launch. The worker exited on `SIGKILL` and the coordinator returned `ABORTED` with `same_request` after 2,011 ms, before its five-second deadline. No coordinator kill was requested and the cgroup OOM-kill counter stayed unchanged. The published head, checkpoint identities and digests, request receipt and claim, and event count survived unchanged across a coordinator reopen. The identical retry published one checkpoint and one receipt. Reopening again and replaying returned the same durable receipt. This contributes partial evidence to A25 and A28. The release deployment still needs a production supervisor that applies the chosen limits to workers. [Issue #101 probe history](https://github.com/dhar174/zmachine_if_remix_plugin/issues/101#resource-killed-worker-and-persisted-retry)

For reproduction, verify the licensed service archive has SHA-256 `ed84120f58bf0d79c8f3d234f458cb89c0a2fa967f895f7e021e4ab3e2d3abdd`. Extract it into a disposable directory and install the locked production dependencies offline using the [#32 package procedure](https://github.com/dhar174/zmachine_if_remix_plugin/blob/e655fd400a30a1e0ea7b1932a3249e172f63ada8/docs/contracts/issue-32-service-package-v1.md). Set `$stage` to the installed package's absolute path and run the following from the repository root in PowerShell. Mount only the named runtime directories. The SQLite database stays on the container's disposable tmpfs.

```powershell
Get-Content -Raw -LiteralPath 'validation/probe-confined-native-retry.mjs' | docker run --rm --pull never -i `
  --network none --cgroupns private --cpus 0.5 --memory 192m --memory-swap 192m --pids-limit 64 `
  --read-only --tmpfs '/tmp:rw,nosuid,nodev,noexec,size=48m,mode=1777' `
  --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges `
  --mount "type=bind,source=$stage/engine,target=/fixture/engine,readonly" `
  --mount "type=bind,source=$stage/experiments,target=/fixture/experiments,readonly" `
  --mount "type=bind,source=$stage/tests,target=/fixture/tests,readonly" `
  sha256:6bf06de8117fff9f34ff54aa84eac04906fef1af102cf31f1f685697afca887d `
  node --disable-warning=ExperimentalWarning --input-type=module -
```

## Qualification procedure audit

The [qualification inventory](../quality/acceptance-qualification.json) retains the ten targets and their case sets and evidence layers. Run `node validation/check-acceptance-traceability.mjs` to verify the trace references and hashes, then `node validation/check-acceptance-qualification.mjs` for the target summary. Pass `--json` to the qualification checker for machine-readable output. The checker verifies local reference existence, external reference syntax, and agreement between the selected candidate, evidence rows, and execution records. Read the pinned reports and independently confirm the actual observations before accepting results. The version 1.0.0 plan remains readable with its original restrictions.

For a version 2.0.0 package, compiled-restore, live-model or host result, put a dated execution in the traceability inventory and cite its ID from each applicable case's evidence. Record `qualification_target`, `observed_on` in UTC as `YYYY-MM-DD`, `tested_revision`, `artifact_revision`, and the pinned public `source_report`. Record `fixture_sha256`, `runtime_build`, `adapter_revision`, `service_archive_sha256`, and the exact selected `node_version` from the execution. Package, live-model and host results also bind `plugin_archive_sha256`. A package-and-install execution also matches the selected packaging `checker_revision` and `npm_version`. A compiled-service restore exercise can run directly against the service archive.

Engine, native relocation, and hardening results also need dated, revision-pinned executions. Record the `platform`, `node_version`, exact `commands`, `check_totals` for passed, failed and skipped checks, and `verified_cases` for each execution. Passes require a zero-failure result and an execution covering each assigned case. The full engine gate requires each Node 24 and 26 Windows and Ubuntu job to cover the entire assigned case set with zero skips. Each job records the commands `npm ci`, `npm run build`, `npm run typecheck`, `npm run lint`, `npm run test:schema`, and `npm test`, plus successful `build`, `typecheck`, `lint`, `schema`, and `test` steps in `check_steps`.

For actual clients, record `actual_host` and `host.surface` as `chatgpt_web`, `chatgpt_desktop`, or `chatgpt_android` with `client`, `client_version`, `os`, `os_version`, and `device`. Android requires `host.physical`, `host.device_kind` set to `physical`, and an observed Android OS with a consistent physical hardware description. Preserve the private upload consent evidence through redacted aliases in the pinned report. For each successful host execution, including each completed live loop, set these `host_checkpoints` from one hash-verified trace session:

| Checkpoint | Required references |
| --- | --- |
| `private_import` | The `sequence` and `launch_alias` of the successful `open_story_session` result for the pinned fixture digest, plus `browser_artifact` with its repository `artifact` path and `sha256`. |
| `editor_commit` | The `sequence` and `request_alias` of a successful Editor `commit_turn` receipt. |
| `save` | The `sequence` of the successful `save_session` result that created the save used in the restore. |
| `restore` | The `sequence` and `generation_alias` of the successful `restore_session` result and its new generation. |

The separate browser artifact is an object with `kind: "private_upload_approved"`, `authenticated_role: "owner"`, `launch_alias`, `story_sha256`, `tested_revision`, and `service_archive_sha256`. Record it only after observing the authenticated browser's approved private upload. Retain the redacted observation in the pinned report and omit the raw launch handle, private URLs, headers, and owner identifiers. The checker verifies the artifact hash and matches its launch and fixture to the service trace. It also compares the Editor request and receipt, saved head, restore request, and new and displaced heads within the observed session. Independent review confirms browser consent, the actual device, and the observed action effects against the report and receipts.

A model cohort records every attempt under one `cohort_id`. It holds the service Node version, client and device configuration, displayed model and setting, skill release, prompt digest, and policy-intent digest fixed. The target's `attempt_ids` lists every execution in the cohort. Each completed loop records `actual_model`, `full_loop`, the committed policy digest, the positive tool-call count, and its own `trace_id`. The three aliases `chat_alias`, `upload_alias`, and `trace_session` identify the conversation, private upload, and game session. Use forms such as `<chat-1>`, `<upload-1>`, and `<session-1>`. Assign aliases consistently across all trace files and reports for the cohort. Three independent completed loops require distinct aliases for all three resources, with zero reported hard failures across the attempts. Each set of parsed trace session rows belongs to one execution, even when the source trace file is renamed or uses different JSON whitespace or key order. Preserve unsuccessful attempts and unavailable telemetry in the dated reports. A target pass still requires passing evidence for every assigned case. The selected candidate remains unset and no candidate result has been promoted.

| Target | Procedure available now | Current disposition |
| --- | --- | --- |
| Candidate engine and hardening | The engine suite and selected hardening commands exist. Coverage must be reconciled with the integrated #29 and #30 code. | Blocked on the final candidate, remaining resource and isolation checks, and disposition of the earlier unstable native setup failure. |
| Native relocation | The accepted `b5d399f` #29 head provides seven selected tests and bounded fixture evidence, and all 15 hosted checks passed. | The final #29/#30 composition, broader native behavior, and applicable host/device qualification remain to be assessed. |
| Package and compiled restore | The #32 draft provides archive and service-stage commands and a tested compiled-entry restore harness. The complete listed checker commands require a separate #32 checkout at 8916d41; the earlier executed restore used checker a366ff2. | Candidate artifacts and a repeat against the hardened candidate are pending. |
| Live model and web host | The #27 runbook supplies the natural-language sequence and browser review checkpoints. The #32 host checklist covers additional host behavior. | Candidate-specific trials are pending. The A36 false-statement setup and directional narration claim remain unresolved. |
| Desktop and physical Android | The #32 checklist describes the observations to collect. | Client-specific procedures and actual-device results are not yet recorded. |
| A41 spoiler trials | The issue #26 evidence contains an optional trial protocol. | Both disclosure trials remain waived under #26 and unverified. |

## Remaining qualification

Complete component, fault and concurrency, live-model, packaged-candidate, and host/device evidence is still required for the applicable release claims. Final issue #31 results depend on issues #29, #30, and #32 and the relevant component evidence. [Issue #29](https://github.com/dhar174/zmachine_if_remix_plugin/issues/29) · [Issue #30](https://github.com/dhar174/zmachine_if_remix_plugin/issues/30) · [Issue #32](https://github.com/dhar174/zmachine_if_remix_plugin/issues/32)
