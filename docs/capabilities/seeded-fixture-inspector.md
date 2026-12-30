# Seeded fixture native inspection

The authenticated `inspect_session` tool exposes a read-only projection for the redistributable Z5 fixture. The capability is bound to story SHA-256 `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b`, the registered runtime and adapter builds, and `format:ifvms-v2`. It accepts checkpoints at line and character prompts. A halted boundary, another story, an incompatible build, or an unsupported operation cannot activate this capability. [Issue #28](https://github.com/dhar174/zmachine_if_remix_plugin/issues/28)

The internal capability record describes its operation, preconditions, read set, empty write set, dependent effects, checkpoint strategy, and focused test path. It also records the SHA-256 of the loaded inspector module. The existing adapter identity predates that module, so its separate digest identifies the inspector implementation without changing saved checkpoint identities.

| Surface | Coverage in this slice |
| --- | --- |
| Visible objects and player | Existing fixture projection supplies the current room, visible objects, inventory, and player. IDs use `native:<story-sha256>:<object-number>`. Existing `native:object-<number>` aliases work only within this exact fixture capability. |
| Structural parent | Reported when the parent is also visible, or as a known absence for object zero. Other parents are unknown. A root object is not automatically classified as a room. |
| Attributes | Authenticated Editor inspection includes the visible vault door's mapped locked and open states. Play returns no mapped attributes. Other attribute semantics remain unknown. |
| Parser synonyms | The seeded fixture may return `synonyms` for objects in the current scene or inventory. Each value is a decoded dictionary token referenced by the fixture's verified Inform `name` property. The current checkpoint's references must match the exact story's references. |
| Other properties and semantic role | Unknown. Numeric field meanings require story-specific evidence. |
| Player teleport, item relocation, personality takeover | Unsupported. The capability lookup returns `CAPABILITY_MISSING`. |
| F11 pedestal bridge | Existing separately verified capability, with its own preconditions. [Bridge evidence](../evidence/g4-native-extension-bridge.md) |

The duplicate red and blue tokens have the same display name and different namespaced IDs. A display name does not select either object. An exact ID can select a visible object, while an unavailable or foreign ID yields a generic failure.

Synonyms are parser tokens and may use the dictionary's shortened spelling. Object selection still requires an exact ID. Generic Z5 inspection continues to withhold object synonyms until it has a verified source of current object visibility.

## Evidence and integration boundary

On Windows with Node 24.13.0, `node --test tests/native-inspector.test.ts` passed five tests. They exercised the seeded fixture, exact identity mismatches, duplicate names, visible hierarchy, real line and character prompts, mapped door transitions, and unchanged checkpoint and continuation after inspection. The test compares the restored continuation's captured checkpoint and relevant fingerprint. It excludes undo depth from the continuation comparison because checkpoint restoration reconstructs the supported state without restoring the interpreter's undo stack.

The authenticated MCP regression `node --test --test-name-pattern="authenticated native object inspection" tests/fixture-mcp.test.ts` passed. It exercises owner and reader scope, foreign-owner and stale-head rejection, draft withholding, Play and Editor attribute visibility, altered story and build identities, a mismatched stored payload, combined restore, and unchanged stored images and clocks during inspection. Successful and denied Play reads leave the head, checkpoint, request, event, authority, and checkpoint-link rows unchanged. Its prior-adapter case relabels a current fixture image with the known compatible #21 adapter identity and verifies inspection after reopening the store.

The source-mode run used runtime build `d225d898a0c93b7efc020549d16bda391561632c3cc5b06dc62119d498863454`, adapter build `d2db44d991a9baf29069424400c00e606984960db73e51601c4f82c477faf078`, and inspector module digest `9b7218587b17a3e5ead249b666eea6744890dc40980927004aa1519028e20875`. The integration worktree started at `124bdd2a1040023072a493244ff671aea3185319`.

After `npm run build`, a compiled-module smoke check opened the fixture, seeded it, captured a checkpoint, and inspected four visible entities. That run used adapter build `90ec55a92dd8e0761e7b00cb2238b473e35e1319b01623010368e104ac20ca7b` and inspector digest `2d498877f45c40289045eb2e3d2475cd521ec2ac56c1c98f93aa6e3735bc451f`. The complete focused suites ran against the TypeScript source modules.

The service requires the authenticated owner and exact current head, verifies the committed image and native payload before inspection, and limits the result to the active native scene. It withholds this capability in inactive drafts and while an overlay is active, including in Editor mode. The existing #27 loop regression covers the active-overlay denial. Live-host and independent-review checks remain outstanding.

## Candidate relocation for later investigation

The brass key is a candidate non-player item for a later exact-fixture relocation capability. Its object parent, the source and destination child/sibling links, and the key's moved state are structural dependencies to investigate. The key also participates in the locked vault progression. Native actions may advance the world clock and trigger the scheduled chime, and the existing adapter observes those effects. A proposed direct relocation needs its own operation semantics, complete effect and policy coverage, checkpoint recovery, and independent tests before it can be enabled. [Fixture source](../../tests/fixtures/zmachine/fixture.inf) · [Existing native rules](../../engine/src/native/fixture-rules.ts)
