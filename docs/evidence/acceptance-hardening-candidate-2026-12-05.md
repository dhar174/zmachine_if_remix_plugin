# Provisional hardening composition intake

The draft #30 branch combines the accepted #29 merge `155f765120d3ec894181ef4b341fc7af50c1f5dc` with worker filesystem-permission controls and request windows. The actual composition commit is `a7553bb8c8d59d78fcaf8dc22c9b47ba153bc0ea`. The next commit `ba01a83ac68486d26eb437fa97be859a346a7ae9` changes only the threat-model document, not the engine or tests. Its source report transcribes the #29 merge hash incorrectly; the two parents of the composition were independently checked in Git. [Draft PR #96](https://github.com/dhar174/zmachine_if_remix_plugin/pull/96) · [Threat-model report](https://github.com/dhar174/zmachine_if_remix_plugin/blob/ba01a83ac68486d26eb437fa97be859a346a7ae9/docs/security/threat-model.md)

On Windows Node 24.13.0, 16 selected integration and security cases passed on the composition. They included the authenticated #27 fixture loop, #28 inspection, #29 relocation and previous-build archive compatibility, invalid native-save rejection, authentication, cancellation, and request-window cases. The precise selection expression for that 16-case run was not retained. The coordinator separately reports the complete engine suite at `ba01a83ac68486d26eb437fa97be859a346a7ae9` passed 171/171 with no skips using:

```powershell
node --disable-warning=ExperimentalWarning --test --test-concurrency=2 'tests/*.test.ts'
```

This full-suite observation is from the coordinator's command output on Windows Node 24.13.0. The command runs from `engine/`. It does not supply a live-host result. The guarded fixture's source adapter SHA-256 is `2f317751bc0e19a4d58cf53ec0e9d1564d273282ce7368341e210d85028c7724`, compiled adapter SHA-256 is `dcd0848a105798679f43c542a8402ea4df28cd1b7ced4aea843f2251430b4e49`, and fixture SHA-256 is `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b`.

## Separate earlier control checks

At guarded source `33a144c8fda27148008a99b2886795ff817ee842`, the report records 13 selected tests, nine schema cases, build, typecheck, lint, compiled recapture smoke, and a zero-finding npm audit on Windows Node 24.13.0. The recorded worker probe observed the actual Node launch options permitting the worker and seeded fixture reads while reporting an unlisted read, write and subprocess permission unavailable. Aborting native recreation preserved the image and later recreation succeeded. The source report includes the selected-test command. [Guarded-source report](https://github.com/dhar174/zmachine_if_remix_plugin/blob/33a144c8fda27148008a99b2886795ff817ee842/docs/security/threat-model.md#native-worker-filesystem-permission-control)

At request-budget source `6b886d68e5c6391f142857050cc480e525ae2002`, the report records two focused tests on Windows Node 24.13.0 and 26.0.0. Independent 10-second monotonic windows permit up to 300 MCP and 120 browser/control requests per fixture service, with 429 and Retry-After after exhaustion; origin rejection precedes the budgets, while accepted-origin protected-resource metadata remains available. Counters aggregate callers, reset on restart and allow adjacent-window bursts. [Request tests](https://github.com/dhar174/zmachine_if_remix_plugin/blob/6b886d68e5c6391f142857050cc480e525ae2002/engine/tests/security-request-budget.test.ts) · [Rate observations](https://github.com/dhar174/zmachine_if_remix_plugin/blob/ba01a83ac68486d26eb437fa97be859a346a7ae9/docs/security/threat-model.md#http-request-rates)

All 15 hosted PR checks passed at the documentation head ba01a83ac68486d26eb437fa97be859a346a7ae9, including Node 24 and 26 on Windows and Ubuntu. Limited independent source review reported the incorrect #29 merge reference and no behavioral finding; review of a corrected head is pending. [Hosted engine workflow](https://github.com/dhar174/zmachine_if_remix_plugin/actions/runs/47551244872)

These checks concern Node's permission model for the fixed trusted worker and a single fixture-service instance. They do not establish a hostile-code security boundary, OS-level filesystem or network isolation, an entire-process memory limit, deployed edge rate controls, or per-user fairness. The earlier broad 155/156 run on changing source and its unverified cause remain recorded separately. The corrected candidate's final review and checks, later SQLite fault regression, packaged rehearsal, and actual host/device qualification are not established by this intake.

## SQLite publication fault

At tested revision `e5fb9a46e1b872a87bb16e78e23399211e11803f`, a test-only SQLite trigger aborts the receipt write after the transaction has attempted its head, event and authority updates. On Windows, the focused test passed 1/1 on Node 24.13.0 and 1/1 on Node 26.0.0; on Node 24 the original A30 case and this test passed 2/2 together. The test compares the previously committed head, event, receipt, authority and request rows; collects the one staged orphan; removes the trigger; then checks that the identical approved request commits once and its receipt replays exactly. These are fixture-level fault and retry observations, not a proof for all storage failures. [Test source](https://github.com/dhar174/zmachine_if_remix_plugin/blob/e5fb9a46e1b872a87bb16e78e23399211e11803f/engine/tests/turn-service.test.ts) · [Later threat-model report](https://github.com/dhar174/zmachine_if_remix_plugin/blob/fd36a797376c8993fed693bd1c1eb699ab58662d/docs/security/threat-model.md#sqlite-write-failure-during-publication)

From `engine/` at the tested revision, the source report gives the combined Node 24 command:

```powershell
node --disable-warning=ExperimentalWarning --test --test-name-pattern 'A30 a verified|SQLite receipt write failure' tests/turn-service.test.ts
```

The result is attached to `e5fb9a46e1b872a87bb16e78e23399211e11803f`; the later source report is `fd36a797376c8993fed693bd1c1eb699ab58662d`. It does not by itself qualify that later head, a packaged candidate, or a host/device.
