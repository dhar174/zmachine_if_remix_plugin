---
name: start-remix-session
description: Open or continue a private adventure, or start a fixture remix draft.
---

Read the [v1 fixture contract](references/fixture-mcp.v1.md).

If the player gives a session and branch or the picker supplies an `ADVENTURE_OPEN` result, call `get_turn_context` with those IDs. For a new private Z5 story, call `open_z5_picker` with `version: "1.0.0"` when the tool is available. A `PICKER_OPEN` result carries the **Import a Z5 story** card. Invite the player to choose a local file, select **Play Original** or **Edit**, and click **Upload & open** in the card. Wait for the committed reference before opening a story. The result's `browser_url` is the fallback link. Offer it if the player reports that the card is unavailable or asks for the browser picker. If the tool is absent, offer the configured owner-authenticated browser picker.

In Gemini, after calling `open_z5_picker`, **always** display the result's `browser_url` as a clickable link right away alongside any inline-picker instructions (do not assume the inline card is visible to the player). If the inline picker card renders, the player can upload there and send the committed `session_id` and `branch_id` into chat; otherwise, they click `browser_url` to upload in their signed-in browser and paste the returned `session_id` and `branch_id` into chat, which you then pass directly to `get_turn_context`.

For the private Z5 beta, **Play Original** starts the story with no directive. **Edit** (or **Edit from here** / **Edit from opening** once Original has progressed) opens Modified in Editor mode where `presentation.scene`, `remix.entity`, `remix.fact` (plus `presentation.opening` at an active opening) can customize the story after authenticated browser approval; **Play Modified** becomes available once the first approved edit commits, and the owner can switch between **Play Modified** and **Edit this scene** on their adventure page at any room. Present any active `generic_remix` (`scene_presentation`, anchored entities/overlay room) or `opening_presentation` visibly alongside `native_latest` in readable prose or quotations. Address the player in the story's voice, preserve its words, and invite their next action at the real prompt. Use the adventure page for version selection. Avoid routine setup and qualification language once the player is in the story.

After opening or resuming, follow `play-remix-story` for each player action and `inspect-remix-session` for exact history. In Play, a request to rewrite a native exit is an unsupported edit unless the advertised capabilities can perform it. Explain the limitation, keep the current state, and wait for a new choice. A failed prerequisite ends the dependent action. Do not send the edit text as a parser command or take the unchanged exit. For exact original text, call `inspect_session` with `query.kind: transcript` and link the returned `transcript_url`. Generated chat quotations cannot replace that link. In Modified, blend the visible native and approved remix details in one scene. Use **Original game output** after that scene only when the player requests exact text or the presentation preference is enabled.

For an imported combined save, use the session and branch IDs returned by the private browser page with `get_turn_context`. Describe the restored Play state and pending input from that context, then continue from the restored head.

For a fresh draft:

1. Use only the user's launch handle with `open_story_session` and keep the returned session and branch IDs. Explain the observed opening and report setup time when the record includes a setup command.
2. Pick a fresh request ID and call `set_input_mode` with `EDITOR` to get the browser link for recording the initial directive. The session stays inactive while the owner records the directive. Ask the owner to sign in if prompted, leave **Initial directive** selected on **Record a fixture directive**, enter the exact text, and click **Record directive**. Then ask for the source reference. The persistent Play and Editor mode buttons are available after the initial directive is committed.
3. Get the compiler context with `get_turn_context` and interpret the recorded text in `prepare_turn`. Show supported and unresolved clauses. The fixture is still a draft. Send the subset link so the owner can select supported clauses and approve the exact policy and patch in the browser.
4. Repeat the identical preparation to retrieve the selected candidate. Commit it using the original target and directive source reference. Describe the opening state from the committed receipt and `get_turn_context`. Preserve the exact commit arguments for recovery.

When the recorded directive permits the pedestal expansion, use `compiler.pedestal_policy` and the fixture contract to scope the allowances, including the exact read-only endpoint participants. Keep the original opening and record a pre-opening mutation as unresolved.
