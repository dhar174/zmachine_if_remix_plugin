---
name: client-parity-and-gemini
description: >-
  Keep ChatGPT (plugin/) and Gemini (gemini/) connectors, skills, and MCP
  reference docs in strict parity for zmachine_if_remix_plugin while preserving
  verify-plugin-archive.mjs allowlist and relative links. Use when adding or
  changing MCP actions, Play/Edit/Start/Inspect skills, or Gemini connector
  compatibility.
---

# ChatGPT (`plugin/`) & Gemini (`gemini/`) Client Parity

Both ChatGPT and Gemini clients consume the same MCP server (`version: "1.0.0"`), so every skill or tool-contract edit must stay synchronized across both trees.

## 1. Exact file mapping

| Shared ChatGPT source (`plugin/`) | Gemini mirrors (`gemini/`) |
| --- | --- |
| `plugin/references/fixture-mcp.v1.md` | `gemini/skills/edit-remix-world/references/fixture-mcp.v1.md` |
| | `gemini/skills/inspect-remix-session/references/fixture-mcp.v1.md` |
| | `gemini/skills/play-remix-story/references/fixture-mcp.v1.md` |
| | `gemini/skills/start-remix-session/references/fixture-mcp.v1.md` |
| `plugin/skills/edit-remix-world/SKILL.md` | `gemini/skills/edit-remix-world/SKILL.md` |
| `plugin/skills/inspect-remix-session/SKILL.md` | `gemini/skills/inspect-remix-session/SKILL.md` |
| `plugin/skills/play-remix-story/SKILL.md` | `gemini/skills/play-remix-story/SKILL.md` |
| `plugin/skills/start-remix-session/SKILL.md` | `gemini/skills/start-remix-session/SKILL.md` |

Connector-specific manifests (update only when connector/auth setup changes):
- ChatGPT: `plugin/plugin.json`
- Gemini: `gemini/gemini-extension.json`, `gemini/OAUTH-SETUP.md`

## 2. Parity rules

1. **Preserve relative link paths:**
   - Inside `plugin/skills/<name>/SKILL.md`, link `[v1 fixture contract](../../references/fixture-mcp.v1.md)`.
   - Inside `gemini/skills/<name>/SKILL.md`, link `[v1 fixture contract](references/fixture-mcp.v1.md)`.
2. **Keep `plugin/` archive allowlist exact:**
   `engine/scripts/verify-plugin-archive.mjs` rejects any file under `plugin/` outside those 6 files (`plugin.json`, `references/fixture-mcp.v1.md`, and the 4 `SKILL.md` files) plus root `LICENSE`. Do not drop extra assets or notes inside `plugin/`.
3. **Keep Play Modified narration rules aligned:**
   - Generic Z5 remixes do not binary-patch the VM; `native_output` / `native_latest` remain unaltered original story text.
   - Instruct both clients to check `generic_remix` (returned on both `play_adventure_turn` receipts and `get_turn_context`) and active `opening_presentation`: treat `scene_presentation` as the primary room title/description while preserving native clues/events/refusals separately.
   - Instruct both clients to surface `generic_remix.limitation` clearly when room identity is unverified or dynamically reused (`checkpoint_suspended: true`).
4. **Verify after edits:**
   - Compare all 5 `fixture-mcp.v1.md` copies (`plugin/references/` + 4 `gemini/skills/*/references/`) for identical content.
   - Confirm `verify-plugin-archive.mjs <full-40-char-commit>` passes with `archives_identical: true`, `contents_match_commit: true`, and `0` privacy scan hits.
   - Keep `mcp/tools.ts` schemas additive (`version: "1.0.0"`) and note whether `Refresh tools` + a fresh chat is needed after uploading the new ZIP.
