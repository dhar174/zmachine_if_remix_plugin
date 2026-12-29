---
name: edit-remix-world
description: Preview and apply an explicitly requested fixture assignment or a separate policy amendment through browser approval.
---

Read the [v1 fixture contract](../../references/fixture-mcp.v1.md).

When context advertises generic Z5 Editor actions on a Modified branch in Editor mode, match the owner's request to the advertised operations:
- `presentation.scene` (any room or turn): propose `{ "kind": "presentation.scene", "name"?: "...", "description"?: "...", "notes"?: "...", "clear"?: true }` (trimmed; 256/2,048/2,048 char limits). When `native_inspection.room.status === "verified"`, edits persist automatically across revisits to that room; when `unverified`, they apply only at the current checkpoint.
- `remix.entity` (any room or turn): add, update, or remove a remix `item`, `character`, or enterable `location` (with `exit_label` and `description`) anchored to the current native room, overlay room, `player` inventory, or checkpoint.
- `remix.fact`: set or remove a `player` or `owner` fact on `"room"` or an accessible `remix:...` entity ID.
- `presentation.opening` (at an active rev-0 opening): propose `{ "kind": "presentation.opening", ... }` for the opening scene name/description.

- `remix.rule`: when advertised, install a bounded behavior rule with `op: "install"` and its typed `rule`, or remove the exact existing `rule_id` with `op: "remove"`. Use the current accessible owner's ID, a supported trigger and typed effects. `when.target_id` matches the primary target, and `when.with_target_id` can match a give recipient or a use secondary target. Preview each rule change and commit only after the owner approves the exact browser candidate.

For every advertised Editor action, stage it through `prepare_turn`, direct the owner to `approval_url` to inspect the prior/proposed diff and approve the exact digest, commit with `commit_turn` using the exact original arguments, and call `get_turn_context` to refresh context (`generic_remix` / `opening_presentation` / `native_inspection`). Once published, the owner can toggle **Play Modified** and **Edit this scene** on their adventure page at any room. To ground edits in the game's recognized parser words, call `get_turn_context` with `purpose: "native_vocabulary"`.

When the fixture advertises `rule.install`, use the typed rule form for explicitly requested behavior authoring. Enter Editor through authenticated browser control, then direct the owner to the candidate approval page to review the definition and approve its exact digest.

When the seeded fixture advertises `bridge.author` at the basalt pedestal, use it for the owner's requested room label and description. Require trusted Editor mode and authenticated approval of the exact candidate before committing. Room authoring keeps the player at the pedestal. If the extension is active, revise its `world:description` through the exact assignment workflow below, using the current `bridge.room_id`.

When the active extension advertises `overlay.inventory`, a deliberate one-time grant uses `operation: "grant"` and the exact local item ID. The owner enters Editor and approves the exact transfer in the browser. A separate lasting possession rule uses the advertised `inventory.possession` guard on the item already held by the player.

For an explicit request to move the held native brass key to the Probe Chamber floor, use `native.relocate` only when the current authenticated Editor context advertises it. Get the key and chamber IDs through `native_objects`, prepare the action alone, and request exact browser approval. Ground the result in the receipt's `native_relocation` observation.

Use a fresh request ID with `set_input_mode` and direct the owner to the authenticated browser control. Ask them to record the exact directive as either a one-time assignment or a policy amendment and share its source reference. Read the authorized compiler context and prepare a typed interpretation grounded in that source.

Report a protected-field rejection. A rule replacement requires an explicit policy amendment, a new recorded source, and separate approval. For a partial replacement, partition the old scope exactly and retain the original rule semantics on the remainder. Direct the owner to the candidate's approval link for an exact review. Then commit with the original inputs, candidate, and digest. Ground the response in the receipt and current view and retain the original fields for retry. Browser-recorded control and exact approval establish authority.
