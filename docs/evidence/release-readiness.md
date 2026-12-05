# Release packaging rehearsal

This is an initial local packaging rehearsal for [issue #32](https://github.com/dhar174/zmachine_if_remix_plugin/issues/32). The release candidate and its host qualification remain open. The rehearsal on December 5, 2026 used source commit `c8c6c799497952e67048707d3b656e654f6e37e4` on Windows with Node 24.13.0, npm 11.12.1, Git 2.49.0.windows.1, and bsdtar 3.8.9.

## Observed package and local checks

| Input or result | SHA-256 |
| --- | --- |
| Engine lockfile | `667aa12e9868fcbabcddbfbf7d51941d483dd261166f553c6c7376d8f046287e` |
| Git archive of tracked plugin files | `479da43415a2f5be0fe1a1a97636b7e91f0cdfe7b6c0b60fba9e37345cce25af` |

Two archives of the pinned plugin tree were byte-identical. Each contained the manifest, the v1 fixture MCP reference, and the four instruction-only skill files. The engine build and `engine/tests/fixture-package.test.ts` passed on this checkout. The package test verified the four skills and their references to the actual eight-tool fixture catalog. Both temporary archives were removed.

The independent `npm ci` reported eight audit findings, including one classified critical. Dependency scope, remediation, and notices remain to be reviewed for the candidate. The archive above contains the plugin tree. The final service artifact, dependency notices, and content and privacy audit remain open.

## Service staging rehearsal

An isolated Windows rehearsal used merged source revision `3ae02a65f78f39df515330b66bc6343904e8b18b` and the Node, npm, Git, and bsdtar versions above. The stage includes the engine source and lockfile, the pinned interpreter and checkpoint sources, the seeded fixture, and the files needed for one focused regression. Two 75-file source archives were byte-identical with SHA-256 `90e67f93055a307c691dc0716b8f70fadcb05886c3efb1b9541e71b9b255c591`. Archive entries matched the listed paths from the commit. These archives are internal validation inputs and include test files.

The extracted stage passed `npm ci --no-audit --no-fund` and the engine build. The compiled fixture entry point started on a newly chosen loopback port, returned OAuth metadata, rejected an anonymous MCP request, and returned the eight-tool catalog to an ephemeral locally signed test token. The listener then closed. The compiled adapter opened the seeded story and verified a fresh-worker checkpoint recapture. Its story digest was `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b`, its adapter build was `90ec55a92dd8e0761e7b00cb2238b473e35e1319b01623010368e104ac20ca7b`, and its native clock was 1.

Separately, the staged source-level authenticated MCP regression for native combined line and character saves passed 1/1. It checks restore and continuation against the pinned native VM through the test harness. This first compiled-process check covered startup and catalog discovery. The compiled-adapter check covered native checkpoint recapture.

The first stage omitted a test helper and failed before the restore regression ran. Its temporary directory was removed. After adding the helper to the explicit stage inventory, the complete rehearsal passed and removed its stage. A separate test deliberately failed the clean install and verified that no service-stage directory remained. The install emitted an ESLint deprecation warning and Node reported its experimental SQLite warning.

Reproduce the local rehearsal from a checkout containing the checker. The source revision and the checker's own revision or working diff are separate inputs.

```text
node engine/scripts/verify-service-stage.mjs 3ae02a65f78f39df515330b66bc6343904e8b18b
node --test engine/scripts/verify-service-stage.test.mjs
```

The first command requires Git, Node, npm, tar, and package-registry access. A checker containing the later compiled restore rehearsal also requires OpenSSL. It builds in a fresh temporary directory and uses synthetic loopback authentication. It removes the archives, database, configuration, and installed dependencies after the run. Repeat the checks on the final hardened candidate and separately review the resulting service artifact and dependency set.

The [operator runbook](../contracts/issue-32-operator-runbook.md) covers setup, receipts, private-data handling, backup, rollback, and troubleshooting. On Windows Node 24, its SQLite backup and integrity-check commands copied and reread a disposable synthetic database. A second attempt rejected the existing backup and left its hash unchanged. This API check does not establish a fixture-session recovery.

## Compiled-service restore rehearsal

After merging [#28](https://github.com/dhar174/zmachine_if_remix_plugin/issues/28), the isolated checker at `a366ff2e37d632fb7abc46533049c6936ad9b5e2` staged source revision `03a1e21ab8e5cddcfd96fd818110e60ee78a9b22`. Two 76-file source archives matched byte-for-byte with SHA-256 `a8b501f01feeadb55d80ea7a3bc5eb788ccce87d7fbd4f7f3c617071d473d945`. Clean `npm ci --no-audit --no-fund`, the engine build, the compiled native recapture, and the separate source-level native line and character restore test passed.

The compiled `start.js` used a temporary local HTTPS identity provider, an ephemeral signing key, and a one-day loopback certificate trusted by the test child. The test exercised the login callback, PKCE verifier and nonce, an authenticated browser session, and the signed MCP identity. It reached all eight tools. An initial assignment stayed in draft after an unapproved commit, then committed after the exact browser preview was approved. Save and commit replays returned the same results.

At a real native character prompt, the test saved the combined state, selected a character, and requested restore. A bearer token without the browser session received HTTP 401 for the review page. An invalid CSRF value received HTTP 403 and left the committed image unchanged. After browser approval, restore returned `RESTORED` in a fresh generation. The saved clocks, facts, policy, remix world, and native checkpoint matched. A stale head was denied. Repeating the character input produced the same native output and captured native image.

The compiled restore test and its injected post-startup failure test passed alongside the failed-install cleanup test, 3/3. Both local listeners were checked closed and the disposable stage was removed. The first certificate attempt failed because the host's inherited OpenSSL configuration pointed to a missing file. The checker now supplies its own disposable configuration. The successful run used OpenSSL 3.2.4. These checks use test identities and synthetic fixture data on Windows. The final hardened release artifact and its supported hosts still require qualification.

The corresponding plugin tree produced two matching six-file archives at SHA-256 `ec8d553d944791935f925ccf21f33e7e02e2e4282474222b7a519df1275b95ee`. The focused plugin package test passed 1/1. A bounded scan of the six committed files found no private-key markers, JWT-shaped values, API-key-shaped values, local user paths, token-bearing URL shapes, or story/save/database file extensions. The reusable scanner at `b71f98da24e8a8d06a6d37923b431e8479ce5206` passed its synthetic-positive and ordinary-file test 1/1. An initial manual Windows-path pattern failed its self-check and was corrected before the reported scan. These indicators cover specific shapes. Final artifact content, notices, rights, and privacy review remain open.

Reproduce this stage with Git, Node, npm, tar, and OpenSSL available. On Windows, the checker also looks for the OpenSSL executable bundled with Git. `ZIRP_TEST_OPENSSL` can point to an existing local executable. The TLS key, certificate, configuration, and database remain in the disposable stage.

```text
node engine/scripts/verify-plugin-archive.mjs 03a1e21ab8e5cddcfd96fd818110e60ee78a9b22
node engine/scripts/verify-service-stage.mjs 03a1e21ab8e5cddcfd96fd818110e60ee78a9b22
node --test engine/scripts/compiled-restore-rehearsal.test.mjs engine/scripts/verify-service-stage.test.mjs engine/scripts/plugin-privacy-scan.test.mjs
```

The direct test command uses the current checkout's compiled `engine/dist`. Build that checkout first and record its revision. The service-stage command builds its own copy from the supplied commit.

## Native edit preview in the compiled service

On Windows with Node 24.13.0, npm 11.12.1, and OpenSSL 3.2.4, the checker at `15db00222efcf74a95512cecff113ef74fcbb3fb` staged #29 preview source `f3e91bd5b4a420d0c5b3c50ed4eaafdd9deaac2a` without merging it into this branch. Two 78-file source archives were identical, SHA-256 `0a75dabca999616273f2585bcb36881a83bbc3fa21c137c67ce835a45e5266fd`. The extracted stage passed the clean install and build, compiled authenticated startup and catalog, compiled native checkpoint recapture, and the separate source-level combined restore test. The temporary stage was removed. The install emitted the existing ESLint deprecation warning and Node emitted its experimental SQLite warning.

The opt-in compiled test took the seeded brass key in Play and saved the combined state. A Play request for `native.relocate` required approval. In Editor, an unapproved commit remained inactive; a separate authenticated browser preview showed the candidate, item, destination, and digest before approval. The commit moved the key from the player to the current room, returned a successful zero-cost receipt with the native checkpoint identities, and replayed identically. The clocks, policy, and remix world were unchanged by the edit. Refreshed projection and the native parser inventory both showed the key absent from inventory. After a separately browser-approved combined restore, the saved native state, clocks, and policy matched, and native inventory again showed the key. The later character-prompt save, restore, and repeated continuation also passed.

The staged story SHA-256 was `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b` and compiled adapter build was `75d2baa691cd6c50c706bb5ff3453f3216838926b0513a8b4a06f6da17f329bf`. The six focused checker tests passed, including unknown-option rejection and cleanup after an injected install failure. Reproduce the preview with the checker revision above:

```text
node engine/scripts/verify-service-stage.mjs f3e91bd5b4a420d0c5b3c50ed4eaafdd9deaac2a --native-relocation
node --test engine/scripts/compiled-restore-rehearsal.test.mjs engine/scripts/verify-service-stage.test.mjs engine/scripts/inventory-runtime-notices.test.mjs
```

This is a disposable loopback rehearsal, not acceptance of #29. The preview remains subject to its own review and checks. Repeat the native edit, combined restore, rights and security checks on the composed hardened candidate and its actual package. This rehearsal did not exercise a ChatGPT host or a physical mobile device.

## Provisional hardened source rehearsal

The checker at `15db00222efcf74a95512cecff113ef74fcbb3fb` separately staged provisional source `33a144c8fda27148008a99b2886795ff817ee842` on Windows with Node 24.13.0 and npm 11.12.1. This input includes the native relocation implementation and the proposed native-worker filesystem guard. Its two 78-file source archives were identical, with SHA-256 `f654078db3ed6bb259896a3027b4e6821168448615642e2a696b75dcac4cdeb7`. The engine lockfile SHA-256 was `8f1b4412f263522b80c7ca390518c29b037fae2e73ff72ad83d7880353420ec0` and the fixture SHA-256 was `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b`.

The extracted stage passed the clean install and build, compiled startup and authenticated catalog, native checkpoint recapture, and the separate source-level combined line and character restore test. The opt-in compiled-service path also passed the browser-approved native key relocation, receipt and replay checks, native inventory checks, combined restoration of the pre-edit state, and character-prompt restore and continuation. Its adapter build was `dcd0848a105798679f43c542a8402ea4df28cd1b7ced4aea843f2251430b4e49`. The listener closed and the checker reported the temporary stage removed. The install emitted the ESLint deprecation warning and Node emitted its experimental SQLite warning.

```text
node engine/scripts/verify-service-stage.mjs 33a144c8fda27148008a99b2886795ff817ee842 --native-relocation
```

The lockfile differs from the earlier `f3e91bd` preview. A comparison of its lock entries found the same four production package entries with identical metadata, while development dependencies changed. This is not a production-only installed dependency or notice inventory for `33a144c`; regenerate that inventory against the final artifact. The rehearsal exercises the guarded worker during the listed flows; separate security tests and review are needed to establish the guard's enforcement. This input is provisional, has not been accepted as the composed release candidate, and supplies no new actual-host or device evidence.

## Local service package preview

The [service package v1 checker](../contracts/issue-32-service-package-v1.md) at `9dddef584e5e937b376e5c3c300df09bd63f9650` packaged candidate source `fd36a797376c8993fed693bd1c1eb699ab58662d` in two separate Windows x64 runs. Its branch had merged accepted #29 main `155f765120d3ec894181ef4b341fc7af50c1f5dc`. The candidate source was still subject to #30 review and hosted checks. The two runs used Node 24.13.0 and Node 26.0.0 respectively, npm 11.12.1, Git 2.49.0.windows.1, bsdtar 3.8.9, and OpenSSL 3.2.4. For the second run, the existing npm CLI was invoked by the selected Node 26 executable with a subprocess-only path change.

Each run made two independent offline builds and produced identical 82-file USTAR archives of 1,026,048 bytes. The package SHA-256 was `06dd9e8980effcd797f1ee8af7b24f5b84c7fc193e7ca6c7591178c779a7e69b`; a direct comparison of the retained Node 24 and Node 26 outputs also found identical bytes. The manifest SHA-256 was `f7b7cd672ae8df4ac1e251278cd4904f39fc6283c7149e155efe7af91ca48199`, and the lockfile SHA-256 was `8f1b4412f263522b80c7ca390518c29b037fae2e73ff72ad83d7880353420ec0`.

In each run the extracted file inventory matched before and after an offline production-only install, and all four installed dependency records and notice hashes matched the previously observed baseline. The installed compiled service passed authenticated catalog discovery, browser-approved native key relocation, receipt replay, the pre-edit combined restore, and character-prompt restoration and continuation. Its fixture digest was `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b` and compiled adapter build was `dcd0848a105798679f43c542a8402ea4df28cd1b7ced4aea843f2251430b4e49`. The seven focused checker tests passed on both Node versions, including rejection of an existing output file and removal of the temporary stage after a forced install failure. Both successful stages reported cleanup. One task-private preview archive was retained and independently rehashed; the superseded and duplicate preview copies were removed.

The later checker at `7e43692934cef4b5454e0ee437df3b3906125509` repeated the `fd36a797` package rehearsal on Node 24.13.0 and 26.0.0 with `NODE_ENV=production` and `npm_config_omit=dev` inherited. Each explicitly installed development dependencies, verified and invoked the lock-matched local TypeScript 5.9.3, compared the four production resolved and integrity identities to the pinned baseline, and passed the compiled edit and restore checks. Each reproduced the earlier 82-file SHA-256 `06dd9e8980effcd797f1ee8af7b24f5b84c7fc193e7ca6c7591178c779a7e69b`, removed its temporary stage, and retained no duplicate. Eleven focused checker tests passed on each Node version, including unrelated Git directory and linked-worktree output rejection, missing and mismatched local compilers, and changed production source or integrity.

Separately, the plugin checker at `11f278694a53c13088c5637aa29ba608047553b3` ran on Windows Node 24.13.0 against the same candidate source. Two six-file Git archives were identical, 51,200 bytes, with SHA-256 `5f780e215b617a9eed18232e2c990c74f2b79d196376323497565c1e2da89e72`. The checker matched the entries and contents to the commit and reported zero findings in each of its bounded privacy-marker categories. A separate retained preview was independently checked for the same file count and digest. This scan does not replace the complete final artifact review.

The later local licensed composition `0a8d28734b133fd683c789532b565c2fe904dd0c` adds the scoped root MIT license to the `fd36a797` tree. On Windows Node 24.13.0, the plugin checker at `fe3e4f933b24e042386f21a829a5e594bdb40fef` produced two identical seven-file archives, 51,200 bytes, with SHA-256 `aa616d723dbc1f4a9ff1cde3b6b09af23cd414a225f59fe730c16f6558eee0e8`. The tracked `LICENSE` matched the selected source and the bounded privacy markers were zero. The retained private preview was independently checked for the same seven entries and digest. This is a distinct local composition, not an updated result for `fd36a797`.

These are candidate source and packaging observations, not release or host qualification. Separately, the [#30 candidate security report](https://github.com/dhar174/zmachine_if_remix_plugin/blob/fd36a797376c8993fed693bd1c1eb699ab58662d/docs/security/threat-model.md#node-worker-network-permissions) records an ordinary loopback connection permitted by the guarded test child on Node 24.13.0 and denied on Node 26.0.0. The package rehearsal does not establish operating-system containment or deployment egress controls. Final package rights, notice review, actual-host and device checks, and a release decision remain open. The separate earlier notice-audit directory's blocked cleanup is recorded in the [package qualification procedure](../contracts/issue-32-package-qualification.md).

## Licensed service composition preview

For the separate local composition `0a8d28734b133fd683c789532b565c2fe904dd0c`, the service checker at `7e43692934cef4b5454e0ee437df3b3906125509` passed in separate Windows Node 24.13.0 and Node 26.0.0 runs with npm 11.12.1 and the source-locked TypeScript 5.9.3. Each run made two identical 83-file offline archives of 1,028,096 bytes with SHA-256 `ed84120f58bf0d79c8f3d234f458cb89c0a2fa967f895f7e021e4ab3e2d3abdd`. Both verified the four production lock identities, clean installation, approved compiled relocation and replay, combined restore, stale denial, and stage removal. An initial Node 26 attempt stopped at preflight because it selected npm 11.6.2; the successful retry selected the existing npm 11.12.1 CLI for that process.

The retained preview was independently rehashed and its 83 entries inspected. Its root `LICENSE` exactly matched the tracked composition file, whose SHA-256 was `5f06eab9381d8f873f565f30d40d4ec47dc6ba4aaee00b3fa03512ca263d3e4f`; the companion plugin archive contained the same notice bytes. A bounded scan found the expected seeded Z5 and no private-key, JWT, API-key, user-path, story-or-data-filename, or token-query markers among the other 82 service files. The earlier unlicensed-source preview remains recorded separately. These local source and packaging checks do not complete final candidate, rights, privacy, host, or release qualification.

The local composition has tree `02bbe861cb491d2f7fbd788894cf68733c241995`: start with `fd36a797376c8993fed693bd1c1eb699ab58662d` and add only the root `LICENSE` from `d30f3ba88e2bd9e455f2074eeb3b0d22a4aa8223`. A separately created commit can have a different commit ID; compare its tree and license bytes before rerunning the checker. The exact local input can be checked with `git diff --name-status fd36a797376c8993fed693bd1c1eb699ab58662d 0a8d28734b133fd683c789532b565c2fe904dd0c` and `git rev-parse 0a8d28734b133fd683c789532b565c2fe904dd0c^{tree}`.

## Confined Linux clean install and compiled restore

On December 5, the 83-entry licensed service archive from `0a8d28734b133fd683c789532b565c2fe904dd0c`, SHA-256 `ed84120f58bf0d79c8f3d234f458cb89c0a2fa967f895f7e021e4ab3e2d3abdd`, passed a clean offline production install and compiled-service rehearsal on Linux amd64. The test used Node 24.23.0, npm 11.12.1, and OpenSSL 3.5.10. The checker checkout was `8bfc6b65c88090dcc348cc22236cbeeb8e0c365b`. Its compiled restore harness had Git blob `87eeb9d50f7a1771ee93b239d371a104aa836d2c`. [Compiled restore harness](https://github.com/dhar174/zmachine_if_remix_plugin/blob/8bfc6b65c88090dcc348cc22236cbeeb8e0c365b/engine/scripts/compiled-restore-rehearsal.mjs)

The test-only container image `sha256:71e0e3d2432d7ba968041eb447715a6f3baf68a424a2ce0c6c629abc4a7e5fa1` used Alpine Linux 3.24.4 from Node image `sha256:6bf06de8117fff9f34ff54aa84eac04906fef1af102cf31f1f685697afca887d` with the signed Alpine `openssl`, `libssl3` and `libcrypto3` packages at `3.5.10-r0` installed for the synthetic identity provider. The dependency setup container fetched those Alpine packages. The rehearsal used Docker Engine 29.8.0 with `--network none --cgroupns private --cpus 1 --memory 192m --memory-swap 192m --pids-limit 64 --read-only --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges` and a 48 MiB `nosuid,nodev,noexec` tmpfs. It mounted the archive, five public npm tarballs, and two checker files read-only. The process observed only loopback. The archive matched its pinned digest and the extracted files matched the package inventory. [Containment parameters and prior probes](https://github.com/dhar174/zmachine_if_remix_plugin/issues/101)

Use the npm 11.12.1 tarball and the four production tarballs identified by the archived lockfile's public `resolved` URLs. Verify the SHA-512 integrity of the four dependencies against that lockfile. The test unpacked npm and the service into separate empty tmpfs directories, seeded a fresh npm cache with those four tarballs using `npm cache add --offline --ignore-scripts`, and set two separate empty user and global npm config files. It ran `npm ci --offline --omit=dev --ignore-scripts --no-audit --no-fund` against the extracted `engine` directory. The four installed package identities and notice digests matched the archive's `notices/npm-inventory.json`. The clean Linux install started with an empty package directory. [Notice inventory checker](https://github.com/dhar174/zmachine_if_remix_plugin/blob/8bfc6b65c88090dcc348cc22236cbeeb8e0c365b/engine/scripts/inventory-runtime-notices.mjs)

`runCompiledRestore(stage, scratch, undefined, { nativeRelocation: true })` then passed the authenticated catalog, local test-provider browser approval, native brass-key relocation and exact receipt replay, restore of the pre-edit state, character restoration and replay, and stale-head denial. The seeded digest was `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b` and the compiled adapter was `dcd0848a105798679f43c542a8402ea4df28cd1b7ced4aea843f2251430b4e49`. The final harness took 12,364 ms, excluding dependency preparation and container startup. Both loopback listeners closed, the cgroup OOM-kill count did not increase, and removal of the run container and the test-only image was verified.

The first launch stopped because the base image lacked the OpenSSL command. Its cached package index also named an outdated patch. The signed Alpine repository supplied the matching pinned trio for the successful test. A rehearsal with the previously prepared production dependencies passed first. The clean install then passed after seeding from the locked public tarball URLs and assigning separate user and global npm config paths. Local execution policy blocked removal of the two public-only host cache-seed directories. The clean runtime and its temporary test identity data were inside the removed container. This is a local test-identity result for the licensed preview. Actual ChatGPT client behavior, production worker supervision, final license scope, and release qualification remain open.

The service package procedure provides the setup commands and the sanitized driver used for the clean run. [Re-run the confined Linux rehearsal](../contracts/issue-32-service-package-v1.md#re-run-the-confined-linux-rehearsal)

## Rights and privacy inventory

| Component | Current evidence | Remaining work |
| --- | --- | --- |
| Engine and plugin | The owner selected the [MIT license](../../LICENSE) for project-authored engine and plugin code. The engine package is marked private. The earlier preview sources predate this license file. | Include and verify the MIT notice in later service and plugin artifacts. |
| Native support code under `experiments/` | The verified 83-entry service archive includes `checkpoint-contract.js`, `checkpoint-core.js`, `checkpoint-format.js`, `fingerprint.js`, `runner.js`, and `transport-limits.js` from `experiments/vm-checkpoint/lib/`, plus `experiments/vm-io/adapters/ifvms-adapter.js` and `experiments/vm-io/glksim.js`. Git records their first additions under the project owner's name in `ab99f5b`, `4a4b5e3`, `10f1cb2`, and `080fbd8`. The archive lists only the vendored interpreter license under `experiments/`. | Confirm the scope of the owner's MIT grant for these eight runtime files, which originated in the experiment harness. Commit authorship identifies provenance in this repository. A release still needs confirmed rights for the bytes it distributes. |
| Seeded diagnostic fixture | The fixture documentation grants redistribution and modification of its source and compiled story. It identifies Inform 6 Library 6.12.8 and its traditional Inform and Artistic 2.0 license texts. [Fixture rights](../../tests/fixtures/zmachine/README.md#redistribution-rights) | Review the applicable library obligations for the exact distributed fixture and include required notices. |
| Vendored ifvms interpreter | The staged files include the vendored MIT license. [Interpreter notice](../../experiments/vm-io/vendor/ifvms/LICENSE) | Confirm the notice accompanies the final artifact. |
| Runtime dependencies | The pinned lockfile identifies `@modelcontextprotocol/core` and `@modelcontextprotocol/server` 2.4.0 as Apache-2.0, and `jose` 6.2.13 and `zod` 4.6.7 as MIT. | Verify the installed production closure, license files, attribution requirements, and security findings against the final lockfile. |
| Heidi trial story | Its authors permit redistribution under the notice preserved with that separately gated fixture. [Heidi notice](../../tests/fixtures/zmachine/heidi/LICENSE) | The service rehearsal above does not include Heidi. Review its notice if a later package includes it. |

The private transfer contract states that uploads and combined saves reside in the private engine store or the owner's downloads. The model can receive authorized context, native output, facts, and directive text. Combined downloads can contain story text, spoilers, and user content. Local database deletion, downloaded copies, backups, and ChatGPT retention have separate boundaries. [Private transfer contract](../contracts/issue-22-private-transfers.md)

The [package qualification procedure](../contracts/issue-32-package-qualification.md) records a production-only installation and actual notice hashes from preview revision `f3e91bd5b4a420d0c5b3c50ed4eaafdd9deaac2a`. Its four-package dependency closure includes MCP license files that describe Apache-2.0, retained MIT contributions, and CC-BY-4.0 documentation. The procedure preserves the fixture grant, the separate Inform and Heidi terms, and the historical GPLv3-or-later GNU Make build record. The preview is an input to the final artifact review.

The four dependency notices extracted from licensed service archive `ed84120f58bf0d79c8f3d234f458cb89c0a2fa967f895f7e021e4ab3e2d3abdd` matched all four pinned notice digests in that procedure. The archive also contained the ifvms MIT notice and both Inform Library terms. The installed compiled adapter on Node 24.13.0 opened the exact seeded Z5 and reported Inform compiler 6.44 and Library 6.12.8 in its native opening banner. The archive did not include the Inform compiler or library source files.

## Reproduce the archive check

Use Git, Node, and a `tar` executable on the path. Run the checker from a checkout containing the script and pass the full commit ID of the tree to inspect. Record the checker's own revision or working diff alongside the inspected revision.

```text
node engine/scripts/verify-plugin-archive.mjs c8c6c799497952e67048707d3b656e654f6e37e4
```

The checker creates two archives of the committed `plugin` tree in a temporary directory, compares their bytes, verifies their file entries and contents against the committed tree, prints the revision, digest, and file list, then removes its temporary archives. It rejects a missing or abbreviated revision, unsupported tree entry, duplicate archive entry, or content mismatch. Re-run it using the final candidate revision. Examine the resulting file list and file contents as part of the separate rights and private-content audit.

For the candidate's clean engine rehearsal, create a fresh isolated checkout at the full candidate commit. Record `node --version`, `npm --version`, the lockfile SHA-256, and the actual output and exit status for the following commands from its `engine` directory.

```text
npm ci
npm run build
node --test tests/fixture-package.test.ts
```

Keep the candidate package, runtime, adapter, and schema versions together in the results. A clean install and build are preliminary checks. The packaged service still needs a clean startup, use, and restore rehearsal on the configuration proposed for release.

## Host qualification procedure

For each proposed client and device, record the date, product and client version, operating system and device, account or workspace eligibility where visible, displayed model and setting, package digest, engine and adapter revisions, schema version, fixture digest, policy intent, and tool count. Record unavailable telemetry explicitly. Use the same packaged candidate throughout a comparable trial and identify every retest by its own revision.

With an authorized owner and a disposable redistributable fixture, observe the actual client through discovery and installation, private file selection, initial directive review and approval, Play and Editor switching, an intentional committed edit, long narrative reading, keyboard interaction, interrupted or retried calls, combined save and restore, and deletion or cleanup. Compare consequential changes with the resulting receipts and state. Check whether an optional panel preserves access to controls, scrolling, and session state. Record accessibility and reduced-motion behavior for any component included in that candidate.

Record the steps reached, actual player-visible result, tool or receipt evidence, failures, and unexercised steps for each host. Record privacy, retention, backup and restore, rollback, and spoiler limitations for the deployed configuration. Keep private story bytes, saved games, credentials, private URLs, authorization headers, and raw transcripts out of public evidence.

| Host | Available evidence | Candidate qualification |
| --- | --- | --- |
| ChatGPT web in Chrome on Windows | The #27 final batch completed three independent loops with engine `704aa150fa2f9c951a5bedd7538935465b2a798f`, plugin tree `aee7adc443ddcb9b5602161d600d4e2b4687a23e`, private app 1.0.1, Chrome 158.0.8127.108, Windows build 10.0.26340, and displayed model 6.2 Sol with High effort. The eight fixture tools were invoked in each attempt. Two earlier attempts stopped at authentication. [Integrated evidence](g4-integrated-demo.md#live-host-preflight-and-attempts) | Observed only for that signed-in installation and pinned trial. Final package qualification remains pending. |
| ChatGPT desktop on Windows | On December 5, `Get-AppxPackage -Name OpenAI.ChatGPT-Desktop` reported a registered x64 package at version `1.2026.190.0` with status `Ok`. | Package presence verified. Signed-in candidate discovery, private upload, approval, and restore remain unverified. |
| ChatGPT on a physical Android device | The owner confirmed that a physical Android device is available. No candidate trial has run on it. | Unverified. |

The final #27 batch had no observed authentication, privacy, or state-integrity failures. Its report records host-level refusals, a partial A36 observation, unavailable host telemetry, and the separate #26 waiver of both live A41 spoiler trials. The signed-in catalog's complete visual enumeration remains unverified. The trial removed the disposable adventures, saves, route, and raw evidence, while an empty local directory remained. [Integrated results and cleanup](g4-integrated-demo.md#disposable-data-and-route-cleanup) · [A41 disposition](g4-grounded-context-and-narration.md#a41-acceptance-disposition)

An emulator result records the emulator's behavior. A host claim requires observations on that host and device. Record A39–A42 results in the issue #31 evidence intake with their actual revisions and trial denominators.

### December 5 licensed package discovery

In a fresh ChatGPT web conversation, Chrome 158.0.8127.108 on Windows 10.0.26340.0 displayed the installed private app version 1.0.1, four skills, and eight tool controls. The model setting was 6.2 Sol High. This was discovery of the existing installation. Installation of the companion plugin archive needs a separate observation.

The separately staged licensed service used composition `0a8d28734b133fd683c789532b565c2fe904dd0c` and service archive SHA-256 `ed84120f58bf0d79c8f3d234f458cb89c0a2fa967f895f7e021e4ab3e2d3abdd`, with Node 26.0.0 and Secure MCP Tunnel client 0.0.21. The tunnel doctor exited successfully and polling was observed. Local HTTP probes returned 200 for OAuth metadata and 401 for the unauthenticated MCP endpoint and private upload page.

The first chat request produced a link to the independent private upload page, and the page requested owner sign-in. The service had zero authenticated tool audit entries at that checkpoint. The disposable store contained zero uploads, stories, and active session heads. Private selection, the first authenticated tool call, directive approval, gameplay, Editor changes, retry, and restore remain unexercised at this checkpoint.

The 45-minute route expired at 19:25 UTC. No completed owner sign-in or upload was observed. The launcher recorded both fixture and tunnel listeners closed, and all three trial processes had exited. A final read-only database check counted zero private uploads, private stories, session heads, and requests. Local execution policy rejected the cleanup command before it ran. The ten disposable trial files remain on disk. The latest attempt records Chrome discovery through the sign-in gate. Android and ChatGPT desktop remain unverified.

## Release decision

**No-go for release.** The accepted #29 native relocation is recorded in [PR #100](https://github.com/dhar174/zmachine_if_remix_plugin/pull/100). Release still requires #30 hardening, #31 qualification evidence, final rights review, and completed actual-host trials on the packaged hardened candidate. The project owner must explicitly authorize a tag, publication, hosting, or deployment after reviewing the final report. [Issue #30](https://github.com/dhar174/zmachine_if_remix_plugin/issues/30) · [Issue #31](https://github.com/dhar174/zmachine_if_remix_plugin/issues/31)

The licensed archive passed a local Linux coordinator recovery probe with a test-only worker launch under a one-second CPU limit. The retry published one checkpoint and receipt. Closing and reopening the coordinator against the same database yielded the same receipt on replay. The production worker supervisor and its release-configuration limits still require selection and verification. [A25/A28 evidence](https://github.com/dhar174/zmachine_if_remix_plugin/blob/8ebc99a8ae47c107a3a416b57e4bfdd7458c1f12/docs/evidence/acceptance-report.md#confined-native-worker-retry) · [Containment follow-up](https://github.com/dhar174/zmachine_if_remix_plugin/issues/101)

The separated-worker rehearsal confirmed two release dependencies. A Windows Node 24.13.0 checkpoint and a Linux Node 24.23.0 checkpoint had the same seeded VM state, and each runtime rejected the other's envelope with `E_RUNTIME`. A release configuration needs matching coordinator and worker identities and an explicit save-compatibility decision before moving an existing service to another runtime. In the separated Linux test, relaying only Docker's integer exit status for the CPU-limited worker yielded `CAPABILITY_MISSING` with retry hint `none`. The supervisor needs to report enforced resource termination distinctly so the coordinator can offer a safe retry. These findings concern the service runtime. Actual Chrome and Android support remains tied to their separate host trials. [Separated-worker findings](https://github.com/dhar174/zmachine_if_remix_plugin/blob/343769e0283ec2fb5c2b0393d008ab61001dfa51/docs/security/threat-model.md#separated-linux-native-worker-rehearsal)

The local termination rehearsal demonstrated that distinction. A parent inside the isolated worker container reported the child's actual signal separately from its integer exit status. Forwarding `SIGKILL` observed during fixed load under a one-second CPU limit produced `ABORTED` with `same_request`, while a normal exit of `137` kept `CAPABILITY_MISSING` with `none`. The inspected persisted state stayed unchanged in both cases. Each successful identical retry replayed its exact receipt. The production launcher still needs its own verified outcome reporting, failure cleanup, and resource policy. [Typed termination rehearsal](https://github.com/dhar174/zmachine_if_remix_plugin/blob/ea1efce526ae32f1912d60f9c842a003dca114c6/docs/evidence/issue-101-worker-termination-rehearsal.md#run-the-two-termination-tests)

The integrated package also recovered from a measured memory kill in two separate Linux worker containers, one per trial. Each worker cgroup recorded one new OOM kill. The compiled coordinator kept the failed turn's inspected SQLite state intact and offered `same_request`. The other owner committed during the fault, and both exact receipts replayed after the failed turn was retried once. The reviewed #101 proposal uses this local evidence to define initial supervision settings, launch binding, and cancellation and cleanup checks. Release qualification requires those checks on the implemented supervisor and configured host. [Exact memory-limit observations](https://github.com/dhar174/zmachine_if_remix_plugin/blob/78a345b92d4de1e4318cbfdc9a3124fadaa00b90/docs/evidence/issue-101-worker-termination-rehearsal.md#worker-memory-limit-recovery-across-two-sessions) · [Proposed qualification configuration](https://github.com/dhar174/zmachine_if_remix_plugin/blob/83d4a8aa7c31e660baf9f039537fa89450a1339f/docs/security/threat-model.md#proposed-worker-supervision-for-qualification)

## Integrated G6 package rehearsal

On December 5, 2026, local composition `a92d59bf4db86c1dbc09da3a4d7500465898dc99` (tree `667da21b36dcd45def4f8166e2c8faa07f41592a`) combined main `155f765120d3ec894181ef4b341fc7af50c1f5dc`, #30 `9f12983b5aea0a0701b262bf56981a68cd12d6fd`, #31 `de985b740dee4972da125e1bedbc3f7190ab2119`, and #32 `0de845781c8bf7e2cf9da83c4c24d2350750c2ad`. The build used the package checkers from the same composition. The local incremental Git bundle retains that exact commit. Its SHA-256 is `3b63109388bc018c474e953f15c4681a8ec7024ae2d73f32fafcdac1979565a7`. Validate its prerequisite commits with `git bundle verify` before fetching the rehearsal ref.

| Retained internal artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| Service archive, 83 files | 1,029,120 | `876bcc47b1fb1aa5d41c9afd2bd160cacefd7cd0f7f8743ea4b7a6eb96f77381` |
| Plugin archive, seven files | 51,200 | `2c6cad8d20dbf36be05932e5cf6b32919c6e6e9ebfde70e0642e2d9300fbc6ce` |

Windows x64 Node 24.13.0 and 26.0.0, npm 11.12.1, Git 2.49.0.windows.1, bsdtar 3.8.9, and OpenSSL 3.2.4 produced the same service archive in two builds per Node version. The package manifest SHA-256 was `f7b7cd672ae8df4ac1e251278cd4904f39fc6283c7149e155efe7af91ca48199` and the lockfile SHA-256 was `8f1b4412f263522b80c7ca390518c29b037fae2e73ff72ad83d7880353420ec0`. Offline installs matched all four pinned production dependency identities and the file and notice inventory. The compiled service passed authenticated catalog startup, exact browser approval, native brass-key relocation, combined restore, character replay, and stale-head denial. It used fixture SHA-256 `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b` and compiled adapter `dcd0848a105798679f43c542a8402ea4df28cd1b7ced4aea843f2251430b4e49`. Both stages closed their listeners and removed their temporary files. The separately verified plugin archives matched the committed tree, included the existing project MIT notice, and had zero matches in the bounded privacy scan. [Service reproduction procedure](../contracts/issue-32-service-package-v1.md#reproduce-the-local-check)

The same Windows source passed all 174 engine tests on both Node 24.13.0 and 26.0.0. On Node 24 it also passed a clean development install, build, typecheck, lint, and all nine schema tests. The acceptance validators reported 139 evidence records for 42 partial cases, and all 92 qualification-verifier tests passed. The local scope excludes a selected release candidate, production worker qualification, and any actual ChatGPT device result.

### Restore an earlier packaged backup

The prior licensed service archive `ed84120f58bf0d79c8f3d234f458cb89c0a2fa967f895f7e021e4ab3e2d3abdd` first ran the compiled loopback playthrough with a synthetic identity and browser approval. The backup driver saved the earlier service's combined game at the native character prompt, closed the SQLite coordinator, and used the documented backup API to make two independent copies. On Windows Node 24.13.0, the integrated service opened its copy and restored the earlier combined save under a fresh generation. The driver compared the restored clocks, policy, remix world, and native checkpoint against the saved image before continuing. The same character input then produced the earlier control's native output and checkpoint. The earlier build opened the separate pre-upgrade copy for rollback and reproduced that continuation. The untouched backup digest matched before and after. The SQLite integrity checks passed, and the temporary test stores, listeners, and keys were removed. The exact local driver is `g6-backup-rehearsal.mjs`, SHA-256 `fa3011c2f64b0c1fd5112e5cd73d3daf9dabc82b819503418a4f3b197cef6460`. It takes the two exact archives, npm 11.12.1 CLI path, and the composition's `engine/scripts/compiled-restore-rehearsal.mjs` path. This shows compatibility between these two package revisions at the same Windows runtime identity. [Backup and rollback procedure](../contracts/issue-32-operator-runbook.md#back-up-and-restore-a-store)

### Offline Linux package rehearsal

The exact 83-file archive from the integrated composition ran twice on Linux amd64 in the stock local Node image `sha256:6bf06de8117fff9f34ff54aa84eac04906fef1af102cf31f1f685697afca887d` (Node 24.23.0, Node OpenSSL 3.5.9, Docker Engine 29.8.0). The test verified the SHA-512 of npm 11.12.1 and the four cached production tarballs, the extracted archive file inventory, and the installed production notices. The container used loopback-only networking, a read-only root, UID 1000, no Linux capabilities, `no-new-privileges`, one CPU, 192 MiB RAM, zero swap, and a 64-PID limit. The test verified the network interface, UID, capability flags, and cgroup values. Only the named archive, cached public tarballs, and test files were mounted read-only.

The compiled fixture service passed authenticated catalog discovery, separate browser approval, native brass-key relocation, combined restore, replay of the saved character input, and stale-head denial. The service portion took 13,258 ms and 11,402 ms, with zero additional cgroup OOM kills. The fresh one-day synthetic certificate was generated by the host's OpenSSL 3.2.4 and supplied to the local test harness. The compiled service ran directly from the archive. The listeners, containers, and synthetic TLS files were removed. This rehearsal exercised a single container with the service's current worker launcher. Production supervisor integration, Windows-to-Linux migration, and real-client qualification remain open.

Run the local `g6-linux-offline-package.mjs` driver, SHA-256 `36f5201d8b6ae7c003c59b90c89ce6b3dbf7a4843816c5a41ab6a2b665e6b375`, with the retained integrated archive, the five verified public npm tarballs, the exact composition checkout, and the host OpenSSL executable. It uses the existing local image offline and replaces the certificate-generation call in its temporary test harness with the paths to the disposable certificate. The resulting test harness SHA-256 was `53583b00b29b74850a0684cacb194b17c68c2ccde12ca257a6b2e77cb073a77c` on both observed runs. [Public cache seed and earlier Linux procedure](../contracts/issue-32-service-package-v1.md#re-run-the-confined-linux-rehearsal)

### Signed combined save runtime boundary

Two bidirectional trials used the exact integrated service archive `876bcc47b1fb1aa5d41c9afd2bd160cacefd7cd0f7f8743ea4b7a6eb96f77381` with the seeded fixture. The Windows x64 service ran on Node 24.13.0. The confined Linux amd64 service ran on Node 24.23.0 in the pinned stock image. Both reported native runtime build `d225d898a0c93b7efc020549d16bda391561632c3cc5b06dc62119d498863454` and compiled adapter `dcd0848a105798679f43c542a8402ea4df28cd1b7ced4aea843f2251430b4e49`. The test created a character-prompt save on each runtime through the compiled private-transfer service, using the same synthetic owner and a disposable signing key.

| Import direction | Signed owner and story verified | Native checkpoint verifier | Combined import result |
| --- | --- | --- | --- |
| Windows Node 24.13.0 to Linux Node 24.23.0 | Yes | `E_RUNTIME` | `VALIDATION_FAILED` with `retry: none` |
| Linux Node 24.23.0 to Windows Node 24.13.0 | Yes | `E_RUNTIME` | `VALIDATION_FAILED` with `retry: none` |

A repeated foreign import returned the same denial. The inspected SQLite heads, checkpoints, turn requests, events, import receipts, retained stories, and staged uploads matched their pre-attempt rows in both directions. Each destination then imported its own same-runtime save using the same staged upload. It published exactly one imported head and receipt, created a fresh generation, and continued the saved character input with the same native output and checkpoint as its local control. The temporary stores and containers were removed, and the signed test payloads stayed in memory.

This verifies rejection for the two tested runtime identities. Moving an existing service between these configurations requires an explicit save migration decision. The local driver is `g6-portable-runtime-boundary.mjs`, SHA-256 `1d2497279fb93b3d954345c3ab91df900aaa8fed2e031467004fe9086fba0389`. It takes the retained service archive, directory of five public npm tarballs, and the Windows npm 11.12.1 CLI path. [Operator backup and rollback](../contracts/issue-32-operator-runbook.md#back-up-and-restore-a-store)

### Signed saves across Windows Node versions

Two bidirectional trials used the same Windows x64 machine and exact integrated service archive `876bcc47b1fb1aa5d41c9afd2bd160cacefd7cd0f7f8743ea4b7a6eb96f77381`. Both installed the archive's locked dependencies with npm 11.12.1 and used the compiled private-transfer service with a synthetic owner and disposable signing key. The seeded story, native runtime build, and compiled adapter matched in both runs. The observed runtime identities differed in Node and V8.

| Save source | Import destination | Compiled import result |
| --- | --- | --- |
| Node 24.13.0, V8 13.6.233.17-node.37 | Node 26.0.0, V8 14.6.202.33-node.19 | `VALIDATION_FAILED`, `retry: none` |
| Node 26.0.0, V8 14.6.202.33-node.19 | Node 24.13.0, V8 13.6.233.17-node.37 | `VALIDATION_FAILED`, `retry: none` |

The signed save authenticated for the same synthetic owner and story before the checkpoint verifier returned `E_RUNTIME`. Repeating the cross-version import returned the same denial and preserved the inspected SQLite heads, checkpoints, turn requests, events, import receipts, retained stories, and staged uploads. Each compatible control used the same staged upload, imported into a fresh generation, and continued the character prompt with matching native output and checkpoint. The temporary stores were removed. The signed test payloads and key stayed in memory.

The observations establish the save boundary between these tested Node and V8 versions on Windows. A service upgrade between them requires a separately verified migration path for existing saves or a rollback environment that preserves the producing runtime. The [checked-in rehearsal](../../engine/scripts/verify-windows-node-portability.mjs) has the same bytes as the original local driver, SHA-256 `92357161532c93a6db418ae1160165fcfa4288d220341cd5035e7c9392e29a06`. A third run from the checked-in path reproduced the same results and removed its temporary stores. Supplying the earlier licensed archive failed the digest check before extraction. [Reproduction command](../contracts/issue-32-operator-runbook.md#reproduce-the-windows-node-upgrade-check)
