# Z-machine IF Remix: Operations, Compatibility & Engineering Guardrails

- **Public repository privacy:** Never commit local user paths, private ChatGPT app IDs, `CONTROL_PLANE_API_KEY`, OAuth credentials, transfer keys, or uploaded story binaries/transcripts into Git, PR bodies, or public evidence. Read machine-local paths from the configured Windows User environment variables (`ZIRP_*`).
- **Check remote `main` before branching, packaging, or opening PRs:** Run `git ls-remote origin refs/heads/main` (and `git fetch origin main` if ahead) instead of trusting cached local `origin/main`.
- **BorgBrain port separation:** Port `3214` is staging (`$env:ZIRP_WSL_STAGING_CONFIG`, targeted by `$env:ZIRP_STAGING_TUNNEL_YAML`). Port `3213` is the main owner beta (`$env:ZIRP_WSL_MAIN_CONFIG`). Never stop, overwrite, or modify port `3213` during staging work.
- **ChatGPT `.app.json` IDs:** Strip any `plugin_` prefix before calling `validation/build-private-chatgpt-plugin.py`. ChatGPT requires `apps.<name>.id` to start with `asdk_app_`, `connector_`, or `templated_apps_`.
- **ChatGPT + Gemini client parity:** Whenever changing `plugin/skills/*/SKILL.md` or `plugin/references/fixture-mcp.v1.md`, mirror the update into `gemini/skills/*/SKILL.md` and all 4 `gemini/skills/*/references/fixture-mcp.v1.md` copies while preserving each host's relative link paths (`../../references/fixture-mcp.v1.md` in `plugin/` vs `references/fixture-mcp.v1.md` in `gemini/`). Keep tool protocol `1.0.0` additive.
- **Preserve native identity & schema:** Keep overlay/turn work outside the hashed `engine/src/native/` modules and keep SQLite `PRAGMA user_version=6` unchanged unless a migration is approved. Whenever `engine/src/native/` changes (e.g., after rebasing an upstream PR), re-check `nativeIdentity()` and `engine/tests/native-adapter.test.ts`.
- **TypeScript & Zod invariants:**
  - Never leave explicit `undefined` keys in objects passed to `z.json()` (omit unset optional properties when reconstructing state).
  - Include `| undefined` on optional parameter types receiving Zod-parsed outputs (`exactOptionalPropertyTypes: true`).
  - `TurnProposal` `EntityId` requires `^(native|remix):`; map bare `"checkpoint"` anchors to `"remix:checkpoint"` in `EffectRef`s.
  - Serialized `TurnImage` JSON in SQLite `checkpoints` lives in column `body` (not `data`).
- **Generic Z5 Edit & Play Modified invariants:**
  - Check the current `main` receipt and narration contracts (e.g., `#120`/`#127` exact transcript preservation + `generic_remix` attachment on ordinary Modified Play receipts).
  - Never silently discard approved `rooms` or `checkpoint_presentation` edits on `look`/in-place commands or dynamic room reuse; suspend (`checkpoint_suspended: true`) and surface `generic_remix.limitation` across uncertain movement.
  - Reject unsupported fields (e.g., `notes` on overlay `location` entities) instead of dropping them and committing a no-op diff.
  - Keep `z5-inspector.ts` pure (no coordinator/SQLite/IO imports), bounds-checked, depth-1 abbreviation capped, and cycle-guarded (depth 16), supporting ZIL `ROOMS` containers and vehicles.
- **Workflow & evidence discipline:** Get explicit plan approval before multi-step implementation, run a scoped read-only `zmachine-acceptance-reviewer` pass on substantive diffs (when not waived), verify static (`typecheck`, `lint`, `build`) + tests + runtime separately, and never report skipped/cancelled/waived checks as passed.
