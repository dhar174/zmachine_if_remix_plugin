# Fixture operator and rehearsal runbook

This runbook covers the bounded fixture service and the local issue #32 rehearsal. It is intended for a disposable test environment or a separately authorized private fixture deployment. The [release readiness report](../evidence/release-readiness.md) records the tested revisions and remaining qualification.

## Prepare a local rehearsal

1. Use a clean checkout with the intended full source revision, Node and npm versions recorded. The service staging rehearsal requires Git, Node, npm, `tar`, OpenSSL, and registry access. Its temporary stage contains the seeded diagnostic story, a test-only configuration, and short-lived test keys and certificate.
2. Run the archive and service checks from the checkout root. The example revisions reproduce the recorded #32 inputs. Record the checker revision as well as the source revision passed to it.

   ```text
   node engine/scripts/verify-plugin-archive.mjs 03a1e21ab8e5cddcfd96fd818110e60ee78a9b22
   node engine/scripts/verify-service-stage.mjs 03a1e21ab8e5cddcfd96fd818110e60ee78a9b22
   node --test engine/scripts/verify-service-stage.test.mjs engine/scripts/plugin-privacy-scan.test.mjs
   ```

3. Check each exit status and the printed result. The service checker must report identical archives, compiled startup and authenticated catalog success, listener closure, compiled native checkpoint recapture, browser-approved compiled restore and character replay, a passing source-level combined restore test, and temporary-stage removal. The archive hash depends on the selected commit. The recorded service-stage hash for the example is `a8b501f01feeadb55d80ea7a3bc5eb788ccce87d7fbd4f7f3c617071d473d945`. Review any nonzero bounded plugin privacy indicator and complete the separate artifact audit.
4. Record any warnings and failures. The recorded install emitted an ESLint deprecation warning and Node emitted its experimental SQLite warning. The checker generates a loopback identity provider, signing key, TLS certificate and disposable SQLite database. On Windows it can use the OpenSSL executable bundled with Git. Set `ZIRP_TEST_OPENSSL` to an existing executable if needed.

