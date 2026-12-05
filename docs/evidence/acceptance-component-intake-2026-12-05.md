# Component evidence intake

The following local checks ran on Windows on December 5, 2026 at revision `6d0e8d350fbb3c34b22f85cbd095e88d7108b289`, with Node 24.13.0 and npm 11.12.1. Only documentation and CI files were edited in the worktree during the checks. The engine source and tests matched that revision. All listed commands exited zero.

| Check from `engine/` | Result and scope |
| --- | --- |
| Authorization and turn service | 31 passed. Synthetic authority, exact approvals, concurrent retries, stale requests, publication rollback, and four process-kill boundaries were exercised. |
| Combined restore and upgrades | 14 passed. Process-death tests covered before checkpoint, after checkpoint, before commit, and after commit for each of the synthetic and seeded native profiles. |
| Seeded native sequence | One passed. Authored outputs and complete checkpoints matched an uninterrupted reference through the tested commands and character prompt. |
| Native invalid saves | One passed. Incompatible or corrupt native images were rejected with the active head preserved, including a fresh-worker check. |
| Native projection | Two passed, including the nested stored-receipt contradiction check. Unknown objects and unsupported fields remained unresolved and inspection did not advance the checkpoint. |
| Bounded rules | Three passed. Synthetic tests covered unsupported definitions, a self-cycle, bounded cascades, and deadline rollback. |

Run the checks individually from `engine/`.

```powershell
node --disable-warning=ExperimentalWarning --test tests/authorization.test.ts tests/turn-service.test.ts
node --disable-warning=ExperimentalWarning --test --test-name-pattern 'combined|restore approvals|saved data|upgrade' tests/fixture-mcp.test.ts
node --disable-warning=ExperimentalWarning --test --test-name-pattern '^native Z5 through MCP' tests/fixture-mcp.test.ts
node --disable-warning=ExperimentalWarning --test --test-name-pattern '^native restore rejects incompatible saved images' tests/fixture-mcp.test.ts
node --disable-warning=ExperimentalWarning --test --test-name-pattern '^#26 reads the seeded native projection' tests/fixture-mcp.test.ts
node --disable-warning=ExperimentalWarning --test --test-name-pattern 'A21 offer cascades|rule installation rejects unsupported|one monotonic turn deadline' tests/world.test.ts
```

The real native checks used the bundled seeded Z5 with SHA-256 `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b`, interpreter revision `6ac63e6b61144d4353a168df16c4ad5c22526f88`, runtime build `d225d898a0c93b7efc020549d16bda391561632c3cc5b06dc62119d498863454`, and source adapter build `d2db44d991a9baf29069424400c00e606984960db73e51601c4f82c477faf078`. The tests used scripted principals and browser approval endpoints. Their exact policy digests were not captured for this intake.

The authored native test rejects a startup rewrite, refuses unsupported native editing, distinguishes the two same-name gallery objects, stops the scripted sequence after its first failure, and rejects native save, restore, undo, and restart commands without advancing the active image. The supported input and exact-story boundaries are described in [native fixture evidence](g3-native-turns.md). The tested input does not establish native edit support for a policy-permitted change.

The restore process-death tests compare the current or saved world, policy, native state, clocks, and receipt after reopening SQLite. These are deterministic component results with test authentication. They do not establish the final packaged candidate, broader native compatibility, an actual model's choices, or other host and device support. See [combined restore evidence](g3-combined-restore.md) for the earlier qualification boundary.

The [private transfer report](g3-private-transfers.md) also records a prior ChatGPT web trial at revision `6e8e430af98be8a11547182c763517736e6fd3fb`. Its export/publish and unrelated-tool observations include a test-only tool-response preload. The exact installed release and host backend traces were unavailable. This earlier host evidence is retained separately from the issue #27 batch.

## Inspector after main refresh

The acceptance worktree merged main revision `9c4906d2f40ee05015234101c1a908ae0a825fc6` into local revision `19d42ff673bbdb509cf33d3fbe1a639f754b83a3`. On Windows with Node 24.13.0, the following focused commands passed at that exact local revision. The direct suite reported five passes and the authenticated MCP regression reported one pass.

```powershell
node --disable-warning=ExperimentalWarning --test tests/native-inspector.test.ts
node --disable-warning=ExperimentalWarning --test --test-name-pattern '^authenticated native object inspection' tests/fixture-mcp.test.ts
```

The fixture digest, source runtime and adapter builds matched the values above. The loaded inspector-module SHA-256 was `9b7218587b17a3e5ead249b666eea6744890dc40980927004aa1519028e20875`. The direct and MCP tests cover the merged read-only capability. Native mutation and the conflicting NPC routine remain separate qualification work. [Inspector contract](../capabilities/seeded-fixture-inspector.md)
