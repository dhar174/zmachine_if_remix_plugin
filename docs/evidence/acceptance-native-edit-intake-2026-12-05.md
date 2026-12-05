# Native relocation and cancellation intake

## Initial native relocation candidate

The initial issue #29 candidate at `9d192f13fd2928e37a9b925e9c87be37bea15d8e` covers one approved Editor action. It moves the seeded fixture's brass key from the player to the Probe Chamber floor at the supported native line prompt while the vault gate is locked and closed. The candidate report records four selected tests, build, typecheck, lint, nine schema tests, and a compiled-adapter smoke as passing on Windows with Node 24.13.0. The source adapter build was `ea26fcf8ab5b8b423aab07cc0199ad64aecd34c92db928999a2bb32c8d40c397` and the compiled adapter build was `d9d0fccdeb3a9f8cf03a286cd13627c2937ef692429c09f508349d920f72c1f7`. [Capability evidence at the candidate revision](https://github.com/dhar174/zmachine_if_remix_plugin/blob/9d192f13fd2928e37a9b925e9c87be37bea15d8e/docs/capabilities/seeded-brass-key-relocation.md)

The authenticated MCP test records exact owner approval, unchanged clocks, a single durable receipt after concurrent retries, and the original parser's inventory and subsequent take behavior. It checks protected and unsupported destinations, story identity, staged and publication interruptions, an earlier combined restore, stale-candidate denial, signed portable import, and a contradictory signed transition rejected at decoding. The source report limits those observations to the fixture and test routes. [Draft PR #100](https://github.com/dhar174/zmachine_if_remix_plugin/pull/100)

The scenario uses a native line prompt and a specific key and destination. It does not establish general native relocation, personality takeover, a conflicting native NPC routine, or physical-host behavior. All 15 hosted checks succeeded at that initial draft head. Independent review and final composed-candidate checks were pending at that stage. The later accepted head and review are recorded separately; final composition is still open. [PR #100](https://github.com/dhar174/zmachine_if_remix_plugin/pull/100) · [Accepted native intake](acceptance-merged-native-2026-12-05.md)

## Native cancellation follow-up

The local issue #30 follow-up records seven focused tests passing on Windows with Node 24.13.0 at tested source revision `c2ea10c82299a3c7dd0f1fbe52edbbc6e95d5539`. Its report was added at local commit `d93761b71cf0a94fd2c30e5f290b5ab8431397b5`. The new case aborts native checkpoint recreation before and during a child process, checks the image and observed process-handle count, and succeeds on a fresh recreation. The other selected cases cover the native adapter and inspector.

Run the focused follow-up from `engine/` at the tested source revision.

```powershell
node --test --test-concurrency=1 tests/security-native-recovery.test.ts tests/native-adapter.test.ts tests/native-inspector.test.ts
```

The exact local report can be read with `git show d93761b71cf0a94fd2c30e5f290b5ab8431397b5:docs/security/threat-model.md` while that object is available. It was not yet the published PR #96 head when this intake was prepared. The result is bounded to the fixture, platform, Node version, and observed process handles. It does not establish complete memory, filesystem, or network isolation. The separate earlier broad-run failure remains recorded in the [hardening intake](acceptance-draft-branches-2026-12-05.md#trust-boundary-controls).

The cancellation report was subsequently published as part of the #30 evidence at `f0150be5ed72dddd18a6350ac7119dafbd3a0348`. The test revision remains `c2ea10c82299a3c7dd0f1fbe52edbbc6e95d5539`. [Published hardening evidence](https://github.com/dhar174/zmachine_if_remix_plugin/blob/f0150be5ed72dddd18a6350ac7119dafbd3a0348/docs/security/threat-model.md)
