---
name: borgbrain-staging-release
description: >-
  Package a committed revision of zmachine_if_remix_plugin on BorgBrain WSL into
  canonical plugin.tar, deterministic service.tar, pinned Docker worker.tar, and
  private ChatGPT plugin ZIPs for port 3214 staging. Use when asked to build
  BorgBrain packages, rebuild staging/main ZIPs, run docker-linux-v1 supervised
  rehearsals, or provide WSL coordinator restart commands.
---

# BorgBrain Staging & Release Packaging

Package an exact committed revision (`<REV>`, full 40-char lowercase SHA) without disturbing port `3213` main beta. Resolve all machine-local paths from Windows User environment variables (`[Environment]::GetEnvironmentVariable('<NAME>', 'User')` or `$env:<NAME>`).

## Required User Environment Variables

| Variable | Purpose |
| --- | --- |
| `ZIRP_WSL_NODE_BIN` | WSL Node binary path (pinned `v24.23.0`) |
| `ZIRP_WSL_NPM_CLI` | WSL `npm-cli.js` path (`npm 11.12.1`) |
| `ZIRP_WSL_NPM_CACHE` | WSL offline npm cache dir containing all dev + prod packages (avoids `ENOTCACHED` on `yocto-queue`) |
| `ZIRP_WSL_BASE_NODE_TAR` | Pinned Linux amd64 Node base image export (`node-base.tar`) |
| `ZIRP_WSL_ZOD_TGZ` | Pinned `zod` tarball (`zod-4.6.7.tgz`) |
| `ZIRP_WSL_STAGING_CONFIG` | WSL staging `config.json` path (port `3214`) |
| `ZIRP_WSL_PRIOR_ZIP_DIR` | WSL folder holding prior staging/main ZIPs (for reusing `.app.json`) |
| `ZIRP_ARTIFACTS_DIR` | Windows parent folder for output ZIP folders (`zirp-generic-z5-edit-<SHORT>\`) |
| `ZIRP_BETA_ACCEPTANCE_Z5` | Windows path to local unbundled *The Never-Ending Maze* V5 file |
| `ZIRP_TUNNEL_CLIENT_EXE` | Windows `tunnel-client.exe` path |
| `ZIRP_STAGING_TUNNEL_YAML` | Windows staging tunnel profile YAML path |

## Preflight

1. Verify remote `main` and exact commit:
   `git ls-remote origin refs/heads/main` and `git rev-parse <ref>`.
2. Confirm clean working tree and check whether `engine/src/native/` changed (if unchanged, runtime `adapter_build` stays identical, though strict `verify-native-worker-pin.mjs` still binds `worker.tar` to `<REV>` and `service.tar` digest).
3. Check running coordinators before deleting any `/tmp/zirp-qual-*` directory:
   `wsl -e bash -lc 'ps aux | grep start.js | grep -v grep || true'`.

## 1. Export commit to WSL and build `plugin.tar` + `service.tar`

For linked Windows worktrees (whose `.git` points to another drive), export via `git bundle` to `$env:TEMP\zirp-<SHORT>.bundle` and delete it after cloning. Convert the Windows path to `/mnt/...` when passing to `wsl`.

Windows `User`-scope variables are **not** automatically inherited by WSL Bash. Pass resolved PowerShell values into `wsl` or set `WSLENV` before launching WSL (omit `/p` on already-POSIX WSL paths; use `ZIRP_BETA_ACCEPTANCE_Z5/p` for the Windows story path):

```powershell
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

Inside WSL (confirm each variable is non-empty first):
- `NODE="$ZIRP_WSL_NODE_BIN"`
- `NPM_CLI="$ZIRP_WSL_NPM_CLI"`
- **`export npm_config_cache="$ZIRP_WSL_NPM_CACHE"`** (do **not** use a partial cache dir that misses `yocto-queue`).
- `export ZIRP_PACKAGE_NPM_CLI="$NPM_CLI"`
- Clone into `/tmp/zirp-qual-<SHORT>/checkout` and `git checkout "$REV"`.
- Verify & build canonical `plugin.tar`:
  - `"$NODE" engine/scripts/verify-plugin-archive.mjs "$REV"`
  - `git -c core.autocrlf=false -c core.eol=lf archive --format=tar --prefix=zmachine-if-remix/ --output="$DIR/plugin.tar" "$REV" LICENSE plugin`
- Verify & build deterministic `service.tar`:
  - `"$NODE" engine/scripts/verify-service-package.mjs "$REV" --output "$DIR/service.tar"`

## 2. Assemble, load, and pin `worker.tar`

- Inputs:
  - `$DIR/service.tar` (`--service-sha256 <SVC_SHA>`)
  - Base export: `"$ZIRP_WSL_BASE_NODE_TAR"`
  - Zod archive: `"$ZIRP_WSL_ZOD_TGZ"`
- Approved Docker server versions (`engine/src/native/supervisor-docker.ts`): `29.8.0 linux amd64` or `29.10.2 linux amd64`.
- Run `python3 validation/assemble-native-worker-image.py ... --output "$DIR/worker.tar"`, then `docker load -i "$DIR/worker.tar"`.
- Extract `$DIR/service.tar` into `$DIR/installed`, run:
  `"$NODE" "$NPM_CLI" ci --prefix "$DIR/installed/engine" --offline --omit=dev --ignore-scripts --no-audit --no-fund`
- Sign a throwaway Ed25519 `zirp.native-worker-pin.v1` manifest, verify with `validation/verify-native-worker-pin.mjs`, and write `$DIR/installed/engine/native-worker-image.json` (`chmod 700`).

## 3. Supervised `docker-linux-v1` two-story rehearsal (when not waived)

- Use a **fresh empty** scratch dir per story. If `Compiled fixture exited before readiness.` happens right after `docker load`, remove the scratch dir and retry once.
- Pass **`story: readFileSync(...)` (`Buffer`)** and **`expectedSha256`** (not `storyPath`) inside `genericBetaEdit`:
  - `two-room.z5` (`2513f19a93da2e467a5d9060640b02303ee1b13a66755d3cee3a5a6d3420aa60`): `{ moveCommand: "north", returnCommand: "south" }`
  - Local *The Never-Ending Maze* via `$env:ZIRP_BETA_ACCEPTANCE_Z5` converted with `wslpath` (`1d32693f54557e40c2a196157f19565bf8cce0a8145b0666d15c2a4ed9130a96`, read in place, never copied into Git): `{ moveCommand: "south", returnCommand: "north" }`
- Verify `docker ps -a --filter label=org.zirp.worker.archive` shows **0 leftover containers**.
- Record redacted JSON summaries only (never story prose/transcripts).

## 4. Build private ChatGPT ZIPs

- Call `python3 validation/build-private-chatgpt-plugin.py "$DIR/plugin.tar" "$APP_JSON" --source "$REV" --archive-sha256 "$CAN_SHA" --output "$OUT_ZIP"`.
- Confirm `.app.json` IDs have **no `plugin_` prefix** (`asdk_app_...` only).
- Reuse `.app.json` from prior ZIPs in `"$ZIRP_WSL_PRIOR_ZIP_DIR"` via `unzip -p ... .app.json` into a `mktemp` (`chmod 600`) file and `rm -f` immediately after building.
- Copy both ZIPs (`staging` + `main`) to `$env:ZIRP_ARTIFACTS_DIR\zirp-generic-z5-edit-<SHORT>\` and link them with `file:///` forward-slash paths.

## 5. Handback to user

Resolve the values of `ZIRP_WSL_NODE_BIN`, `ZIRP_WSL_STAGING_CONFIG`, `ZIRP_TUNNEL_CLIENT_EXE`, and `ZIRP_STAGING_TUNNEL_YAML` when printing copy-pasteable commands for the user (port `3214`). Remind them to upload the staging ZIP in Chrome ChatGPT, click **Refresh tools**, and open a **fresh chat**. Explicitly report any waived/skipped checks.
