# OAuth 2.1 & Google Gemini Setup Runbook (`zmachine-if-remix`)

Your Z-machine IF Remix MCP server runs on Google Cloud Run in your GCP project **`<YOUR_GCP_PROJECT_ID>`** (for example, `us-central1`):

- **Cloud Run Service URL (`public_origin`):** `https://<YOUR_CLOUD_RUN_URL>` *(If Cloud Run also exposes a regional hash alias such as `https://<YOUR_REGIONAL_HASH_URL>`, always use the exact `public_origin` URL you configured in Gemini, Auth0, and browser links because `server.ts` validates the `Host` header against `public_origin`.)*
- **MCP Server Endpoint (`audience` / `resource`):** `https://<YOUR_CLOUD_RUN_URL>/mcp`
- **OAuth Protected Resource Metadata (RFC 9728):**
  - `https://<YOUR_CLOUD_RUN_URL>/.well-known/oauth-protected-resource`
  - `https://<YOUR_CLOUD_RUN_URL>/.well-known/oauth-protected-resource/mcp`
- **Browser Control OAuth Callback URL:** `https://<YOUR_CLOUD_RUN_URL>/oauth/callback`
- **Health Endpoints:**
  - External check: `https://<YOUR_CLOUD_RUN_URL>/health` (`200 {"ok":true}`)
  - Internal Cloud Run probe: `/healthz` *(Google Front End reserves `/healthz` externally and returns `404` to public callers, while internal Cloud Run startup/liveness probes hit `/healthz` directly.)*

Right now, the Cloud Run service is booted with a **placeholder** OAuth issuer (`https://placeholder.invalid/`) so the service could start cleanly and reveal the exact URL above. Follow the step-by-step instructions below to connect a free **Auth0** OAuth 2.1 tenant (or any standards-compliant OIDC/OAuth 2.1 provider) and activate your Gemini Connected App.

---

## Quick Reference Values to Copy-Paste

| Setting | Exact Value |
| --- | --- |
| **MCP Server URL** | `https://<YOUR_CLOUD_RUN_URL>/mcp` |
| **MCP Resource / Audience (`aud`)** | `https://<YOUR_CLOUD_RUN_URL>/mcp` |
| **Required Scopes** | `probe:import` `probe:read` `probe:stage` `probe:commit` |
| **Browser Control Redirect URI** | `https://<YOUR_CLOUD_RUN_URL>/oauth/callback` |
| **Gemini Redirect URIs (allowlist all 4)** | `https://oauth-redirect.googleusercontent.com/r/*`<br>`https://oauth-redirect-sandbox.googleusercontent.com/r/*`<br>`https://oauth-redirect-test.googleusercontent.com/r/*`<br>`https://oauth-redirect.googleusercontent.com/a/*` |
| **PKCE** | Required (`S256`) |
| **Refresh Token Rotation** | **Disabled** (non-rotating refresh tokens required for persistent Gemini linking) |
| **Access Token TTL** | `<= 3600` seconds (1 hour; matched by `token_max_age_seconds: 3600` in config) |

---

## Part 1: Set Up a Free Auth0 Tenant (Click-by-Click)

