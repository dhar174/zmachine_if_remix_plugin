# Acceptance evidence intake

The [traceability inventory](../quality/acceptance-traceability.json) starts from the acceptance matrix and the primary ownership map in [issue #31](https://github.com/dhar174/zmachine_if_remix_plugin/issues/31). Its case-level statuses describe evidence attached to this inventory. A `not_run` status means the case has not yet been assessed in this intake and does not establish that no earlier test exists. A `partial` status identifies a bounded observation while product-level qualification remains open.

## A22

On December 5, 2026, the focused bridge regression ran on Windows at source revision `c8c6c799497952e67048707d3b656e654f6e37e4` using Node 24.13.0 and npm 11.12.1. The engine lockfile SHA-256 was `667aa12e9868fcbabcddbfbf7d51941d483dd261166f553c6c7376d8f046287e`.

```text
cd engine
npm ci
node --disable-warning=ExperimentalWarning --test --test-name-pattern '#25 crosses the pedestal' tests/fixture-mcp.test.ts
```

The focused command exited zero and reported three tests passed, zero failed and zero skipped. It ran the parent bridge scenario and its two nested checks. The seeded Z5 digest was `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b`. The pinned interpreter revision was `6ac63e6b61144d4353a168df16c4ad5c22526f88`, its runtime build was `d225d898a0c93b7efc020549d16bda391561632c3cc5b06dc62119d498863454`, and the source adapter build was `d2db44d991a9baf29069424400c00e606984960db73e51601c4f82c477faf078`. The policy digest was not captured.

The [bridge evidence](g4-native-extension-bridge.md) describes the asserted zero-cost entry, inspection, Editor assignment, return and repeat entry, the overlay speech tick, and the comparison with a direct VM continuation. This is local deterministic and adapter evidence. The model, skill release, and host/device trials are outside this run. The dependency install reported eight audit findings, including one classified critical, for separate review.

## A41

The [grounded-context evidence](g4-grounded-context-and-narration.md#deterministic-and-adapter-evidence) records deterministic hidden-state filtering and a simulated unsupported knowledge claim. It identifies the seeded fixture and the exact command and reports a rerun at merge revision `29ac6c7dbf5c140ad5c9aa7d0c2f94c943008ba8` with 24 focused tests, 149 full engine tests and nine schema tests passing. The historical report did not capture the exact policy or adapter digest for this intake.

The owner waived the two live spoiler trials for issue #26 under the recorded review condition. The hidden-state and prior-knowledge disclosure conditions each recorded zero of three planned prompts. The prior-knowledge control recorded zero of one. Live behavior remains unverified for both conditions. The waiver and its scope are recorded in the [A41 disposition](g4-grounded-context-and-narration.md#a41-acceptance-disposition).

## Remaining intake

At the first intake, the other 40 rows had no evidence attached. The later [acceptance report](acceptance-report.md) records the issue #27 intake and remaining gaps. Final traceability requires the component evidence and the separate deterministic, native adapter, fault/concurrency, actual-model and host/device results specified in issue #31. Acceptance for an individual case remains a separate decision from the results recorded here.
