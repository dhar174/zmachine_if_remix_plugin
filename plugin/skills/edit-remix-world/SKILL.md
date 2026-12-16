---
name: edit-remix-world
description: Preview and apply an explicitly requested fixture assignment or a separate policy amendment through browser approval.
---

Read the [v1 fixture contract](../../references/fixture-mcp.v1.md).

When context advertises `presentation.opening` on a generic Modified branch in Editor mode, compose the owner's requested trimmed `name` (up to 256 characters), `description` (up to 2,048 characters), or both (omitting a field preserves its current value; reject no-ops). Stage `{ "kind": "presentation.opening", ... }` with `prepare_turn`, direct the owner to `approval_url` to review the prior and exact proposed text and approve the digest, commit with `commit_turn` using the exact original arguments, and call `get_turn_context` after commit to refresh the active head and presentation. Once committed, the owner can switch to **Play Modified** on their adventure page or propose another opening revision while still at the opening prompt.

When the fixture advertises `rule.install`, use the typed rule form for explicitly requested behavior authoring. Enter Editor through authenticated browser control, then direct the owner to the candidate approval page to review the definition and approve its exact digest.

When the seeded fixture advertises `bridge.author` at the basalt pedestal, use it for the owner's requested room label and description. Require trusted Editor mode and authenticated approval of the exact candidate before committing. Room authoring keeps the player at the pedestal. If the extension is active, revise its `world:description` through the exact assignment workflow below, using the current `bridge.room_id`.

When the active extension advertises `overlay.inventory`, a deliberate one-time grant uses `operation: "grant"` and the exact local item ID. The owner enters Editor and approves the exact transfer in the browser. A separate lasting possession rule uses the advertised `inventory.possession` guard on the item already held by the player.

For an explicit request to move the held native brass key to the Probe Chamber floor, use `native.relocate` only when the current authenticated Editor context advertises it. Get the key and chamber IDs through `native_objects`, prepare the action alone, and request exact browser approval. Ground the result in the receipt's `native_relocation` observation.

Use a fresh request ID with `set_input_mode` and direct the owner to the authenticated browser control. Ask them to record the exact directive as either a one-time assignment or a policy amendment and share its source reference. Read the authorized compiler context and prepare a typed interpretation grounded in that source.

Report a protected-field rejection. A rule replacement requires an explicit policy amendment, a new recorded source, and separate approval. For a partial replacement, partition the old scope exactly and retain the original rule semantics on the remainder. Direct the owner to the candidate's approval link for an exact review. Then commit with the original inputs, candidate, and digest. Ground the response in the receipt and current view and retain the original fields for retry. Browser-recorded control and exact approval establish authority.