If you do not already have an OAuth 2.1 provider, [Auth0](https://auth0.com/) has a free developer tier that supports everything required (PKCE, JWT access tokens, RFC 8414 metadata, JWKS, and Dynamic Client Registration).

### Step 1.1 — Create a Free Auth0 Account & Note Your Domain
1. Sign up at [auth0.com](https://auth0.com/) and create a personal tenant (for example, `my-zmachine.us.auth0.com`).
2. Copy your **Tenant Domain** (e.g. `dev-abc123.us.auth0.com`). Your issuer URL **must** include the trailing slash:
   - `issuer`: `https://<YOUR-AUTH0-DOMAIN>/`
   - `authorization_endpoint`: `https://<YOUR-AUTH0-DOMAIN>/authorize`
   - `token_endpoint`: `https://<YOUR-AUTH0-DOMAIN>/oauth/token`
   - Verify RFC 8414 metadata by opening `https://<YOUR-AUTH0-DOMAIN>/.well-known/oauth-authorization-server` in your browser—confirm it returns JSON with `authorization_endpoint`, `token_endpoint`, and `response_types_supported: ["code"]`.

### Step 1.2 — Create the MCP API (Audience & Scopes)
1. In the Auth0 Dashboard sidebar, go to **Applications → APIs → + Create API**.
2. Fill in:
   - **Name:** `Zmachine IF Remix MCP`
   - **Identifier (Audience):** `https://<YOUR_CLOUD_RUN_URL>/mcp` *(must match your MCP URL verbatim)*
   - **JSON Web Token (JWT) Profile:** `Auth0` (or `RFC 9068`)
   - **Signing Algorithm:** `RS256`
3. Click **Create**.
4. Open the **Permissions** tab of your new API and add all **four** scopes one by one:
   - `probe:import` — Import/open stories and inline Z5 uploads
   - `probe:read` — Read turn context and inspect sessions
   - `probe:stage` — Prepare candidate turns and directives
   - `probe:commit` — Commit turns, play actions, and save/restore
5. Open the **Settings** tab of your new API:
   - Set **Token Expiration (Seconds)** to **`3600`** (or lower, e.g. `1800` or `900` — must be `<= 3600` to match `token_max_age_seconds`).
   - Enable **Allow Offline Access** (so refresh tokens can be issued).
   - Enable **Allow Skipping User Consent** = **OFF** (keep consent enabled for security).
   - Click **Save**.

### Step 1.3 — Create Application #1: Browser Control App (for `/login` & Editor Approvals)
This application authenticates *you* when you open the server's browser approval pages (`/login`, `/private-story`, `/candidate`, `/fixture-control`).
1. In the Auth0 Dashboard, go to **Applications → Applications → + Create Application**.
2. Name it `Zmachine Browser Control`, choose **Regular Web Applications**, and click **Create**.
3. Open its **Settings** tab:
   - Copy **Client ID** → this is your `browser_client_id`.
   - Copy **Client Secret** → this goes into GCP Secret Manager secret `zmachine-oauth-client-secret`.
   - Under **Allowed Callback URLs**, enter:
     ```text
     https://<YOUR_CLOUD_RUN_URL>/oauth/callback
     ```
   - Under **Allowed Web Origins** and **Allowed Logout URLs**, enter:
     ```text
     https://<YOUR_CLOUD_RUN_URL>
     ```
   - Scroll down to **Advanced Settings → OAuth**:
     - Ensure **OIDC Conformant** is **ON**.
     - Ensure **JsonWebToken Signature Algorithm** is **`RS256`**.
   - Click **Save Changes**.

### Step 1.4 — Configure Application #2 (or Dynamic Client Registration) for Gemini
Google Gemini Apps Custom Connected Apps supports **Dynamic Client Registration (DCR)** *or* a **static OAuth Client ID + Secret** (entered under Gemini's **Advanced features → Show more**).

**Recommended (Most Reliable — Static Client ID & Secret):**
Some IdPs reject wildcard redirect URIs during DCR. Creating a dedicated Auth0 app for Gemini gives you full control:
1. Go to **Applications → Applications → + Create Application**.
2. Name it `Zmachine Gemini Connector`, choose **Regular Web Applications**, and click **Create**.
3. Open its **Settings** tab and copy its **Client ID** and **Client Secret** (you will paste these into Gemini in Part 3, *not* into Cloud Run).
4. Under **Allowed Callback URLs**, paste all four Gemini redirect URIs (comma-separated):
   ```text
   https://oauth-redirect.googleusercontent.com/r/*, https://oauth-redirect-sandbox.googleusercontent.com/r/*, https://oauth-redirect-test.googleusercontent.com/r/*, https://oauth-redirect.googleusercontent.com/a/*
   ```
   *(Note: If your IdP rejects `*` wildcards in callback URLs, add the exact callback URL shown in Gemini's Custom App setup dialog or browser address bar when you first test linking.)*
5. Scroll to **Refresh Token Rotation**:
   - Turn **Rotation** **OFF** (Gemini requires **non-rotating refresh tokens** for persistent linking).
6. Under **Advanced Settings → Grant Types**:
   - Ensure **Authorization Code** and **Refresh Token** are checked.
7. Click **Save Changes**.

*(Optional DCR alternative: In Auth0 **Settings → Advanced**, toggle **OIDC Dynamic Application Registration** ON, and set **Default Audience** under **Settings → General** to `https://<YOUR_CLOUD_RUN_URL>/mcp` so dynamically registered clients request JWTs for your MCP audience. Note that static Client ID + Secret in Gemini's Advanced settings is usually simpler and avoids wildcard DCR failures.)*

### Step 1.5 — Get Your Owner Subject (`sub`) and Public JWKS JSON
`engine/src/mcp/auth.ts` strictly enforces:
- `subjects`: an allowlist of exact OIDC `sub` user IDs allowed to access your private engine.
- `jwks`: the **public** verification keys (never include private key fields like `d`, `p`, `q`, `dp`, `dq`, `qi`, `k`, or `oth`).

1. **Find your `sub` (User ID):**
   - In Auth0 Dashboard, go to **User Management → Users**.
   - Click your user account (or create one under **+ Create User** if your tenant has no users yet).
   - Copy the **user_id** shown at the top (for example: `auth0|675f1a2b3c4d5e6f7a8b9c0d` or `google-oauth2|109876543210987654321`).
2. **Download your public `jwks` JSON:**
   - Open `https://<YOUR-AUTH0-DOMAIN>/.well-known/jwks.json` in your browser (or run `curl -sS https://<YOUR-AUTH0-DOMAIN>/.well-known/jwks.json`).
   - Copy the entire JSON object `{"keys": [ ... ]}`.
   - *(Tip: Auth0 JWKS objects contain only public keys; `auth.ts` allows up to 10 keys in `jwks.keys`.)*

---

## Part 2: Upload Your Real OAuth Config to Cloud Run

1. Save a local JSON file **outside** the Git repository (for example, `~/zmachine-config.json` or `%USERPROFILE%\zmachine-config.json`) using this exact structure, replacing every `<...>` placeholder:

```json
{
  "listen_port": 8080,
  "listen_host": "0.0.0.0",
  "database_file": "/data/fixture.sqlite",
  "profile": "native-z5",
  "private_story_files": true,
  "private_z5_beta": true,
  "in_chat_z5_upload": true,
  "cloud_run_in_process_beta": true,
  "transfer_key_env": "TRANSFER_KEY",
  "auth": {
    "issuer": "https://<YOUR-AUTH0-DOMAIN>/",
    "audience": "https://<YOUR_CLOUD_RUN_URL>/mcp",
    "public_origin": "https://<YOUR_CLOUD_RUN_URL>",
    "authorization_endpoint": "https://<YOUR-AUTH0-DOMAIN>/authorize",
    "token_endpoint": "https://<YOUR-AUTH0-DOMAIN>/oauth/token",
    "browser_client_id": "<BROWSER_CONTROL_CLIENT_ID>",
    "client_secret_env": "BROWSER_CLIENT_SECRET",
    "token_max_age_seconds": 3600,
    "subjects": [
      "<YOUR_AUTH0_USER_ID_SUB>"
    ],
    "jwks": {
      "keys": [
        "<PASTE_KEYS_ARRAY_FROM_YOUR_JWKS_JSON>"
      ]
    }
  }
}
```

2. Save your **Browser Control** Client Secret (from Step 1.3) to a temporary file without a trailing newline, upload both secrets to GCP Secret Manager, and delete the local files:

```pwsh
# 1) Upload Browser Control Client Secret (no trailing newline)
[System.IO.File]::WriteAllText("$env:TEMP\zmachine-browser-secret.txt", "<BROWSER_CONTROL_CLIENT_SECRET>")
gcloud secrets versions add zmachine-oauth-client-secret `
  --project=<YOUR_GCP_PROJECT_ID> `
  --data-file="$env:TEMP\zmachine-browser-secret.txt" `
  --quiet
Remove-Item -Force "$env:TEMP\zmachine-browser-secret.txt"

# 2) Upload your real runtime config JSON
gcloud secrets versions add zmachine-fixture-config `
  --project=<YOUR_GCP_PROJECT_ID> `
  --data-file="<PATH_TO_YOUR_CONFIG_JSON>" `
  --quiet
Remove-Item -Force "<PATH_TO_YOUR_CONFIG_JSON>"

# 3) Roll a new Cloud Run revision so it mounts the latest secret versions
gcloud run services update zmachine-if-remix `
  --project=<YOUR_GCP_PROJECT_ID> `
  --region=us-central1 `
  --update-env-vars="CONFIG_REV=$(Get-Date -Format yyyyMMddHHmmss)" `
  --quiet
```

3. Verify the live metadata reflects your Auth0 issuer:

```pwsh
curl.exe -sS https://<YOUR_CLOUD_RUN_URL>/.well-known/oauth-protected-resource
```

You should see `"authorization_servers":["https://<YOUR-AUTH0-DOMAIN>/"]` and all four `probe:*` scopes.

4. Test your Browser Control login by opening:
   `https://<YOUR_CLOUD_RUN_URL>/login`
   Sign in with your Auth0 account—you should land on `/session` (**Open the bundled Z5 fixture**) with links to **Import a private story** (`/private-story`) and **Your private adventures** (`/private-sessions`).

---

## Part 3: Connect to Google Gemini (`gemini.google.com`) & Import Skills

### Step 3.1 — Add the Custom Connected App in Gemini
Prerequisites: Personal Google Account with **Gemini Apps Activity / History turned ON**.

1. Open [gemini.google.com](https://gemini.google.com/).
2. Go to **Settings → Connected Apps → Custom apps → Add a custom app**.
3. Enter:
   - **Name:** `Zmachine IF Remix`
   - **MCP Server URL:** `https://<YOUR_CLOUD_RUN_URL>/mcp`
4. If using the static Gemini Connector app from Step 1.4, click **Advanced features → Show more** and enter:
   - **Client ID:** `<GEMINI_CONNECTOR_CLIENT_ID>`
   - **Client Secret:** `<GEMINI_CONNECTOR_CLIENT_SECRET>`
   - *(If asked for scopes, enter `probe:import probe:read probe:stage probe:commit offline_access`.)*
5. Click **Next / Connect**, sign in with your Auth0 account, and approve the scopes.

### Step 3.2 — Verify in Gemini Developer Mode
1. Enable **Developer Mode** in Gemini settings (if available on your account).
2. Open **Tool Schemas** for `Zmachine IF Remix` and confirm the MCP tools load cleanly (`open_z5_picker`, `open_story_session`, `get_turn_context`, `set_input_mode`, `prepare_turn`, `commit_turn`, `play_adventure_turn`, `inspect_session`, `save_session`, `restore_session`).
3. Start a chat, mention `@Zmachine IF Remix`, ask to upload a Z5 story, and check the **Event Log** to verify authenticated tool calls succeed (`200 OK`).
   - If the inline **Import a Z5 story** card renders, upload your `.z5` file right in chat.
   - If personal Gemini does not render the inline MCP App card, click the returned `browser_url` (`https://<YOUR_CLOUD_RUN_URL>/private-story`), upload your `.z5` file there, and paste the returned `session_id` and `branch_id` into Gemini chat.

### Step 3.3 — Import the 4 Gemini Skills
Each folder in `gemini/skills/` is completely self-contained (includes its own `SKILL.md` and `references/fixture-mcp.v1.md`):
- `gemini/skills/start-remix-session/`
- `gemini/skills/play-remix-story/`
- `gemini/skills/edit-remix-world/`
- `gemini/skills/inspect-remix-session/`

To import them into Gemini:
1. Open [gemini.google.com](https://gemini.google.com/).
2. In the left sidebar, click **Customize** (or **More → Customize**) → **Skills**.
3. Click **Add (`+`) / Upload skill** and upload each of the four skill folders (or zip each individual folder so `SKILL.md` and `references/fixture-mcp.v1.md` sit at the archive root).
4. Review the parsed name/description and click **Create / Import** for each of the four skills.
5. In chat, invoke skills with `/` or `@` alongside `@Zmachine IF Remix`.

---

## Important Note on Saves & Cloud Run Persistence

- **Where saves live:** Game state and combined saves are stored in the server's SQLite database (`/data/fixture.sqlite`), **not** in your browser's `localStorage`.
- **While the container stays running (`--min-instances=1`):** Your sessions and saves persist across separate Gemini chats.
- **Before redeploying or if the container restarts:** Because `/data/fixture.sqlite` is on Cloud Run's ephemeral container filesystem, restarts reset `/data/fixture.sqlite`. To keep a permanent local copy on your computer, open `https://<YOUR_CLOUD_RUN_URL>/private-sessions`, select your adventure, and download a **portable combined save** (which you can re-import anytime via `/private-import`).
