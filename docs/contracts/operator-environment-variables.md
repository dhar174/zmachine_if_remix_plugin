# Operator Environment Variables, MCP Setup, and Client Compatibility

This reference lists the environment variables used across local Windows/WSL operations, MCP coordinator startup, offline packaging, Docker worker rehearsals, Cloud Run deployment, and ChatGPT/Gemini client updates for `zmachine_if_remix_plugin`.

The companion Antigravity workspace plugin lives separately in [`.agents/plugins/zmachine-ops/`](../../.agents/plugins/zmachine-ops/) and references these variable names instead of machine-local paths, so both the plugin and this document stay safe to commit and share in a public repository.

> **Never commit secret values or machine-local paths.** Store secrets (`CONTROL_PLANE_API_KEY`, transfer keys, OAuth client secrets, private `.app.json` mappings, Auth0/OIDC IDs, and story binaries) outside Git and outside plugin archives. Never log or paste their values into PRs, issues, or public evidence.

## 1. Local path variables (Windows `User` scope)

Operators using a Windows host with a WSL2 Linux coordinator (for example the BorgBrain staging layout documented in [borgbrain-signed-beta-d1b2f63.md](../evidence/borgbrain-signed-beta-d1b2f63.md)) store machine-local paths in permanent Windows `User` environment variables. Other operating systems can export the same names in shell configuration outside the repository.

