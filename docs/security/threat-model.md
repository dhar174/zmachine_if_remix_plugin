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

An earlier broad `npm test` run began against an uncommitted working tree based on `440bce18258d5bf788e2aa46e46e4299b5435136`. A type-only source edit and a test assertion were made before the run finished. It reported 155 passes and one failure. The `before_checkpoint (native-z5)` case failed while reading a missing receipt from its setup move at `tests/fixture-mcp.test.ts:2096`, before the intended process interruption. The setup result did not include a captured status, so its cause is unverified. The isolated rerun above passed on committed source. The later full-suite result below used the stable composed revision.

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

Static review of that initial candidate identified an identity-mapping question for protected scopes. Native inspection and the relocation request exposed story-qualified object IDs, while the policy effect used the legacy object ID and scope matching compared entity IDs literally. The exercised native-holder protection used the legacy ID.

The follow-up candidate `f3e91bd5b4a420d0c5b3c50ed4eaafdd9deaac2a` adds matching between those fixture IDs. Its authenticated case checks holder and container protections using qualified and legacy scopes, including ordinary native drop and gallery implicit take. It also checks historical policy and producing identity for signed relocation histories. With #30 at `f0150be5ed72dddd18a6350ac7119dafbd3a0348`, the detached composition tree `6f72139ea57ba842d957283484cc299f37d2d30c` passed 18 selected cases on Windows Node 24.13.0.

Candidate `d00acce48c97cdecb6a31b00d9a0c1659d0dfb42` adds native key-parent and container-list consistency checks. Composed with the same #30 revision, its tree `ad050146acc17ef7210ec5f5f8a513c7d00d655e` passed 19 selected cases using the command below. Five additional world budget and recovery cases and six authentication, worker recovery and adapter cases passed. Build, typecheck, lint, and nine schema cases passed on the composition. These are focused checks of the stated revisions, and #29 acceptance and integration remain separate.

```powershell
node --disable-warning=ExperimentalWarning --test --test-concurrency=1 --test-name-pattern '#29|authenticated native object inspection|fixture inspector|fixture inspection|aborted native recreation|in-flight token exchanges|inspection and clarification|execution budget and corrupt checkpoints|cooperative deadline|A28–A29 process kill' tests/fixture-mcp.test.ts tests/native-relocation.test.ts tests/native-inspector.test.ts tests/security-native-recovery.test.ts tests/security-auth.test.ts tests/turn-service.test.ts
node --disable-warning=ExperimentalWarning --test --test-concurrency=1 --test-name-pattern 'policy planning stops|one monotonic turn deadline|A21 offer cascades|world publication faults|A19/A30 generated identities' tests/world.test.ts
node --disable-warning=ExperimentalWarning --test --test-concurrency=1 tests/security-auth.test.ts tests/security-native-recovery.test.ts tests/native-adapter.test.ts
```

## Native worker filesystem-permission feasibility

The `f3e91bd` and `d00acce` compositions were checked in the disposable Windows checkout. A child process was started with `--permission`, the existing `--max-old-space-size=128`, an empty environment, and six explicit absolute `--allow-fs-read` grants. The grants correspond to the following checkout paths.

- `engine/src` for the source worker, or `engine/dist` for the compiled worker
- `engine/node_modules`
- `engine/package.json`
- `experiments/vm-checkpoint`
- `experiments/vm-io`
- `tests/fixtures/zmachine`

No filesystem-write or child-process grant was supplied to the worker. On Node 24.13.0 and 26.0.0, source and compiled workers with those flags matched unrestricted worker identity, fingerprint, and full checkpoint for bootstrap, ordinary key take, relocation, and recreation. Both the bundled seeded story and the same fixture bytes supplied to the worker were exercised. Runtime permission queries reported the worker file readable, an unlisted checkout file unreadable, and write and child-process permissions unavailable. The four runtime and code-form combinations passed on both candidate trees.