The compiled service check exercises the separate browser approval route and a combined restore at a native character prompt. The compiled adapter also opens and recaptures the seeded native checkpoint. A separate staged source-level regression covers native line and character restores. See the [compiled-service evidence](../evidence/release-readiness.md#compiled-service-restore-rehearsal) for the tested revisions and scope.

The [internal service package v1 procedure](issue-32-service-package-v1.md) separately builds and installs the actual compiled service file set from a pinned source revision using an existing offline npm cache. It includes production notices and checks a native edit and restore after installation.

## Configure an authorized private fixture

Build the selected revision in `engine` using `npm ci` and `npm run build`. Keep the configuration file and SQLite database outside the checkout and give only the intended operator access. Use one coordinator for each database.

The strict configuration accepts `listen_port`, `database_file`, `auth`, and the documented optional settings. The `auth` object requires the issuer, audience, public origin, authorization and token endpoints, browser client ID, subject allowlist, and public verification keys. Configure `profile: "native-z5"` for the seeded native fixture. Enable `private_story_files` only for the private transfer workflow and set `transfer_key_env` to the name of an environment variable containing the operator's 32-byte hexadecimal key. Supply any browser client secret through its configured environment variable. The [fixture configuration](fixture-mcp.md) and [private transfer contract](issue-22-private-transfers.md) describe the field names and limits.

Start with `npm run start:fixture -- <local-configuration-file>` from `engine`. Verify the process prints the configured profile and loopback port. On that local origin, `GET /.well-known/oauth-protected-resource` returns the configured resource metadata and an unauthenticated request to `/mcp` returns HTTP 401. An authenticated `tools/list` exposes the eight fixture tools. Use a separately authorized host connection and browser session for any private upload or owner approval.

The access token scopes govern tool access. Browser authentication and the exact candidate approval govern Editor changes and restores. The optional eight-hour local authentication setting is restricted to the one-owner private demo configuration documented in the [#27 runbook](issue-27-integrated-demo-runbook.md). Approval previews have their own expiry.

### Stage the supervised service

Use one coordinator with one supervisor journal per dedicated host for qualification. The two-worker admission limit applies to that journal. Record host capacity under that topology before selecting it for release. Monitor coordinator stderr for the fixed `native_worker_readiness` event. An `unavailable` event with `restart_required` set calls for operator recovery before more native launches.

For the `docker-linux-v1` candidate, pair the compiled service archive and worker from the same approved revision. On the intended Linux amd64 coordinator, verify the signed pin manifest against the separately approved signer and revision, the exact archive bytes, and the immutable image loaded by the local Docker daemon. Stage the resulting pin as `engine/native-worker-image.json` only when the verifier succeeds. Enable the supervisor in the private configuration and verify readiness before opening the client route. The startup check revalidates the pin and runtime. Record the service and worker archive digests, loaded image ID, adapter build, Node and Docker versions, and worker cleanup outcome with the client trial. [Worker pin verification procedure](https://github.com/dhar174/zmachine_if_remix_plugin/blob/cf7beae3a985d9a5d88953aeabee48cde8939389/docs/evidence/issue-101-supervisor-implementation.md#verify-the-worker-pin-before-staging) · [Packaged restore procedure](issue-32-service-package-v1.md#exercise-the-supervised-service-package)

## Check session receipts

Use a redistributable fixture and an authenticated owner. Keep opaque identifiers and full responses in private operator evidence.

1. Import the supported story through the authenticated browser and consent route. Confirm the story digest and open the launch handle in the intended session. An initial directive remains inactive until the owner selects and approves its supported subset.
2. Inspect `get_turn_context` for the head, mode, scene, clocks, policy, and available actions. A prepared change returns `PREPARED` and its candidate and diff digest. After any required exact browser review, its commit returns `COMMITTED` with a receipt. Compare the receipt and refreshed context with the intended effect and time cost.
3. At a chosen point, call `save_session` with the current head and a fresh request ID. The `SAVED` result contains the save reference and head. Replaying identical save arguments returns the recorded result.
4. Advance the game, then call `restore_session` using a fresh request ID, the current head, and the saved reference. The first response asks for browser control. Compare the saved and current revisions, clocks, and pending input on the owner page, then approve the exact restore. Repeat the same tool arguments and require `RESTORED`.
5. Refresh context. Check the new Play generation, restored source head, expected clocks, policy, visible state, and pending input. Verify a previously staged candidate is stale. Continue the restored native line or character input and compare its result with the saved reference where available. Keep the original generation and request ID when retrieving a displaced historical receipt.

The recorded #27 live trial exercises this sequence in its pinned ChatGPT web configuration. The separate [restore runbook](issue-21-restore-runbook.md) describes replay and crash recovery in detail.

## Prepare the private ChatGPT ZIP

Use the verified, uncompressed canonical TAR for the selected qualification commit. The ChatGPT importer uses root-level skills and a host-specific interface and author manifest. The wrapper preserves the portable manifest, fixture reference, license, and four skills byte for byte. Use the `.app.json` mapping from the existing approved private connection. This step does not create a new connection.

```sh
python validation/build-private-chatgpt-plugin.py <canonical-tar> <private-app-mapping> \
  --source <full-source-revision> --archive-sha256 <verified-canonical-sha256> \
  --output <new-zip-in-restricted-trial-stage>
```

Check the printed canonical and ZIP digests. Use an access-restricted local output directory outside Git checkouts and worktrees on a filesystem that supports hard links, such as NTFS or ext4. The helper verifies the ZIP in a temporary sibling directory and links it into place without replacing an existing file. It rejects duplicate registration keys and creates staged files with owner-only permissions where supported. On Windows, verify the inherited access restrictions on the directory before running the helper. Exit status 2 means the verified final ZIP was published and temporary cleanup failed. Inspect the restricted output directory for a remaining `.zirp-private-zip-` stage. Keep the mapping and the resulting ZIP in that restricted directory because they identify the private connection. Add the ZIP as a separate private plugin in signed-in ChatGPT. Verify the package name, the four skills, and the existing connected app before starting a fresh conversation. Record the actual per-client installation and usage controls. The Windows Desktop and Android trials use the same account-private candidate and the independent Windows browser for private authorizations. [Candidate packaging observations](../evidence/release-readiness.md#chatgpt-archive-import-and-private-preflight)

## Capture evidence from an actual client

Use a fresh trial for each proposed client and record the service source, both archive digests, the seeded fixture digest, and the actual service Node version. Verify which app and skill versions the signed-in client exposes. Record an unavailable version as unavailable and leave the affected qualification open. Use a physical Android device for the Android trial.

OpenAI documents connecting a custom MCP server as a ChatGPT web operation. On Windows desktop and Android, open a fresh chat in the account and workspace with the existing private installation. Record whether the app appears in the picker and whether a named read tool is actually invoked. If discovery or invocation is unavailable, record the reached control and leave the later device checks unverified. For a Windows loopback trial, the owner opens the private upload and approval pages in Chrome on the Windows service machine while gameplay stays in the client under test. Record both surfaces with the result. [OpenAI custom MCP requirements](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

1. For the seeded private fixture, set `demo_trace_file` to a new absolute file path in an existing, access-restricted directory outside the unpacked service root and every Git worktree. Review the trace-capture scope before starting the service. On Windows, inspect the effective ACLs for the trial and trace directories, including inherited grants. Restrict both directories to the service user and intended local administrators before opening the upload page, and verify that the SQLite and trace files inherit the restriction. Start the short-lived route when the owner and device are ready. [Trace configuration](issue-27-integrated-demo-runbook.md)
2. Have the owner use the independent authenticated browser to approve the upload. Privately compare the handle issued from that upload with the handle used by the successful `open_story_session` call. Verify the fixture digest in the resulting context. In the published trace, use its redacted `launch` alias. Use that same alias in the separate redacted browser-upload observation and record the exact source and service archive digest. A bundled fixture launch exercises a different path, so record it separately.
3. In the main client, record the tool sequences for the intended Editor change, the successful combined save, and the successful restore of that save. Verify the Editor request against the receipt, and verify that the restored head advances to a fresh generation in the same session with the saved origin. Keep browser approval and player-visible results in the dated report. For a live-model cohort, use stable redacted aliases for each fresh conversation and game session across all files. Use each observed private upload's verified launch alias for its upload identity.
4. Review the trace and browser observation before copying their redacted forms to the evidence directory. Compute SHA-256 from the retained redacted file bytes. Link the exact service trace, browser observation, and dated report to the applicable execution and case records. Stop at the reached checkpoint if authorization or import fails, and capture the terminal route, tool, and cleanup outcomes. [Acceptance evidence fields](https://github.com/dhar174/zmachine_if_remix_plugin/blob/b679f0cd7eccfd70a6c38d7207614920d27ba6ba/docs/evidence/acceptance-report.md#qualification-procedure-audit)

The service tool trace captures structured MCP calls. The separately observed browser upload records the consent step the tool trace cannot see. Repository evidence uses redacted aliases and digests throughout. Keep raw browser requests, session handles, and credentials in the restricted trial environment.

## Private data lifecycle

The service database can contain uploaded story bytes, directive text, checkpoints, history, and receipts. A portable combined download can contain story text, spoilers, and player-created content. The model receives the context and native output authorized by the session. ChatGPT's retention settings govern its conversation separately. Restrict database, backup, download, configuration, and key access. Keep those materials, authentication headers, raw transcripts, and private URLs out of repository artifacts and public logs.

For a disposable authorized trial, use the authenticated adventure manager to delete each trial adventure and its saves and revoke unused uploads. Verify the old references are rejected and inspect the local trial store as appropriate. Stop the owned listener and any owned tunnel, verify they have exited, and remove the specifically identified disposable files. Retain or remove downloads and backups according to the agreed retention period. SQLite secure deletion covers the active database, while backups, filesystem copies, downloads, and host conversations have their own retention.

## Back up and restore a store

Before changing the engine or storage schema, stop the coordinator cleanly, wait for it to exit, and preserve the current store. A failed or interrupted shutdown may leave a rollback journal. Retain the database and its sidecars together for diagnosis.

With Node 24, the following PowerShell example uses SQLite's backup API to create a new consistent copy. Replace the two paths with the existing source and a new, access-restricted destination outside the checkout. The destination must not already exist.

```powershell
$sourceDatabase = 'C:\replace\fixture.sqlite'
$backupDatabase = 'C:\replace\fixture-backup.sqlite'
node --input-type=module -e 'import { DatabaseSync, backup } from "node:sqlite"; import { closeSync, openSync } from "node:fs"; const [source, destination] = process.argv.slice(1); if (!source || !destination) throw new Error("Choose an existing source and a new destination."); const db = new DatabaseSync(source, { readOnly: true }); try { closeSync(openSync(destination, "wx", 0o600)); await backup(db, destination); } finally { db.close(); }' $sourceDatabase $backupDatabase
node --input-type=module -e 'import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync(process.argv[1], { readOnly: true }); try { const result = db.prepare("PRAGMA integrity_check").get(); if (result.integrity_check !== "ok") throw new Error("SQLite integrity check failed."); console.log("ok"); } finally { db.close(); }' $backupDatabase
```

Require both commands to exit successfully and the integrity check to print `ok`. The exclusive destination creation prevents replacing an existing file. A failed backup can leave an incomplete new file for the operator to inspect and remove. Preserve the compatible runtime, adapter, schema and platform identities, the owner identity configuration, and the transfer key under the operator's access controls. The integrity check establishes SQLite consistency. Validate game state and continuation by restoring a copy in an isolated compatible environment.

For a rollback, stop the current coordinator and preserve its current database separately. Use a copy of the pre-upgrade backup with the matching earlier build and settings. Test the copy before directing a host to it. The original private-transfer store uses schema version 4. Issue #106 upgrades it to schema version 5. Older coordinators refuse newer schemas. A prior build cannot be assumed to accept a database already upgraded by a newer one. A portable combined save additionally requires the matching story, owner, transfer key, and supported runtime and adapter identities. [Private transfer compatibility](issue-22-private-transfers.md)

The packaged Windows and Linux trials rejected each other's signed combined saves even with matching owner, story, runtime build, and adapter build. The native checkpoint records the platform, architecture, Node version, and V8 identity as well. The same Windows x64 machine also rejected signed imports in both directions between Node 24.13.0 and Node 26.0.0. Before moving a service or upgrading its Node runtime, verify restore in the destination or preserve an environment with the save's producing identity. [Windows Node version trials](../evidence/release-readiness.md#signed-saves-across-windows-node-versions) · [Windows and Linux trials](../evidence/release-readiness.md#signed-combined-save-runtime-boundary)

### Reproduce the Windows Node upgrade check

Use Windows x64 with Node 24.13.0, the Node 26.0.0 executable, npm 11.12.1, and an existing npm cache containing the four locked production dependencies. Run this from the repository root with the exact retained [integrated service archive](../evidence/release-readiness.md#integrated-g6-package-rehearsal).

```text
node --disable-warning=ExperimentalWarning engine/scripts/verify-windows-node-portability.mjs <service-archive.tar> <npm-cli.js> <node-26.0.0.exe>
```

The driver checks the archive digest before extracting it, installs dependencies offline, and creates temporary stores using the seeded fixture and a disposable signing key. Read both directions in the final JSON. Each incompatible transfer should return `VALIDATION_FAILED` with `retry: none` and leave the inspected rows unchanged. The matching-runtime controls should continue the saved character prompt, and the temporary stores should be removed. [Observed Windows results](../evidence/release-readiness.md#signed-saves-across-windows-node-versions)

## Troubleshooting

| Observation | Response |
| --- | --- |
| Startup reports a configuration or database error | Check the strict field names, paths, loopback origin, configured public keys, profile and transfer-key requirements. Preserve an existing database before investigating. |
| Browser reports `BROWSER_AUTH_REQUIRED` | Sign in to the separately authenticated browser route and reopen the current control page. A chat approval does not create a browser grant. |
| Approval target is unavailable or `STALE_REVISION` appears | Refresh the current session and head, confirm the intended operation, and prepare a fresh review. A preview may have expired, belonged to a different scope, or been invalidated by a change or restore. |
| The response is interrupted or reports `ABORTED` with `retry: same_request` | Retry the exact request ID and arguments to recover any committed receipt or retry the same candidate. |
| `ABORTED` reports `retry: none` and says the candidate was cancelled | Refresh the session head and prepare a fresh request if the player still wants the action. |
| Restore returns `VALIDATION_FAILED` or `CAPABILITY_MISSING` | Preserve the store and recorded metadata. Check story, runtime, adapter, checkpoint format, pending input, and saved history compatibility. |
| MCP returns `QUERY_NOT_SUPPORTED` or `REQUEST_LIMIT` | Use `/mcp` without query parameters and respect the service request bound. |
| The hardened service returns HTTP `429` with `RATE_LIMIT` | Wait the number of seconds in `Retry-After` before retrying. The browser and MCP channels have separate process-wide budgets. |
| Native worker or interpreter result is unexpected | Retain the exact revision, fixture digest, request and receipt privately. Compare against the bounded fixture evidence before retrying. |

## Compiled-service combined restore

The checker runs the actual compiled entry point against a disposable loopback HTTPS identity provider. The child trusts the generated test certificate through `NODE_EXTRA_CA_CERTS`. The test verifies the login callback, PKCE and nonce, browser approval, combined save and restore, restored character continuation, denial of an unauthenticated review and invalid CSRF, and stale-head rejection. It checks that both listeners close. The package stage and keys are then removed.

For a source revision that includes the seeded native relocation capability, pass `--native-relocation` after the full commit ID to add an approved Editor move, parser inventory checks, and a combined restore of the pre-edit state. The [recorded #29 preview](../evidence/release-readiness.md#native-edit-preview-in-the-compiled-service) identifies the exact rehearsal input; it does not establish acceptance of that capability.

For the final rehearsal, record the accepted source and checker commits separately, plus the Node, npm, Git and OpenSSL versions, lockfile and fixture hashes, and extracted archive hash and file count. Require every printed stage result, including listener and temporary-stage cleanup, to pass. Archive the result with the final artifact's production dependency and notice inventory. Record any changed input as a separate run. A [provisional hardened-source run](../evidence/release-readiness.md#provisional-hardened-source-rehearsal) provides an example, not final-candidate evidence.

Repeat the check on the final packaged hardened revision and record its source, artifact, runtime, and adapter identities. The test identity is local to the rehearsal. Actual client qualification follows the host procedure in the [release readiness report](../evidence/release-readiness.md#host-qualification-procedure).