| Variable | Format / Scope | What it is for | Where it is used |
| --- | --- | --- | --- |
| `ZIRP_WSL_NODE_BIN` | Absolute WSL path (file) | Points to the pinned Node.js executable (`v24.23.0`, matching `engine/.node-version` and the packaged runtime identity). Keeps builds, package checks, and coordinators on the exact qualified Node/V8 version instead of a drifting system `node`. | Packaging (`verify-plugin-archive.mjs`, `verify-service-package.mjs`), offline `npm ci`, and launching `engine/dist/mcp/start.js`. |
| `ZIRP_WSL_NPM_CLI` | Absolute WSL path (file) | Points to the pinned `npm-cli.js` (`npm 11.12.1`). | Passed to `ZIRP_PACKAGE_NPM_CLI` during deterministic service packaging and invoked directly with `ZIRP_WSL_NODE_BIN` for offline installs (`npm ci --offline --omit=dev --ignore-scripts`). |
| `ZIRP_WSL_NPM_CACHE` | Absolute WSL path (dir) | Points to a **complete** offline npm cache containing all locked dev and production dependencies. | Exported as `npm_config_cache` before running `verify-service-package.mjs`. Using a partial cache causes offline failures such as `ENOTCACHED` on transitive dependencies (for example `yocto-queue`). |
| `ZIRP_WSL_BASE_NODE_TAR` | Absolute WSL path (file) | Points to the pinned Linux amd64 Node base Docker image export (`node-base.tar`). | Passed to `validation/assemble-native-worker-image.py` when building `worker.tar` for `docker-linux-v1` supervision. |
| `ZIRP_WSL_ZOD_TGZ` | Absolute WSL path (file) | Points to the pinned `zod` runtime tarball (`zod-4.6.7.tgz`). | Passed to `validation/assemble-native-worker-image.py` when assembling the confined native worker image. |
| `ZIRP_WSL_STAGING_CONFIG` | Absolute WSL path (file) | Points to the staging MCP coordinator's strict `config.json` (loopback port `3214`, `private_z5_beta: true`, `in_chat_z5_upload: true`, `native_worker_supervision: "docker-linux-v1"`). | Passed as the sole CLI argument to `engine/dist/mcp/start.js` for staging candidate testing. Keep outside Git checkouts. |
| `ZIRP_WSL_MAIN_CONFIG` | Absolute WSL path (file) | Points to the separate main owner beta coordinator's strict `config.json` (loopback port `3213`). | Named explicitly to maintain port/config isolation: **never** overwrite, stop, or point staging tunnels/ZIPs at port `3213`. |
| `ZIRP_WSL_PRIOR_ZIP_DIR` | Absolute WSL path (dir) | Points to a restricted directory holding previous private ChatGPT plugin ZIPs. | Packaging extracts `.app.json` from a prior ZIP (`unzip -p ... .app.json`) into a `chmod 600` temp file for `validation/build-private-chatgpt-plugin.py`, then deletes the temp file immediately so private app IDs never touch Git. |
| `ZIRP_TUNNEL_CLIENT_EXE` | Absolute Windows path (file) | Points to the OpenAI `tunnel-client.exe` executable. | Started on Windows to expose the local loopback staging MCP endpoint (`http://127.0.0.1:3214/mcp`) to ChatGPT. |
| `ZIRP_STAGING_TUNNEL_YAML` | Absolute Windows path (file) | Points to the staging tunnel profile YAML (`--profile-file`). | Passed to `ZIRP_TUNNEL_CLIENT_EXE run`. Must target port `3214` (never `3213`) and reference `env:CONTROL_PLANE_API_KEY`. |
| `ZIRP_ARTIFACTS_DIR` | Absolute Windows path (dir) | Parent folder outside all Git checkouts/worktrees where built private plugin ZIP folders (such as `zirp-generic-z5-edit-<SHORT>\`) are copied. | Destination for manual ChatGPT plugin ZIP upload after WSL packaging finishes. |
| `ZIRP_BETA_ACCEPTANCE_Z5` | Absolute host path (file) | Points to a local, unbundled copy of *The Never-Ending Maze* raw V5 release (SHA-256 `1d32693f54557e40c2a196157f19565bf8cce0a8145b0666d15c2a4ed9130a96`). | Read directly by `private Z5 beta` tests in `engine/tests/fixture-mcp.test.ts` (see [issue-106-private-z5-beta.md](issue-106-private-z5-beta.md#verify-a-retained-candidate)) and passed via `wslpath` during two-story supervised rehearsals without copying third-party bytes into Git or packages. |

### Setting and inspecting these variables on Windows

Set permanent `User`-scope values locally (never in tracked scripts or `.env` files inside the repository):

```powershell
# Example pattern — substitute your own local paths outside the repo
[Environment]::SetEnvironmentVariable('ZIRP_WSL_NODE_BIN', '/path/to/node/bin/node', 'User')
[Environment]::SetEnvironmentVariable('ZIRP_ARTIFACTS_DIR', 'C:\path\to\restricted-artifacts', 'User')

# Read back a configured variable in the current PowerShell session
[Environment]::GetEnvironmentVariable('ZIRP_WSL_STAGING_CONFIG', 'User')
```

Open a new terminal after setting permanent `User` variables so `$env:ZIRP_*` picks them up in PowerShell.

**Passing Windows `User` variables into WSL:** Windows `User`-scope variables are **not** automatically inherited by Linux shells inside WSL. Either pass the resolved PowerShell values directly on the `wsl` command line, or opt them into `WSLENV` for that session (omit `/p` on variables that already hold WSL POSIX paths; add `/p` only for Windows paths such as `ZIRP_BETA_ACCEPTANCE_Z5` so WSL translates them automatically):

```powershell
# Export selected Windows User variables into WSL for the current PowerShell session
$env:WSLENV = (@(
  $env:WSLENV
  'ZIRP_WSL_NODE_BIN'
  'ZIRP_WSL_NPM_CLI'
  'ZIRP_WSL_NPM_CACHE'
  'ZIRP_WSL_BASE_NODE_TAR'
  'ZIRP_WSL_ZOD_TGZ'
  'ZIRP_WSL_STAGING_CONFIG'
  'ZIRP_WSL_PRIOR_ZIP_DIR'
  'ZIRP_BETA_ACCEPTANCE_Z5/p'
) | Where-Object { $_ }) -join ':'
```

Without `WSLENV` (or an explicit PowerShell-resolved argument), `"$ZIRP_WSL_NODE_BIN"` inside a WSL Bash shell expands to an empty string.

## 2. Secret and tunnel variables (session / secret manager only)

These hold sensitive credentials and should **not** be stored in Git, plugin files, or permanent plaintext docs.

| Variable | Format / Constraint | What it is for | Where it is used |
| --- | --- | --- | --- |
| `CONTROL_PLANE_API_KEY` | Opaque API key (shell env only) | Authenticates `tunnel-client.exe` to the tunnel control plane when referenced by `env:CONTROL_PLANE_API_KEY` in `ZIRP_STAGING_TUNNEL_YAML`. | Set in the PowerShell session immediately before running `tunnel-client.exe`. Missing it causes `invalid control_plane.api_key reference "env:CONTROL_PLANE_API_KEY"`. |
| `<transfer_key_env>` (e.g. `TRANSFER_KEY` or `ZIRP_TEST_TRANSFER_KEY`) | Variable **name** matching `^[A-Z][A-Z0-9_]*$`; value is **64 lowercase hex chars** (32 bytes) | Signs and protects private story transfers and portable combined saves when `private_story_files: true`. The JSON config stores only the variable *name* in `transfer_key_env`. | Read by `engine/src/mcp/start.ts` (`process.env[config.transfer_key_env]`). On Cloud Run, supply it via Secret Manager (`TRANSFER_KEY` in [gemini/OAUTH-SETUP.md](../../gemini/OAUTH-SETUP.md)); rehearsals inject a disposable `ZIRP_TEST_TRANSFER_KEY`. |
| `<client_secret_env>` (e.g. `BROWSER_CLIENT_SECRET`) | Optional variable **name** matching `^[A-Z][A-Z0-9_]*$` | OAuth 2.1 client secret for the Browser Control app that authenticates `/login`, `/oauth/callback`, `/private-story`, and `/candidate` approval pages. | Read by `engine/src/mcp/auth.ts` (`process.env[config.client_secret_env]`). If unset when `auth.client_secret_env` is configured, startup fails before listening. |

## 3. Coordinator runtime overrides (`engine/src/mcp/start.ts`)

Both `configSchema` (`engine/src/mcp/start.ts`) and `authConfig` (`engine/src/mcp/auth.ts`) use `z.strictObject(...)`, so any unknown key in `config.json` fails startup. Two runtime environment variables can override listener binding from `config.json`:

| Variable | Format / Constraint | What it is for | Where it is used |
| --- | --- | --- | --- |
| `PORT` | Positive integer (`1..65535`) | Overrides `config.listen_port` when non-empty. | Injected by managed hosts such as Cloud Run (typically `8080`). Non-numeric or zero values fail startup. |
| `LISTEN_HOST` | Non-empty host string (`1..256` chars) | Overrides `config.listen_host` (default `127.0.0.1`). | Set to `0.0.0.0` in container hosts such as Cloud Run. Note that non-`private_story_files` `native-z5` and `auth.private_demo_max_age_seconds` require `127.0.0.1` and matching loopback `public_origin`. |

## 4. Packaging, rehearsal, and verification variables

These are read directly by repository scripts and CI workflows.

| Variable | What it is for | Where it is used |
| --- | --- | --- |
| `ZIRP_PACKAGE_NPM_CLI` | Selects a trusted local `npm-cli.js` (`npm 11.12.1`) so the packager invokes it with its own Node binary rather than the system `npm` wrapper. | `engine/scripts/verify-service-package.mjs` (also set in `.github/workflows/service-package-reproduction.yml` and [issue-32-service-package-v1.md](issue-32-service-package-v1.md)). Set from `ZIRP_WSL_NPM_CLI` on WSL. |
| `npm_config_cache` | Standard npm cache directory override. Must point to a complete offline cache (such as `ZIRP_WSL_NPM_CACHE`) during `verify-service-package.mjs` and `npm ci --offline`. | `engine/scripts/verify-service-package.mjs` and WSL offline installation steps. |
| `ZIRP_TEST_OPENSSL` | Optional absolute path to an OpenSSL executable for generating temporary loopback TLS certificates during rehearsals. On Windows, Git's bundled OpenSSL is detected automatically if unset. | `engine/scripts/compiled-restore-rehearsal.mjs` (documented in [issue-32-operator-runbook.md](issue-32-operator-runbook.md)). |
| `ZIRP_TEST_TRANSFER_KEY` | Disposable 64-hex-character key generated inside rehearsal runs for `private_story_files` / `private_z5_beta` verification. Never reuse for a real store. | `engine/scripts/compiled-restore-rehearsal.mjs`. |
| `NODE_EXTRA_CA_CERTS` | Standard Node.js TLS CA bundle override allowing the compiled rehearsal subprocess to trust the disposable loopback IdP certificate. | `engine/scripts/compiled-restore-rehearsal.mjs`. |
| `ZIRP_101_TEST_JOURNAL`, `ZIRP_101_TEST_RUN`, `ZIRP_101_TEST_TOKEN` | Internal negative-assertion variables verified to be `undefined` inside worker recovery smoke tests. Operators should leave them unset. | `validation/issue-101-worker-recovery-contenders-smoke.mjs`. |

## 5. How the variables connect across workflows

### A. Start or restart the staging MCP server and tunnel (port `3214`)

1. Confirm no unintended coordinator is already holding the port (`ps aux | grep start.js | grep -v grep || true`). Keep port `3213` (`ZIRP_WSL_MAIN_CONFIG`) untouched during staging work.
2. From PowerShell, pass the resolved values directly into WSL (or set `WSLENV` as shown in Section 1 before running the Bash snippet inside WSL):
   ```powershell
   wsl -e bash -lc 'exec "$1" "$2" "$3"' -- `
     $env:ZIRP_WSL_NODE_BIN `
     '/tmp/zirp-qual-<SHORT>/installed/engine/dist/mcp/start.js' `
     $env:ZIRP_WSL_STAGING_CONFIG
   ```
   If you are already inside a WSL shell with those variables exported (via `WSLENV` or your shell profile):
   ```bash
   "$ZIRP_WSL_NODE_BIN" \
     /tmp/zirp-qual-<SHORT>/installed/engine/dist/mcp/start.js \
     "$ZIRP_WSL_STAGING_CONFIG"
   ```
   Wait for `Fixture native-z5 listening on loopback port 3214`.
3. In PowerShell, set `CONTROL_PLANE_API_KEY` for that session only, then start the tunnel targeting port `3214`:
   ```powershell
   & $env:ZIRP_TUNNEL_CLIENT_EXE run `
     --profile-file $env:ZIRP_STAGING_TUNNEL_YAML `
     --health.listen-addr 127.0.0.1:0
   ```
4. If startup prints `Fixture startup configuration or database could not be opened.`, `start.ts` collapsed the underlying error. Check:
   - unknown keys in `config.json` or `auth` (`z.strictObject`),
   - missing or non-64-hex value under the exact `transfer_key_env` name,
   - missing `engine/native-worker-image.json` or mismatched `adapter_build`,
   - incompatible flags (`demo_trace_file` with `private_z5_beta`, or `docker-linux-v1` with `cloud_run_in_process_beta`),
   - SQLite path permissions or `PRAGMA user_version` (`6` on current `main`).

### B. Package and update a committed revision on WSL

1. Verify remote `main` first (`git ls-remote origin refs/heads/main`) and select the full 40-character commit SHA (`<REV>`). If exporting from a linked Windows worktree whose `.git` points to a host path, use `git bundle create` and clone that bundle inside WSL.
2. Before running packaging commands inside WSL from Windows, export the variables via `WSLENV` (Section 1) or pass the resolved PowerShell values into the WSL command. Inside WSL, confirm each required `ZIRP_WSL_*` variable is non-empty, export `npm_config_cache="$ZIRP_WSL_NPM_CACHE"` and `ZIRP_PACKAGE_NPM_CLI="$ZIRP_WSL_NPM_CLI"`, then use `"$ZIRP_WSL_NODE_BIN"` to run:
   - `engine/scripts/verify-plugin-archive.mjs "$REV"` and `git archive` for canonical `plugin.tar`,
   - `engine/scripts/verify-service-package.mjs "$REV" --output "$DIR/service.tar"` for deterministic `service.tar`.
3. Assemble and load `worker.tar` with `validation/assemble-native-worker-image.py` using `$DIR/service.tar`, `ZIRP_WSL_BASE_NODE_TAR`, and `ZIRP_WSL_ZOD_TGZ`. Extract `service.tar`, run offline `npm ci` with `ZIRP_WSL_NODE_BIN` and `ZIRP_WSL_NPM_CLI`, verify the signed pin manifest, and write `installed/engine/native-worker-image.json` (`chmod 700`).
4. When running the supervised `docker-linux-v1` two-story rehearsal, use a fresh empty scratch directory per story, pass `story` as a `Buffer` plus `expectedSha256` (including the local V5 file at `ZIRP_BETA_ACCEPTANCE_Z5` read in place via `wslpath`), and confirm `docker ps -a --filter label=org.zirp.worker.archive` shows zero leftover containers.
5. Build private ChatGPT plugin ZIPs using `validation/build-private-chatgpt-plugin.py` with `.app.json` extracted temporarily from `ZIRP_WSL_PRIOR_ZIP_DIR` (stripping any `plugin_` prefix—ChatGPT accepts only `asdk_app_`, `connector_`, or `templated_apps_`). Copy the resulting ZIPs to `$env:ZIRP_ARTIFACTS_DIR\zirp-generic-z5-edit-<SHORT>\`, upload the staging ZIP in ChatGPT, click **Refresh tools**, and open a fresh chat.

### C. Update MCP endpoints and maintain Gemini compatibility (`gemini/`)

Gemini and ChatGPT share the exact same MCP server (`protocol version: "1.0.0"`) and Auth0/OIDC verification contract (`engine/src/mcp/auth.ts`):

- **Runtime variables on Cloud Run or hosted HTTPS endpoints:** follow [gemini/OAUTH-SETUP.md](../../gemini/OAUTH-SETUP.md). Set `PORT` (`8080`), `LISTEN_HOST` (`0.0.0.0`), `cloud_run_in_process_beta: true` (never combined with `docker-linux-v1`), `transfer_key_env: "TRANSFER_KEY"`, and `auth.client_secret_env: "BROWSER_CLIENT_SECRET"`, supplying both secret values via GCP Secret Manager. Use non-rotating refresh tokens for Gemini's Auth0 connector app and allowlist all four Gemini redirect URIs listed in `gemini/OAUTH-SETUP.md`.
- **Local tunnel / staging updates:** when testing the same revision against Gemini or ChatGPT, verify the Auth0 `browser_client_id` matches the intended app for that coordinator (`3214` staging vs `3213` main beta) and check `/.well-known/oauth-protected-resource` returns the expected issuer and all four `probe:*` scopes.
- **Skill and reference parity:** whenever `plugin/skills/*/SKILL.md` or `plugin/references/fixture-mcp.v1.md` changes, mirror the content into `gemini/skills/*/SKILL.md` and all four `gemini/skills/*/references/fixture-mcp.v1.md` copies while preserving each host's relative link paths (`../../references/fixture-mcp.v1.md` in `plugin/` vs `references/fixture-mcp.v1.md` in `gemini/`). Keep `plugin/` strictly limited to its allowlisted 6 files (plus root `LICENSE`) so `verify-plugin-archive.mjs` continues to pass.
- **Re-importing Gemini skills:** each folder under `gemini/skills/` is self-contained (with its own `SKILL.md` and `references/fixture-mcp.v1.md`). After updating those files on `main`, re-upload the updated folders in Gemini **Customize → Skills** and verify tool schemas under Developer Mode.

## Related references

- [Fixture operator and rehearsal runbook](issue-32-operator-runbook.md)
- [Internal service package v1](issue-32-service-package-v1.md)
- [Private Z5 beta setup and play](issue-106-private-z5-beta.md)
- [Gemini OAuth 2.1 setup runbook](../../gemini/OAUTH-SETUP.md)
- [Antigravity workspace plugin (`zmachine-ops`)](../../.agents/plugins/zmachine-ops/plugin.json)
