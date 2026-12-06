---
name: start-remix-session
description: Start the configured remix fixture and set an initial directive.
---

Read the [v1 fixture contract](../../references/fixture-mcp.v1.md).

1. Ask the user to open the configured browser control page and consent. If that page offers private story import, have the user select a supported file there. Use only the user's launch handle with `open_story_session` and keep the returned session and branch IDs. For an imported combined save, use the session and branch IDs provided by the private browser page with `get_turn_context`. Explain observed opening output and report setup time when the corresponding record includes a command.
2. While the session is a draft, pick a fresh request ID and call `set_input_mode` with `EDITOR` to get the browser link for recording the initial directive. The session stays inactive while the owner records the directive. Ask the owner to sign in if prompted, leave **Initial directive** selected on **Record a fixture directive**, enter the exact text, and click **Record directive**. Then ask for the source reference. The persistent Play and Editor mode buttons are available after the initial directive is committed.
3. Get the compiler context with `get_turn_context` and interpret the recorded text in `prepare_turn`. Show supported and unresolved clauses. The fixture is still a draft. Send the subset link so the owner can select supported clauses and approve the exact policy and patch in the browser.
4. Repeat the identical preparation to retrieve the selected candidate. Commit it using the original target and directive source reference. Describe the opening state from the committed receipt and `get_turn_context`. Preserve the exact commit arguments for recovery.

When the recorded directive permits the pedestal expansion, use `compiler.pedestal_policy` and the fixture contract to scope the allowances, including the exact read-only endpoint participants. Keep the original opening and record a pre-opening mutation as unresolved.