For the `d00acce` composition, the fixture SHA-256 was `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b`, the runtime build was `d225d898a0c93b7efc020549d16bda391561632c3cc5b06dc62119d498863454`, the source adapter was `6b80b698c07b7134aecbdb52d1980dba145ace47c08394e4564f1082d99b47bf`, and the compiled adapter was `87d561a6cdc712dd6250b8baef969785ff8b9b5324b9eea18c8779aa546cd5d0`. The compiled worker was built in the checkout. An installed package and other hosts were not exercised.

At that revision, the fixture worker still used its original launch settings. The feasibility check applied Node permissions separately. The allowed directories were recursive. Node describes its permission model as a safeguard for trusted code. The Node 24 documentation does not list network access among its restricted resources. The Node 26 documentation describes a network permission, which this check did not exercise. OS-level filesystem and network isolation and a total-process memory limit remain unverified. [Node 24 permissions](https://nodejs.org/download/release/v24.13.0/docs/api/permissions.html) · [Node 26 permissions](https://nodejs.org/api/permissions.html)

Release qualification still needs deployment evidence for resource isolation, CPU and memory containment, network-edge request controls, and hostile story or model content, transfer, and recovery in the supported host configuration. The accepted #29 composition appears below. [Issue #29](https://github.com/dhar174/zmachine_if_remix_plugin/issues/29)

## Native worker filesystem permission control

The fixture coordinator starts native workers with the Node permission model, the existing 128 MiB V8 old-space setting, an empty environment, and the existing bounded standard I/O. The read allowlist covers the source or compiled engine directory, its installed dependencies and package metadata, the pinned interpreter and checkpoint support, and the bundled seeded Z5 file. The process is granted no filesystem writes, subprocess creation, native addons, or worker-thread access through this permission model. The exact upload bytes travel over standard input. Keep private service configuration and SQLite state outside the granted code and fixture locations.

The native worker checks the story version and digest before opening or restoring the VM. The coordinator uses the existing 5,000 ms turn budget across execution and verification, with a 1,048,576-byte worker request and response limit. Authoritative native output is capped at 65,536 bytes. The coordinator stops a worker whose separate stderr stream exceeds 16,384 bytes and returns `ABORTED` with retry hint `same_request`. At or below that limit, any stderr still invalidates the response with `CAPABILITY_MISSING` for an ordinary exit. Player-visible errors omit worker diagnostics. These limits measure elapsed time and transported data. An interpreter instruction counter, an OS CPU or memory quota, and isolation for arbitrary stories still require their own verification.

The transport change produces a new adapter fingerprint. Existing saves and receipts for the immediately preceding adapter keep their recorded fingerprints. The compatibility check binds its exact source and compiled fingerprints to the same story, runtime, and checkpoint codec. Existing saves can still use seeded inspection and pedestal crossings, restore or import combined history, and validate a previously recorded relocation receipt. A new native relocation still requires the current adapter identity. The native worker validates the VM checkpoint on restore and Play continuation. [Producing source](https://github.com/dhar174/zmachine_if_remix_plugin/blob/d2b2d0a46a7db4893abebf416663a0d36cf61c06/engine/src/native/executor.ts) · [Verified compiled identity](https://github.com/dhar174/zmachine_if_remix_plugin/blob/97d12c27a27ac691ea5f97f06b55f50e26228edd/docs/evidence/release-readiness.md#rebuild-with-the-confirmed-mit-scope)

The persisted history check requires each native transition, including a receiptless restore or import origin, to retain its story, runtime, adapter, and checkpoint format. The compatibility list validates earlier histories while preserving their original identity throughout the lineage.

The worker diagnostic limit also has a stored-turn regression. A disposable child consumed its input and emitted 16,385 bytes of stderr during the prepared brass-key turn. The test observed those bytes and the child's `SIGTERM` exit. The caller received `ABORTED` with `same_request`, and the diagnostic payload stayed out of the error. The SQLite head, checkpoint rows and links, staged candidate and its request binding, and event count matched across recovery. One identical retry moved the brass key to the player, advanced the native clock by one, and published one checkpoint and receipt. Reopening the database again returned the exact receipt without another state change. The focused test ran under Windows Node 24.13.0 and 26.0.0. [Diagnostic overflow and durable retry test](../../engine/tests/security-native-recovery.test.ts)

A local production-launch-argument probe observed permitted worker and fixture reads and denied an unlisted read, writes, and subprocess creation through Node's permission API. The compiled coordinator bootstrapped and recreated a seeded checkpoint with the new flags. The local Windows Node 24.13.0 source adapter build was `2f317751bc0e19a4d58cf53ec0e9d1564d273282ce7368341e210d85028c7724` and the compiled build was `dcd0848a105798679f43c542a8402ea4df28cd1b7ced4aea843f2251430b4e49`. The runtime and checkpoint codec remain pinned as above. Security controls are tied to the selected process configuration. OS-level enforcement, Node 24 network isolation, and total-process memory containment remain unverified. The [Node permission documentation](https://nodejs.org/download/release/v24.13.0/docs/api/permissions.html) describes the limits for trusted code, inherited descriptors, and access mechanisms outside the checked filesystem APIs.

The guarded launch changes the adapter build identity. The runtime registers the previously qualified producing identity for relocation-history validation and retains strict identity and prior-policy checks. The service supports normal recreation of the old fixture checkpoint format. The current build's new mutation is available only on current-build images. The local integration regression labels a valid test archive with the registered prior relocation build, imports it, and checks its native inventory and clocks. A prior read-only inspector identity still cannot substantiate a relocation event.

Run these focused guarded-source checks from `engine/`.

```text
node --disable-warning=ExperimentalWarning --test --test-name-pattern "^#29|^authenticated native object inspection|^native restore rejects incompatible saved images|^native worker launch|^aborted native recreation|^native worker bounds diagnostics|^browser and bearer|^authentication flow|^an oversized token|^in-flight token" tests/fixture-mcp.test.ts tests/native-relocation.test.ts tests/security-native-recovery.test.ts tests/security-auth.test.ts
npm run build
npm run typecheck
npm run lint
npm run test:schema
npm audit --json
```

Thirteen selected tests and nine schema cases passed on the guarded source. The compiled recapture smoke, build, typecheck and lint passed. The audit returned zero findings at the time of the Windows check.

## HTTP request rates

Each fixture server instance meters admitted HTTP requests in two independent 10-second monotonic windows. The `/mcp` path accepts up to 300 requests per window and browser and control paths accept up to 120. These budgets apply after the origin check and before authentication or body processing. The accepted-origin GET for OAuth protected-resource metadata can still complete when either window is exhausted. A request above its budget receives HTTP 429, an integer `Retry-After` header and a closed connection. The counters aggregate all callers on the fixture server and use neither credential text nor a network address.

The fixed-window counters reset when the service restarts and allow bursts across adjacent windows. An authorized rate regression recorded HTTP 200 for MCP request 301 at baseline. At `6b886d68e5c6391f142857050cc480e525ae2002`, two focused tests passed on Windows Node 24.13.0 and 26.0.0. They cover independent window boundaries, rollover, aggregation across the synthetic credentials, denial before authentication, and continued metadata access. Three selected existing MCP and browser checks also passed. The control bounds fixture application traffic. Network-edge rate limiting and fairness across users require their own deployment evidence.

```text
node --test tests/security-request-budget.test.ts
```

The accepted #29 main merge `155f765120d3ec894181ef4b341fc7af50c1f5dc` was then incorporated into the hardened branch. Revision `ba01a83ac68486d26eb437fa97be859a346a7ae9` contains the composed runtime and its checks for the authenticated #27 loop, #28 inspection, #29 relocation and prior-build archive compatibility, incompatible native-save denial, authentication, native cancellation, and both request windows. The guarded adapter digests above still apply.

All 171 engine tests passed on that executable revision with Windows Node 24.13.0. From `engine/`, run:

```powershell
node --disable-warning=ExperimentalWarning --test --test-concurrency=2 'tests/*.test.ts'
```

All 15 hosted pull-request checks passed on the same revision, including the Node 24 and 26 engine jobs on Windows and Ubuntu. [Engine CI run](https://github.com/dhar174/zmachine_if_remix_plugin/actions/runs/47551244872)

## SQLite write failure during publication

At `e5fb9a46e1b872a87bb16e78e23399211e11803f`, a fixture-owned SQLite trigger forced a receipt write to fail after checkpoint staging and the transaction's head, event and approval writes. The service reported a retryable abort. The test compared the full head, authority and request rows with their previous values and found no committed event or receipt. Collection removed the sole staged checkpoint. After the trigger was removed, the identical request with the original approval committed once, consumed the approval and returned the same durable receipt on replay.

The focused test passed on Windows Node 24.13.0 and 26.0.0. The original A30 assertion and the new database-fault regression also passed together on Node 24.13.0.

```text
node --disable-warning=ExperimentalWarning --test --test-name-pattern 'A30 a verified|SQLite receipt write failure' tests/turn-service.test.ts
```

## Node worker network permissions

The loopback check at `e05f6f5adef0653b2d2a8f028702e80e4b02058e` uses the native worker's launch options on a test child. An unguarded control on each runtime connected to the test-owned listener. With the guard, Windows Node 24.13.0 still connected. Windows Node 26.0.0 returned `ERR_ACCESS_DENIED`, and the listener recorded no connection from the guarded child. The native recovery test file passed all three cases on both versions. This measures ordinary loopback TCP under Node's permission model. Deployment egress and operating-system enforcement remain separate checks. [Node 24.13.0 permissions](https://nodejs.org/download/release/v24.13.0/docs/api/permissions.html) · [Node 26.0.0 permissions](https://github.com/nodejs/node/blob/v26.0.0/doc/api/permissions.md)

## Separated Linux native worker rehearsal

On December 5, a local test used the licensed service archive from source `0a8d28734b133fd683c789532b565c2fe904dd0c`, SHA-256 `ed84120f58bf0d79c8f3d234f458cb89c0a2fa967f895f7e021e4ab3e2d3abdd`, and compiled adapter `dcd0848a105798679f43c542a8402ea4df28cd1b7ced4aea843f2251430b4e49`. It staged the verified archive and its pinned public dependencies in a disposable Linux amd64 image. A fixed local stdio broker launched the production worker from that image with one CPU, 192 MiB of memory, zero swap, a PID limit of 64, no external network, and no effective capabilities. The worker's root was read-only. It received no host mounts, Docker socket, or coordinator database. The coordinator had its own disposable SQLite tmpfs. [Local protocol, limits, inputs, and cleanup evidence](https://github.com/dhar174/zmachine_if_remix_plugin/issues/101#worker-only-containers-checkpoint-identity-and-termination-reporting)

The Linux worker and Windows executor produced matching seeded openings, pending line boundaries, and native VM payloads. Their sealed checkpoint envelopes carried different platform, Node, and V8 identities. Windows Node 24.13.0 validation and Linux Node 24.23.0 worker verification each rejected the other's envelope with `E_RUNTIME`. A fresh Linux worker verified the full matching Linux checkpoint and fingerprint. Plan the coordinator and native workers around matching implementation identities. Retain the existing runtime for existing saves until a compatible migration path has its own evidence. [Checkpoint envelope validation](../../experiments/vm-checkpoint/lib/checkpoint-format.js)

With matching Linux Node 24.23.0 coordinator and worker instances, bootstrap plus verification took 1,502 ms and the ordinary key take committed at its one-turn cost. Reopening the coordinator against the same SQLite database returned the identical receipt. In the fault rehearsal a fixed test-only computation ran with a one-second worker CPU limit configured. The broker relayed Docker exit code `137` as an integer. The coordinator returned `CAPABILITY_MISSING` with retry hint `none`, while the published head, checkpoint inventory, request claim and receipt, and event count stayed unchanged. Retrying the identical request succeeded and replay after SQLite reopen returned its receipt. The tested direct-child signal path instead returns `ABORTED` with `same_request`. The production supervisor needs a verified distinction between a worker reaching an enforced limit and an ordinary nonzero exit. [Native worker outcome handling](../../engine/src/native/executor.ts)

A second local broker rehearsal used a parent process inside each worker container to report the child's exit value and signal independently of its standard output. It distinguished a normal exit of `137` from a `SIGKILL` observed during fixed load under a one-second CPU limit. The cause of the signal was inferred from the test setup. The production coordinator returned `CAPABILITY_MISSING` with retry hint `none` for the ordinary exit and `ABORTED` with `same_request` for the signal. Both attempts preserved the published state, and their identical retries and receipt replays succeeded. [Reproduction procedure](../evidence/issue-101-worker-termination-rehearsal.md)

The broker was a local verification harness. The packaged service retains its reviewed direct-child launcher. Production supervision still needs resource defaults, cancellation cleanup, and a defined outcome when the worker and its parent disappear before reporting a result. Any runtime migration also requires compatibility evidence.

```text
node --disable-warning=ExperimentalWarning --test tests/security-native-recovery.test.ts
```

## Proposed worker supervision for qualification

[#101](https://github.com/dhar174/zmachine_if_remix_plugin/issues/101) tracks qualification of the production launcher. Use Linux amd64 with cgroup v2 and matching Node 24.23.0 coordinator and worker builds as the first qualification target. The local reference used Docker Engine 29.8.0, base image ID `sha256:6bf06de8117fff9f34ff54aa84eac04906fef1af102cf31f1f685697afca887d`, and integrated service archive SHA-256 `876bcc47b1fb1aa5d41c9afd2bd160cacefd7cd0f7f8743ea4b7a6eb96f77381`. Pin the deployed image and runtime to the configuration actually tested before making a support claim. Keep existing saves on a matching runtime until a migration has its own acceptance evidence. [Concurrent worker rehearsal](../evidence/issue-101-worker-termination-rehearsal.md#concurrent-recovery-across-two-sessions) · [Packaged save compatibility evidence](https://github.com/dhar174/zmachine_if_remix_plugin/blob/9624dc31ed0f39e609da58e027c785f6d995ae3e/docs/evidence/release-readiness.md#signed-combined-save-runtime-boundary)

The proposed supervisor has a private launch and cancellation interface. It selects a pinned image and fixed container settings. The coordinator owns authorization, SQLite, checkpoint publication, and receipts. Each launch gets one container and one typed standard-input request. The request carries only the story and operation data required by the native worker, including the checkpoint for continuation. The worker can read compiled engine files, pinned dependencies and package metadata, interpreter and checkpoint support, and the seeded fixture. Use a read-only root, UID and GID 1000, an empty child environment, no effective capabilities, and `no-new-privileges`. Give workers no host mounts, coordinator database, credential storage, or container control socket. Use a separate network namespace with loopback only. [Worker launch and allowlist](../../engine/src/native/executor.ts) · [Docker resource controls](https://docs.docker.com/engine/containers/resource_constraints/) · [Docker none network](https://docs.docker.com/engine/network/drivers/none/)

| Limit | Proposed starting value and enforcement |
| --- | --- |
| CPU | One logical CPU equivalent in the container cgroup. Apply a two CPU-second soft and hard process limit per launch. Confirm that the supervisor applies the limit to the native child, and use a one-second setting for the fixed-load control. |
| Memory and process count | 192 MiB total memory, zero swap, and at most 64 tasks per container. Preserve the worker’s 128 MiB V8 old-space setting and disable core dumps. |
| Elapsed time | Preserve the coordinator’s 5,000 ms turn budget. Each launch inherits the time still available. The supervisor must terminate and reap timed-out worker containers even if the coordinator or reporter disappears. |
| Request and result size | At most 1,048,576 bytes each for the typed request and result. Cap the separate stderr stream at 16,384 bytes and keep it out of player-visible errors. For a transport that uses the rehearsal’s base64 encoding, cap the full result frame at 1,572,864 bytes, including encoding and envelope. |
| Concurrent launches | Start qualification with at most two active workers, the peak observed in the local two-session rehearsal. Bound the wait for a slot by the original request deadline. Finalize admission and host capacity limits against the selected host. |

Bind each supervisor outcome to a unique launch and the exact coordinator claim and request payload digest. On the coordinator, the launch record identifies the owner, session, branch, generation, request, and stage or operation. Accept an outcome only once for that live launch. A frame from another launch or a delayed frame for a settled claim cannot authorize publication.

Record the launch intent and its unique lease in a trusted supervisor journal before creating the worker. Bind that record to the coordinator claim and pinned image. The container runtime can finish creating the worker before the supervisor records its container ID. On recovery, use the journaled lease to find the worker and verify its image, role, and confinement before acting. Reconcile only launches known to be expired or abandoned, and record cleanup so a later recovery pass can repeat the check safely. Qualify both crash windows, one after creation and before the container ID is recorded, and one after removal and before cleanup is recorded. [Local recovery before recording the container ID](../evidence/issue-101-worker-termination-rehearsal.md#recovery-before-the-launcher-records-the-container-id) · [Local recovery after removal](../evidence/issue-101-worker-termination-rehearsal.md#recovery-after-removal-and-before-recording-cleanup)

Require an atomic recovery claim for each abandoned launch before issuing termination. Concurrent contenders must leave the worker to the active claimant. Before transferring an abandoned claim, establish that the former claimant has exited or lost the ability to act. Qualify stale-claim rejection at the cleanup journal, worker-control interface, and coordinator result path. [Local competing recovery](../evidence/issue-101-worker-termination-rehearsal.md#competing-recovery-of-a-worker-that-is-still-running) · [Local takeover after an observed claimant exit](../evidence/issue-101-worker-termination-rehearsal.md#takeover-after-a-recovery-claimant-exits)

Keep exit code, signal, and supervisor outcome distinct from child stdout and stderr. Publish only a complete, validated result for a live request claim. A missing or invalid supervisor frame or a worker killed during execution follows the retryable abort path (`ABORTED`, `same_request`). Preserve the existing worker response and checkpoint validation after a complete supervisor frame. A confirmed ordinary nonzero child exit retains `CAPABILITY_MISSING` with retry hint `none`. If an owner cancellation was durably recorded before settlement, return `ABORTED` with retry hint `none` and publish nothing. If publication already committed, recover its durable receipt. Attribute a kill to a resource limit only when the supervisor can link enforcement evidence to that worker. Keep the database transaction outside the worker wait, and preserve the existing commit-time authority and head checks.

Qualify the actual supervisor and image with the seeded fixture and disposable fault controls. Record the artifact, host, OS, Node, V8, and adapter identities alongside each observation.

- Check allowed reads and denied reads outside the allowlist, write denial, absent database and control socket, and denied egress. Capture the effective cgroup and namespace settings from the worker.
- Confirm a normal native action, continuation, and same-runtime restore under the defaults. Measure CPU and total memory enforcement independently. Check bounded requests and results, ordinary exit 137, actual signal termination, and missing, malformed, or oversized reports.
- Check owner cancellation, timeout, loss of the worker reporter or supervisor, and expiration while waiting for a launch slot. Test durable cancellation before the outcome settles and receipt recovery when publication wins the race. Verify worker removal after each failure, including reconciliation of outstanding workers after restart.
- Run two owner sessions concurrently with the same request ID. Deliberately swap, duplicate, delay, and reorder valid supervisor frames to check their launch binding. While one worker fails, the healthy session must be able to commit. Compare the affected session’s durable head, checkpoint, event, request and receipt rows, then retry the same request when permitted and replay both receipts after reopening SQLite.

Independent review of those results on the configured host is required before using them for A15, A21, or A42. The existing local broker evidence covers specific container settings and recovery cases. It provides a reference for the supervisor implementation and leaves production launcher and client acceptance open.
