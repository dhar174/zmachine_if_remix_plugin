# Seeded Z5 brass-key relocation

Issue #29 qualifies one Editor action for the redistributable seeded Z5 fixture. The owner can move the brass key from the player’s possession to the Probe Chamber floor while the player is at that room’s original line prompt and the vault gate is locked and closed. The player first takes the key through the original parser. The object must remain a leaf and the player’s only child in the verified fixture tree. [Issue #29](https://github.com/dhar174/zmachine_if_remix_plugin/issues/29)

## Capability and approval

| Property | Verified scope |
| --- | --- |
| Story SHA-256 | `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b` |
| Interpreter revision and build | `6ac63e6b61144d4353a168df16c4ad5c22526f88` and `d225d898a0c93b7efc020549d16bda391561632c3cc5b06dc62119d498863454` |
| Tested source adapter build | `6d0a03eda64a0166111ed8343c1c04da3c8e91d255bbe74b4b9f09313f846cc1` |
| Tested compiled adapter build | `36adbaedfb76da6df7c8a71adb52e14b3c9a387f96cb9fcc460174ad68283016` |
| Checkpoint format and boundary | `format:ifvms-v2`, original native line input |
| Model input | `native.relocate` with the story-qualified object IDs for the brass key (30) and the Probe Chamber (27) |
| Reads and writes | Reads the native player location, key holder and moved flag, gate locked and open flags, and affected tree links. Writes the key-holder relation and both affected containers’ membership through four object-tree links. |
| Recovery | A separately verified native candidate is published atomically with the combined image and durable receipt. Combined restore recovers a previous image and invalidates outstanding approvals. |
| Previous images | Registered #21 and #28 fixture adapter identities continue to support their prior restore paths. This relocation uses the current exact adapter. A later adapter must separately qualify and accept the prior producing build for archived relocation provenance. |

The service advertises the action under the current authenticated Editor context. The prepare and commit tools bind the owner, input, premise, observed effect footprint, current head, and browser-reviewed candidate digest. Scoped structural protection can deny the key-holder or either container write. Planning and checkpoint validation require the key’s parent and native container child lists to agree. The same protections apply to the affected holders of qualified take, drop, and implicit take actions. The application exposes the approved item, prior holder, destination, and pre/post checkpoint references in the Editor receipt. The v1 MCP tool count stays eight. [Fixture MCP reference](../../plugin/references/fixture-mcp.v1.md)

The native worker restores the eligible checkpoint and calls the pinned interpreter’s `insert_obj` routine. It captures the result. A second, fresh process restores and recaptures that checkpoint and compares its fingerprint. The coordinator verifies that the player’s first-child link, chamber’s first-child link, and key’s parent and sibling links have changed to the predicted values. The comparison covers the rest of the Quetzal and checkpoint as well, including the stack, dynamic memory, timers, RNG, key attributes, pending input, and native output. The operation leaves both clocks, policy, and remix world unchanged. The Editor result is separate from native parser output.

## Reproduction and observations

The local Windows Node 24.13.0 checks used the accepted #28 base `9c4906d2f40ee05015234101c1a908ae0a825fc6`. Run these from `engine/`.

```text
node --disable-warning=ExperimentalWarning --test --test-name-pattern "^#29|^authenticated native object inspection|^native restore rejects incompatible saved images" tests/fixture-mcp.test.ts tests/native-relocation.test.ts
npm run build
npm run typecheck
npm run lint
npm run test:schema
```

- At baseline, the added integration case failed because the eligible Editor context did not advertise the capability. The integrated branch passed the seven selected cases. The build, typecheck, lint and nine schema checks passed.
- Hosted Ubuntu runs on Node 24 and 26 at the preceding revision reported an existing restore regression. An unsupported timed continuation was denied at the generic history boundary instead of the selected checkpoint boundary. The follow-up preserves the specific rejection and keeps membership checks on actual key transfers.
- The source-level authenticated MCP case uses the seeded fixture through browser upload and exact approval. It verifies the original parser omits the relocated key from inventory, accepts taking it from the floor, and later unlocks, opens, and traverses the vault normally after restore.
- Denial checks cover a Play attempt, another owner, a missing approval, altered commit arguments, self-targeting, an ineligible container and item, the vault as a destination, and another story identity. Approved holder and container invariants cover both story-qualified and legacy scope IDs. They deny relocation and corresponding native drop actions. A gallery contents invariant also denies the implicit take in the native unlock command. After restore, the original parser takes the key from the gallery floor, unlocks the gate, and preserves normal progression.
- Faults after staging and before the SQLite commit leave the previous image active. An interruption after commit returns an aborted response. Exact concurrent retries recover the single durable result, and the active revision advances once.
- A signed combined save includes the relocated item and exact clocks on import into another service. Archive validation rejects a mismatched recorded holder, a prior adapter label that predates the qualified relocation, and a signed history whose active container invariant forbids the move. Historical policy is rechecked without creating a browser approval. Restoring the earlier combined save recovers the original native inventory, clocks, and policy and invalidates a previously approved candidate.
- Unit checks qualify the container-membership predicate, codec-valid restore rejection for an unsupported key holder, exact story and build refusals, a real character boundary, and rejection of a native parser drop whose extra effects lie outside the Editor capability. The compiled adapter smoke observed the same zero-time object relocation at native clock 2.

The fixture and authenticated test routes are the scope of these observations. Wider native adaptation, physical-host behavior and the interpreter’s separate undo stack have no qualification from these tests.
