---
name: mcp-server-setup
description: >-
  Configure, validate, launch, and troubleshoot local MCP coordinator instances
  and tunnels for zmachine_if_remix_plugin (Auth0/OIDC config JSON, strict
  start.ts schema, staging port 3214 vs main port 3213, tunnel-client, and
  ChatGPT Refresh tools errors). Use when setting up or fixing an MCP server
  configuration or staging connection.
---

# MCP Server & Tunnel Setup (`zmachine_if_remix_plugin`)

Configure `engine/src/mcp/start.ts` cleanly using its strict Zod schemas (`configSchema` in `engine/src/mcp/start.ts` and `authConfig` in `engine/src/mcp/auth.ts`). Resolve machine-local paths from Windows User environment variables (`[Environment]::GetEnvironmentVariable('<NAME>', 'User')` or `$env:<NAME>`). Never print or commit secret values, keys, or tokens.

## 1. Local path environment variables (Windows User scope)

| Variable | Purpose |
| --- | --- |
| `ZIRP_WSL_NODE_BIN` | WSL Node binary path (pinned `v24.23.0`) |
| `ZIRP_WSL_STAGING_CONFIG` | WSL staging coordinator config path (port `3214`) |
| `ZIRP_WSL_MAIN_CONFIG` | WSL main owner beta config path (port `3213`, do **not** touch during staging) |
| `ZIRP_TUNNEL_CLIENT_EXE` | Windows `tunnel-client.exe` path |
| `ZIRP_STAGING_TUNNEL_YAML` | Windows staging tunnel profile YAML path |

## 2. Choose the right BorgBrain target

| Target | Port | Config var | Purpose |
| --- | --- | --- | --- |
| Staging | `3214` | `$env:ZIRP_WSL_STAGING_CONFIG` | Active PR / `main` candidate testing (`zmachine-if-remix-staging`) |
| Main beta | `3213` | `$env:ZIRP_WSL_MAIN_CONFIG` | Owner beta — **do not modify during staging work** |

Check running processes before restarting anything:
```bash
ps aux | grep start.js | grep -v grep || true
```

## 3. Strict `config.json` contract (`engine/src/mcp/start.ts`)

Both `configSchema` and `authConfig` use `z.strictObject(...)` — **any unknown field causes startup failure** (`Fixture startup configuration or database could not be opened.`).

Required/common fields for private Z5 beta staging (use placeholders for secrets/JWKS):
- `listen_port`: integer `1..65535` (default staging: `3214`)
- `listen_host`: `"127.0.0.1"` (overridden by `LISTEN_HOST` env)
- `database_file`: absolute path to SQLite DB (outside Git checkout)
- `profile`: `"native-z5"`
- `private_story_files`: `true` (requires `transfer_key_env` pointing to a 64-hex-char env var)
- `private_z5_beta`: `true` (requires `private_story_files: true`, `demo_trace_file` unset, and **either** `native_worker_supervision: "docker-linux-v1"` **or** `cloud_run_in_process_beta: true` — **never both**)
- `in_chat_z5_upload`: `true` (requires `private_z5_beta: true`)
- `heidi_trial`: `false` (incompatible with `native_worker_supervision` and `cloud_run_in_process_beta`)
- `transfer_key_env`: uppercase env var name matching `/^[A-Z][A-Z0-9_]*$/` (value must be 64 lowercase hex chars)
- `auth` (`z.strictObject`):
  - `issuer`, `audience`, `authorization_endpoint`, `token_endpoint` (HTTPS URLs, no username/password/hash)
  - `public_origin` (matches `http://127.0.0.1:<port>` for loopback or HTTPS public URL)
  - `browser_client_id` (must match the intended Auth0 app — verify you are not pointing at the other coordinator's app)
  - `client_secret_env` (optional uppercase env var name)
  - `token_max_age_seconds` (`900..3600`) or `private_demo_max_age_seconds` (`900..28800`, loopback `native-z5` only)
  - `subjects` (array of 1..10 allowed OIDC subject strings)
  - `jwks` (`{ "keys": [ ... ] }`, 1..10 keys)

Note: `PORT` env overrides `listen_port` when set to a positive integer.

## 4. Launch staging coordinator & tunnel

1. **WSL coordinator:** Windows `User`-scope variables are **not** automatically inherited by WSL Bash. From PowerShell, pass the resolved values directly (or export them via `WSLENV=ZIRP_WSL_NODE_BIN:ZIRP_WSL_STAGING_CONFIG`):
   ```powershell
   wsl -e bash -lc 'exec "$1" "$2" "$3"' -- `
     $env:ZIRP_WSL_NODE_BIN `
     '/tmp/zirp-qual-<SHORT>/installed/engine/dist/mcp/start.js' `
     $env:ZIRP_WSL_STAGING_CONFIG
   ```
   Wait for `Fixture native-z5 listening on loopback port 3214`.
2. **PowerShell tunnel (`CONTROL_PLANE_API_KEY` must be set in the shell env):**
   ```powershell
   & $env:ZIRP_TUNNEL_CLIENT_EXE run `
     --profile-file $env:ZIRP_STAGING_TUNNEL_YAML `
     --health.listen-addr 127.0.0.1:0
   ```
   Confirm `$env:ZIRP_STAGING_TUNNEL_YAML` targets `http://127.0.0.1:3214/mcp` (never `3213`).

## 5. Troubleshooting checklist

- **`Fixture startup configuration or database could not be opened.`**:
  `start.ts` catches all startup errors into this single message. Check (a) unknown key in `config.json` or `auth`, (b) missing/invalid 64-hex transfer key under the exact `transfer_key_env` name (rehearsals use `ZIRP_TEST_TRANSFER_KEY`), (c) `engine/native-worker-image.json` missing or `adapter_build` mismatch, (d) incompatible flags (`demo_trace_file` with `private_z5_beta`, or `docker-linux-v1` with `cloud_run_in_process_beta`), (e) SQLite DB path permissions or `user_version`.
- **`invalid control_plane.api_key reference "env:CONTROL_PLANE_API_KEY"`**:
  Set `$env:CONTROL_PLANE_API_KEY` in that PowerShell session before running `$env:ZIRP_TUNNEL_CLIENT_EXE` (never log or commit it).
- **`Couldn't update the app. Try again` on ChatGPT Refresh tools**:
  Verify (a) the staging coordinator is actually listening on `3214`, (b) `tunnel-client.exe` is connected, (c) the Auth0 `browser_client_id` matches the intended app, and (d) re-authenticate the connected app if the token expired before retrying **Refresh tools** and starting a fresh chat.
- **`Play Modified` button missing on `/private-session`**:
  Expected on unpublished drafts (`modified_playable === Boolean(head(modified))`). Stage, approve on `/candidate`, and commit the first Editor change (`presentation.scene`, `remix.entity`, `remix.fact`, or `presentation.opening`) to publish the Modified head.
