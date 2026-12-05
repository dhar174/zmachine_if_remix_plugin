# Fixture trust boundaries

The initial inventory covered the authenticated fixture engine at `c8c6c799497952e67048707d3b656e654f6e37e4`. The follow-up examines `440bce18258d5bf788e2aa46e46e4299b5435136` and the changes accompanying this document. The protected assets include private uploads and saves, owner identity, committed history, policy and approvals, and the native checkpoint. [Issue #30](https://github.com/dhar174/zmachine_if_remix_plugin/issues/30)

| Boundary | Current control | Initial verification |
| --- | --- | --- |
| Chat host to fixture MCP | Authenticated requests carry the owner identity. The HTTP service caps bodies at 128 KiB and headers at 16 KiB and configures request and header timeouts of 15 and 10 seconds. | The focused HTTP test passed and checks unsupported methods and oversized requests. See `engine/src/mcp/server.ts` and `engine/tests/fixture-mcp.test.ts`. |
| Identity provider to browser session | JWT verification checks the issuer, audience, algorithm, timestamps, and allowed owner. An independent browser session is bound through an authorization flow with PKCE and nonce. The code caps the combined pending flows and active token exchanges at 20, caps sessions at 20, limits an identity-provider response to 16 KiB, and gives the upstream exchange a 5,000 ms timeout. | The signed-token tests and `engine/tests/security-auth.test.ts` exercise selected rejection, capacity and expiry paths. See `engine/src/mcp/auth.ts`. |
| Model proposal to owner decision | Authenticated browser review displays the exact diff. Candidate authority is bound to the operation and scope. Restore and mode or scope changes can revoke prior grants. | All seven tests in `engine/tests/authorization.test.ts` passed. They include exact-review and revocation assertions. |
| Candidate to turn execution | The engine defines caps of 32 operations, 32 events, 65,536 output bytes, and 1,048,576 checkpoint bytes, with a 5,000 ms turn budget. Bounded behavior supports up to 32 installed rules, depth 8, and 128 evaluations. | See `engine/src/turn/limits.ts` and `engine/src/world/rule-contracts.ts`. Focused coordinator and world tests below cover budget rejection, retry, and bounded cascades. |
| Native story to interpreter process | The executor starts a separate Node process with an empty environment and a 128 MiB V8 old-space setting. It limits worker input and output and requests termination on abort. The worker validates story bytes and checks the captured result. | See `engine/src/native/executor.ts` and `engine/src/native/worker.ts`. The V8 setting does not bound total process memory. The inspected code does not establish filesystem or network isolation. |
| Private upload and portable save | Authenticated browser transfers and signed portable saves are covered by the existing private transfer contract. | The earlier browser trial and its scope are documented in [private transfers](../evidence/g3-private-transfers.md). |
| Portable archive to stored session | An HMAC and owner-bound history validation precede import. Private upload entries carry an owner, purpose, and expiry. The browser endpoint checks consent and its request limit. | See `engine/src/fixture/portable-session.ts`, `engine/src/turn/sqlite-turns.ts`, and `engine/src/auth/browser-control.ts`. Storage access and retention require deployment-specific review. |
| Output and diagnostic logs | Fixture tool results are schema-validated. The optional status audit in the startup path emits tool names and statuses. The opt-in fixture demo trace records structured arguments and results with pattern-based redaction and is created outside Git worktrees. | See `engine/src/mcp/server.ts`, `engine/src/mcp/start.ts`, and `engine/src/mcp/demo-trace.ts`. Redaction does not establish that arbitrary story text or other private content is removed. Review every enabled deployment log and artifact before treating it as safe to publish. |

The authorization suite and focused HTTP test ran on Windows with Node 24.13.0 for the initial inventory. The additional `node --test tests/security-auth.test.ts` cases exercise expiry at the browser session and identity-token bounds, duplicate cookies, separate browser and bearer credentials, recovery after the 20-flow capacity is reached, rejection and recovery after an oversized identity-provider response, replay denial during an exchange, and capacity release after the exchange succeeds or fails. Before the capacity change, the new pending-exchange test failed because a new login was accepted with 19 pending flows and one exchange already running.

On the earlier lockfile, `npm audit --json` reported eight development-dependency findings, including one classified critical for `cross-spawn@7.0.6` through ESLint. That command exited 1, while `npm audit --omit=dev --json` exited 0. The follow-up updates the pinned `typescript-eslint` development dependency to 8.74.0 and resolves `cross-spawn` to 7.1.2 and its affected `minimatch` path to 11.0.10. After `npm ci`, npm reported zero findings on December 5, 2026. Audit results are time-sensitive. [cross-spawn advisory](https://github.com/advisories/GHSA-w3gc-668g-rf8f) · [minimatch advisory](https://github.com/advisories/GHSA-c859-jr93-m5j4)

## Focused resource and recovery evidence

The following commands ran locally on Windows with Node 24.13.0 against commit `6a50cc8ce9011a5aea8e16fa8e3b8db193474b25`. The coordinator and world cases use synthetic fixtures and SQLite. The process-kill cases stop actual test child processes at publication boundaries.

Nine coordinator cases passed. Cancellation preserved the head. Event, output and checkpoint limits rejected work. A timed-out request retried. Process death before publication preserved the prior state and after publication preserved the receipt.

```powershell
node --test --test-name-pattern 'inspection and clarification|execution budget and corrupt checkpoints|storage version, output size and checkpoint size|cooperative deadline|A28–A29 process kill|A30 a process kill' tests/turn-service.test.ts
```

Four world cases passed. Planning and publication deadlines rejected without publishing partial effects. The bounded cascade cases enforced depth, operation and evaluation limits. Publication fault recovery yielded one outcome and replayable receipt.

```powershell
node --test --test-name-pattern 'policy planning stops|one monotonic turn deadline|A21 offer cascades|world publication faults' tests/world.test.ts
```

The native-backed restore case passed. It reached the before-checkpoint interruption and recovered in isolation.

```powershell
node --test --test-name-pattern 'combined restore process death at before_checkpoint \(native-z5\)' tests/fixture-mcp.test.ts
```

An earlier broad `npm test` run began against an uncommitted working tree based on `440bce18258d5bf788e2aa46e46e4299b5435136`. A type-only source edit and a test assertion were made before the run finished, so it did not test a stable revision. It reported 155 passes and one failure. The `before_checkpoint (native-z5)` case failed while reading a missing receipt from its setup move at `tests/fixture-mcp.test.ts:2096`, before the intended process interruption. The setup result did not include a captured status, so its cause is unverified. The isolated rerun above passed on the committed source. A complete suite on a stable final revision remains to be established.

After merging main at `9c4906d2f40ee05015234101c1a908ae0a825fc6`, the following focused test ran on Windows with Node 24.13.0 against `c2ea10c82299a3c7dd0f1fbe52edbbc6e95d5539`. All seven cases passed.

```powershell
node --test --test-concurrency=1 tests/security-native-recovery.test.ts tests/native-adapter.test.ts tests/native-inspector.test.ts
```

The new recovery case calls the actual native executor with a seeded fixture image. A signal aborted before recreation returned `ABORTED` with the image unchanged and no increase in Node's active `ProcessWrap` count. Starting another recreation produced one additional active process handle. Aborting that request returned `ABORTED`, preserved the image, and returned the active count to at most its prior value on the next event-loop turn. A fresh recreation then succeeded with the same image. The existing adapter and inspector cases checked native checkpoint recreation and the supported read-only projection. These observations concern the tested process handles and fixture paths. They do not establish filesystem or network isolation, a total-process memory bound, or behavior on other Node versions or platforms.

## Provisional native relocation candidate check

The #29 candidate `9d192f13fd2928e37a9b925e9c87be37bea15d8e` was composed with #30 source `d93761b71cf0a94fd2c30e5f290b5ab8431397b5` in a detached disposable checkout. The resulting tree was `313f1b1b0b16bfaee464c8baa1e2d8de134f7ea7`, also produced by `git merge-tree --write-tree` on those two revisions. This is a provisional cross-check of the candidate and does not add it to the #30 branch.

On Windows with Node 24.13.0, a clean `npm ci` completed with zero audit findings. The following command passed five selected cases.

```powershell
node --disable-warning=ExperimentalWarning --test --test-concurrency=1 --test-name-pattern '#29|aborted native recreation|in-flight token exchanges' tests/fixture-mcp.test.ts tests/native-relocation.test.ts tests/security-native-recovery.test.ts tests/security-auth.test.ts
```

The authenticated relocation case exercised Editor approval, owner and payload checks, an existing scoped native-holder protection, interrupted publication, exact retry, and combined restore. The two relocation adapter cases exercised the seeded state and supported story, build, and input boundaries. The #30 cases checked token-exchange capacity and native recreation cancellation. These are local deterministic tests against the composed source and do not establish a live host or release result.

Static review identified an unresolved identity-mapping question for protected scopes. Native inspection and the relocation request expose story-qualified object IDs, while the policy effect uses the corresponding legacy object ID and scope matching compares entity IDs literally. The exercised native-holder protection uses the legacy ID. Equivalence for an approved protection scoped to the story-qualified ID has not been established and is being reviewed under #29. See `engine/src/native/inspector.ts`, `engine/src/native/relocation.ts`, and `engine/src/policy/policy-resolver.ts`.

Release qualification still needs evidence for resource isolation, CPU and memory containment, request-rate controls, malicious story and model content, the full transfer and recovery threat cases, and the complete supported release configuration. Review the native mutation boundary against the version delivered by issue #29. [Issue #29](https://github.com/dhar174/zmachine_if_remix_plugin/issues/29)
