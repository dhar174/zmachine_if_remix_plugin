# Consolidated architectural decision register (Issue #10)

**Record date:** 2026-10-22. **Status:** Decisions **D01–D37 approved conceptually by Charles**, linked individually below; **D38 is not approved**. This document reconciles intent, not proof of implementation or a blanket acceptance of implementation details. [Issue #10](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10) holds the source approvals.

## Reading and authority

1. The user's approved initial directive and later authenticated, explicitly scoped Editor amendments govern allowed changes. Original Z-machine authored execution and the original story remain authoritative where not explicitly modified or permissibly extended.
2. Decisions D01–D37 specify **desired behavior** subject to tested capabilities, privacy, trusted authorization, complete effect checks, and reliable combined checkpointing. None grants imaginary native capabilities.
3. This register summarizes exact approval comments and must not be treated as proof that code, host features, tests, cloud services, model selection or business licensing exist. In case of summary ambiguity, read the linked decision comment and request a targeted clarification.
4. **Scope labels are delivery guidance, not a promise of release readiness.** “Core, narrow” permits only the first fixture-backed/tested subset. “Later” is an approved direction but beyond the minimal integrated demo. “Future” is outside the initial G0–G6 implementation scope unless a separately reviewed change expands it.
5. For operational details use [contract reconciliation](contract-reconciliation.md), [world policy](../architecture/world-policy.md), [turn algorithm](../architecture/turn-resolution.md), [state and native bridge](../architecture/state-and-vm-bridge.md), and [plugin contract](../architecture/plugin-contract.md).

## Approved decisions

| ID | Approved Option | Domain / delivery lane | Consolidated effect | Original approval |
| --- | --- | --- | --- | --- |
| D01 | **B: Guided partial directive acceptance** | G0/core | Approve an enumerated supported subset; unresolved clauses stay inactive. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6331497420) |
| D02 | **B: Guided scoped overrides** | G0/core | Show exact conflicts, obtain approval for minimal supersession, retain unaffected protections. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6331595836) |
| D03 | **B: Policy-controlled generation** | Core | Generation is scoped by region/type/trigger; default preserves authored content. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6331780101) |
| D04 | **B: Hybrid Play/Editor switching** | Core | Persistent /play and /edit plus one-turn /edit; no implicit promotion. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6332086151) |
| D05 | **B: Evidence-aware parser limitations** | Core | Differentiate native rejection, confirmed impossibility and unknown facts. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6332102212) |
| D06 | **B: Risk-sensitive semantic review** | Core | Review uncertain characterization/puzzle impacts by risk; model judgment is not proof. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6332137075) |
| D07 | **B: Policy-controlled hybrid time** | Core | Native VM pauses in extension scenes by default; other clocks require tested bridges. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6332218612) |
| D08 | **B: Dependency-aware retcons** | Future | Retcons require causal reconciliation, review and a verified capability; v1 uses restore/branch. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6332236307) |
| D09 | **B: Preflight-first initialization** | Core | Compile initial policy before native execution; apply at earliest verified safe point. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6332289658) |
| D10 | **B: Risk-based Editor approvals** | Core | Low-risk edits within valid leases may proceed; high-impact edits require exact-diff approval. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6332553728) |
| D11 | **B: Hybrid native/AI character control** | Core, narrow | Native script owns native effects; allowed AI dialogue/memory cannot fabricate plot flags. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6332579016) |
| D12 | **B: Unified inventory with gated cross-world effects** | Core, narrow | One user view; strict native/remix item ownership; only tested native effects. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6332607926) |
| D13 | **B: Policy-controlled topology bridges** | Core, narrow | Only verified native/remix anchors; preserve protected native exits and puzzle gates. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6332666578) |
| D14 | **B: Policy-controlled postgame continuation** | Later | Preserve genuine native ending; policy may continue overlay world with native halted. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6332803447) |
| D15 | **B: Recovery and aftermath after death/failure** | Later | Preserve genuine native failure; authorize branches, restores or remix aftermath. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6333134580) |
| D16 | **B: Turn-based offscreen NPC autonomy** | Later | Only committed eligible turns advance supported AI-owned NPC activity. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6333367125) |
| D17 | **B: Policy-controlled narrative perspective** | Core | Character knowledge differs from reader cutscenes and Editor inspection. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6333414610) |
| D18 | **Mode-aware presentation with exact original transcript** | Core | Original displays exact native output; Modified defaults to checked blended narration with an opt-in original-output display. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6333477832); superseded by [D18 addendum](#d18-addendum--owner-approved-presentation-defaults-2026-12-17) |
| D19 | **B: Unified progress view, separate score owners** | Later | Native points stay native; remix milestones track separately in one view. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6333655125) |
| D20 | **B: Policy-controlled interconnected quests** | Later | Remix quests may reference native events but cannot rewrite protected native progression. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6333711889) |
| D21 | **B: Organic quest progression with agency** | Later | Track lead, offer, investigation and accepted promise separately. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6333757548) |
| D22 | **B: Dynamic quest consequences** | Later | Policy-authorized deadlines/NPC activity use committed logical turns only. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6333783394) |
| D23 | **B: Creative solutions for generated puzzles** | Later | Alternative solutions need real validated mechanics and committed effects. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6333871190) |
| D24 | **B: Hybrid challenge difficulty and randomness** | Later | Engine owns validated random draws; models propose bounded difficulty. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6333913928) |
| D25 | **B: Bounded interruption-aware multi-actions** | Core, narrow | Execute validated subturns; stop at surprise, failure, choice or limit. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6333945712) |
| D26 | **B: Progressive hints and spoiler limits** | Core, narrow | Policy controls hint tiers; answers do not execute actions. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6334003157) |
| D27 | **B: Persistent portable branch-aware sessions** | Core | World and VM state outlive chats/models; contextual views are nonauthoritative. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6334059758) |
| D28 | **B: Revision-aware concurrent clients** | Core | CAS serialized writes; stale proposals pause; branching is explicit. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6334091335) |
| D29 | **B: Selective branch merging** | Future | Merge supported remix dependencies to a new branch, never blindly splice VM histories. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6334113569) |
| D30 | **B: Cross-game content transfer** | Future | Explicit policy-approved destination overlay imports; no implicit native insertion. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6334160802) |
| D31 | **B: Linked identity copy/move/sync policy** | Future | Independent copies by default; move/link require explicit tested contracts. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6334181453) |
| D32 | **B: Provenance-aware memory reconciliation** | Future | Preserve independent historical evidence, separate beliefs from objective facts. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6334224719) |
| D33 | **B: Event-driven cross-world sync** | Future | Manual by default; permitted triggers only, no background sync. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6334304884) |
| D34 | **B: Causal cross-world chronology** | Future | Destination learns at sync point; history retcons need separate tested capability. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6334425721) |
| D35 | **B: Divergent source rollback repair** | Future | Keep destination history, track source lineage, flag dependency impact selectively. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6334456576) |
| D36 | **B: Identity-link lifecycle** | Future | Suspend/unlink prospectively, preserve legitimate history; private deletion is separate. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6334498271) |
| D37 | **B: Consent-based cross-user sharing** | Future | Private by default, exact package and grants, independent imported copies. | [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6334554269) |

## Decision families

- **Directives, mode and fidelity:** D01–D06, D09–D10. Resolve text into one-time assignments, persistent invariants, permissions, preferences and unresolved clauses; only trusted authoring changes the policy. Normal Play assertions are attempts.
- **VM and fictional-world ownership:** D07, D11–D13, D16–D18, D25. Keep the native engine real, preserve exact output, enable limited compatible AI overlay narrative, pause native clocks in extensions by default and use proven bridges for native effects.
- **Time, history, progress and play flexibility:** D08, D14–D15, D19–D24, D26. Support explicitly governed postgame/aftermath, quests, puzzles, hints and RNG where corresponding capabilities actually exist. Retcons remain future work.
- **Session integrity:** D27–D28. Combined authoritative state survives model/chat changes; serialized commits and stale-revision handling prevent accidental double actions or conflicting writes.
- **Future multiverse and sharing:** D29–D37. Selective merges, cross-game imports, identity links, sync, chronology, rollback and cross-user sharing are **approved architectural aspirations**, not delivered capabilities. Sharing is private by default; native histories cannot be spliced and private data deletion is not a fictional retcon.

## Preserved defaults and precise distinctions

- **Original fidelity:** preserve authored progression, not a frozen opening snapshot. Unsupported native operations cannot be claimed successful in prose.
- **Play vs Editor:** Play speech and efforts do not automatically alter history or grant Editor permission. Native/remix/bridged are execution routes, not input modes.
- **Policy vs state:** “give me a key” assigns it once; “always keep that key” is an ongoing invariant; “you may create new keys” is permission; a writing preference does not mutate state.
- **Reader vs character:** offscreen knowledge and authorized cutscenes are not automatically known to the player character or other NPCs.
- **Narration vs receipt:** generated narration may enhance tone, but consequential new facts require validated committed effects.
- **Restore vs retcon vs merge:** restoring creates a new branch generation; a historical rewrite needs verified causal dependencies; merging distinct branches or games is not copying raw VM state.
- **Control vs capability:** authorial approval is necessary but not sufficient to alter unsupported native semantics. Service authentication and privacy cannot be overridden by fictional Editor commands.

## Unapproved and evidence-dependent

**D38: Versioned shared-package updates and revocation** was presented with A/B/C options but not approved. It remains **open / deferred**, not implicitly Option B. Stop the sequential decision exercise at D37 pending any future explicit request.

## G1 decisions

### D39 owner decision

**D39 (OWNER-APPROVED, bounded to the documented seeded Z5 fixture scope).**
On November 9, 2026, the project owner approved D39 in the G1 closeout review.

> I approve D39 for the documented seeded Z5 fixture scope.

Retain the pinned ifvms.js ZVM and the experimental v2 checkpoint adapter as
the G1-B candidate for the canonical Z5 fixture and documented seeded histories.
The [evidence baseline](../evidence/g1-vm-recovery.md#current-evidence-baseline-2026-11-08)
pins the fixture digest, ifvms revision, runtime build and adapter build. The
[acceptance mapping](../evidence/g1-vm-recovery.md#9-acceptance-mapping) records
whole-envelope recapture, chained-child continuation, candidate discard and
simulated parent publication.

The accepted boundary covers seeded pending line, pending character and halted
states with the documented build and host identities. Validate the v2 envelope's
story, build and host identity, shape,
unkeyed checksum and local capabilities before VM construction. On the fresh
VM, check saved versus live topology after startup and after native restore,
and enforce Quetzal identity during native restore. Reapply the supported
header state, RNG, pending request and transcript before readiness. Bound
transport, track runner failures and child termination, and keep speculative
output private until the candidate meets the publication requirements. The
fixture harness demonstrates the eligibility check and a simulated parent
publication operation.

Reject unseeded capture/restore with `E_RNG`, nonzero timed-input operands with
`E_TIMED_INPUT`, and unsupported memory-output stacks, redirected input or
file-backed stream state with `E_STRUCTURE`. Sound, graphics, Glk file streams,
undo history and interpreter number/version fields remain declared unsupported.
Cache-dependent continuation and headless window results are qualified only
for the cases in the evidence. A seeded snapshot's continuation and replay of
the turn that produced it are separate properties.

The [Bocfel 2.6 reference](../evidence/bocfel-autosave-2026-11-08/README.md)
passes seeded line and conforming `read_char 1` restoration, each 3/3. The
canonical zero-operand case fails separately. Random mode has no saved Rand
or `-Z` file cursor. This comparison supplies its own bounded evidence.

**D39 checkpoint clarification (Issue #42):** Timed input remains unsupported. The experimental checkpoint rejects either nonzero `read_data.time` or `read_data.routine` at capture and restore with `E_TIMED_INPUT`; absent or zero fields are allowed, and malformed fields fail `E_STRUCTURE`. This does not intercept timed opcodes during execution or reconstruct clocks.

**D39 checkpoint clarification (Issue #43):** The experimental v2 envelope
binds semantic metadata and payload in an unkeyed checksum, verifies the local
story/runtime/adapter build and host identity before VM creation, and checks
capability claims against the implementation. V1 is rejected; no migration,
authentication, or cross-build portability is claimed. See the
[G1-B evidence](../evidence/g1-vm-recovery.md#3-checkpoint-envelope-and-restore-mechanism)
for the precise coverage and limits.

**D39 RNG qualification (Issue #46):** Restart returns to unseeded RNG;
capture rejects with `E_RNG`. A nonzero seed at a later boundary does not prove
replay of the preceding turn: controlled test children execute a real host
draw and then reseed, producing different retained output/memory at the same
final seed. Each final snapshot recovers its own seeded suffix; that does not
reproduce the earlier entropy draw. Publication remains conditional on the
complete recovery contract, with only fixture-allowlisted parent-side test
evidence here. No generic entropy detector, broader startup support, runtime
policy change, or production coordinator is implemented. Controlled/recorded
host entropy before startup and across restart/mid-turn execution requires a
separate evidence/owner gate; durable publication remains #18/#21. See the
[qualification evidence](../evidence/g1-vm-recovery.md#issue-46-rng-qualification).

**D39 cache/window qualification (Issue #47):** Startup-derived caches are
not all rebuilt from checkpoint memory. Immutable code/text and a mutable
abbreviation target control recover; mutable custom-dictionary history and
self-modifying dynamic-code stress can diverge despite equal envelopes.
Alphabet/Unicode lookup tables can remain stale in both source and restored
runs. Those dependency histories remain unsupported, not generally detected;
arbitrary-story adapter work belongs to #20/#21. Narrow `E_WINDOW_TOPOLOGY`
guards reject unsupported saved/live role relations and saved/fresh window
presence mismatches before restored input/readiness (fresh-start checks occur
after VM construction). No cache repair, general window recreation, geometry
qualification or schema migration is added. V2 source-build identity changes
require fresh captures. See the [qualification inventory](../evidence/g1-vm-recovery.md#issue-47-cache-and-window-qualification).

**D39 interruption qualification (Issue #48):** Acknowledged barriers in a
separate test child replace timing-dependent kill claims. Real fixture mutation
and checkpoint capture run unchanged; a deliberately chunked test writer proves
a specific partial file, which the ordinary runner rejects. This is not
interruption inside synchronous VM capture or the runner's `writeFileSync()`.
Private child output can already be buffered by the parent without being
published. A killed finished candidate, an invalid final envelope, and parent
cancellation after clean child exit publish nothing; a positive fixture-scoped
control exercises the same test gate. A15/A28 evidence remains candidate-process/
test-harness only. A29 durable commit and receipt retry remain with #18/#21.
See the [phase evidence](../evidence/g1-vm-recovery.md#issue-48-deterministic-interruption-qualification).

**D39 transport clarification (Issue #49):** The experimental runner now bounds
file/JSON input, request framing and response emission; parent collectors bound
private stdout/stderr and reject transport failures independently of a numeric
zero exit. An oversized step is omitted, not included in its limit diagnostic.
These checks occur outside the synchronous VM and can follow temporary JSON
allocation; they do not establish OS isolation, arbitrary-story/private-import
safety, CPU/memory/IO quotas, rate limits or durable commit/receipt recovery.
Those production obligations remain #30, #22 and #18/#21 respectively. The
[exact limits, acceptance evidence and retained risks](../evidence/g1-vm-recovery.md#issue-49-probe-transport-limits)
qualify only the trusted-fixture probe. V2 layout is unchanged, but changed
runner/transport source identity requires fresh captures (`E_RUNTIME` for prior
builds).

### D39 owner review checklist

The [owner decision](#d39-owner-decision) resolves candidate selection within
the fixture scope. The evidence links above retain the review inputs and limits.

- #18 and #21 own durable commit, orphan collection and receipt retry.
- #20 and #21 own production native compatibility and combined restoration.
- #22 owns private import. #30 owns production sandboxing, quotas and rate limits.

On November 10, 2026, the owner accepted the bounded G1-A and G1-B evidence.
Issues #11, #40 and #12 closed as completed in that order.
[G1-A closeout](https://github.com/dhar174/zmachine_if_remix_plugin/issues/11#issuecomment-6773294196) · [follow-up closeout](https://github.com/dhar174/zmachine_if_remix_plugin/issues/40#issuecomment-6773296141) · [G1-B closeout](https://github.com/dhar174/zmachine_if_remix_plugin/issues/12#issuecomment-6773298207).

The [G1 roadmap](../ROADMAP.md#g1-closeout-status-2026-11-09) links the closure and entry gates. The [G1 and G2-A owner decisions](#g1-and-g2-a-owner-decisions) record the subsequent selections and conditional authorization.

### Other G1 decisions

**G1-C recommendation (historical, superseded by the bounded dispositions below):** Issue #13's isolated [chat-host probe](../evidence/g1-chat-host.md) demonstrates local/protocol controls and bounded actual authenticated ChatGPT web/Classic reads, separately personally approved reversible edits, receipt recovery, private external fixture-byte import and process recovery through the owner-authorized private Secure MCP Tunnel and Auth0 setup. Web Work additionally invoked one installed standalone cloud workflow skill with successful tool reads; native desktop Work passed state/receipt reads but did not discover that skill. Recommend retaining Streamable HTTP, a separately authenticated exact-diff approval page and the explicitly disclosed external upload fallback for further authorized trials. Native attachment-to-service import remains BLOCKED: attachment acceptance did not establish a valid file object or received bytes, and the CLI's origin gate remains closed. Full host schemas, native Work writes/approval/import, real second-principal denial, Android, workspace type and enforced independent review remain unqualified as specified in the evidence. This does not select a production language/hosting/budget, amend D38/D39, satisfy full product acceptance, or authorize a later issue.

**G1-C owner acceptance (2026-11-06):** The owner accepted G1-C for the documented synthetic web Chat and Classic desktop Chat route, including the disclosed external fixture upload and separate exact-diff approval, with the retained limits. The [owner decision](https://github.com/dhar174/zmachine_if_remix_plugin/issues/13#issuecomment-6693577279) resolves R5; Issue #13 was closed as completed. The [acceptance audit](../evidence/g1-chat-host-acceptance-audit.md) records R1 as an owner-accepted limit on full host definitions; R2 as real second-identity denial at service entry, not two-allowed-principal object authorization; R3 as the observed Personal workspace route; and R4 as the approved bounded route. See the [bounded closeout](../evidence/g1-chat-host-closeout.md) for criterion mapping and retained limits. Native attachment-to-service import remains blocked and disabled. This acceptance does not establish product readiness, approve D39, start #14, qualify broader clients or authorize restarting the service. The later [G1 and G2-A owner decisions](#g1-and-g2-a-owner-decisions) establish the reference operations route and foundation toolchain. Prior probe shutdown observations are historical.

**Additional design specifics not approved:** numeric budgets; exact model/provider, prompt schemas, risk thresholds, code layout; uninterrupted real-time autonomy; arbitrary native NPC takeover; generalized retcons; automatic sharing or continuous sync. Explicit capability and review gates remain binding.

### G1 and G2-A owner decisions

The [November 12 owner decision packet](https://github.com/dhar174/zmachine_if_remix_plugin/issues/4#issuecomment-6844380404) records the following selections and their scope.

1. **G1 bounded feasibility.** The owner accepted the milestone within the separately documented [G1-A](../evidence/g1-native-io.md), [G1-B](../evidence/g1-vm-recovery.md#9-acceptance-mapping), and [G1-C](../evidence/g1-chat-host-closeout.md) limits. Production readiness requires the downstream evidence identified there.
2. **Runtime.** Pinned ifvms.js ZVM is the provisional primary G3 integration candidate. G2 interfaces are interpreter-neutral. D39 remains limited to the documented seeded Z5 fixture. Bocfel remains an independent reference. Automatic fallback is unqualified. Production adoption requires exact-story, complete-effect, combined recovery and security evidence under #20/#21/#30.
3. **Toolchain.** Use strict TypeScript/ESM on Node.js 24 LTS, an npm lockfile, versioned runtime-validated contracts, the built-in Node test runner, lint/type checks, and Windows/Ubuntu CI. Check Node.js 26 compatibility separately. Add Python workers only if later justified. Exact dependency versions and MCP packaging belong to their owning tasks.
4. **Operations.** Develop privately and locally first. The owner has approved no public production service. The tested private Secure MCP Tunnel, scoped Auth0, and separately authenticated exact-diff approval serve as a reference design for #17/#19. Production security remains unverified. #14 defines authorization and storage interfaces with synthetic in-memory doubles only. SQLite is a potential single-host durable store for #18 after design review and fault testing. New paid hosting, provider calls, subscriptions, recurring charges, and additional use of existing paid resources require separate explicit owner approval.

The November 12 packet authorized reconciliation and closure of #4 after evidence verification and qualified independent review in Zcode using GLM-5.3-Flash. The owner subsequently requested an Antigravity Gemini 4 Hydrogen High review of the G1 closeout. That session returned advisory findings. Closure still requires an independent review with an effectively read-only tool surface. #14 may start only after #4 closes as completed. The packet separately requires a fresh qualified independent Zcode GLM-5.3-Flash review of the final #14 diff, remediation of blockers, and re-review of substantive fixes. The handoff ends at an open, unmerged PR with #14 open. Private story upload, service restart, deployment, and #15–#19 implementation are outside these authorizations.

## Requirements traceability

| User-stated requirement | Grounding |
| --- | --- |
| R1: Original content faithful by default | D02–D03, D05–D07, D09, D11–D13, D17–D18 |
| R2: Initial world directive | D01–D03, D06–D10, D17–D18, D24, D26 |
| R3: Play and Editor control planes | D02, D04, D10, D25 |
| R4: Durable explicit direction and added-world state | D02–D03, D08, D12–D13, D16, D27–D28 |
| R5: AI-first, chat-based interface | D03–D06, D11, D16–D18, D23–D26, D27 |
| R6: Real committed state, not narrative-only change | D05–D08, D11–D13, D18–D25, D27–D28 |

**Approval boundary.** The linked comments record approval of the 37 concepts. Issue #10 is closed and its decision consolidation is merged in [PR #33](https://github.com/dhar174/zmachine_if_remix_plugin/pull/33). Implementation, deployment and G1 technology selection require their own decisions. The [roadmap](../ROADMAP.md#g1-closeout-status-2026-11-09) tracks G1 closeout and G2 entry.


## D18 addendum — owner-approved presentation defaults (2026-12-17)

**Provenance:** Approved and authored by the project owner in [PR #124](https://github.com/dhar174/zmachine_if_remix_plugin/pull/124) (commit `7092a77`, 2026-12-17; owner authorship in PR #124 constitutes the approval record), superseding the original [#10 comment](https://github.com/dhar174/zmachine_if_remix_plugin/issues/10#issuecomment-6333477832) default.

This addendum supersedes D18's former rewrite-authorization default. Original Play shows every committed native output verbatim, in order, including prompts and refusals, under a distinct **Game output** boundary. Compatible host introductions or explanations may appear separately under **Host note**; they do not modify the output or state. Modified Play defaults to a cohesive **Adventure** rewrite from the committed receipt and permitted current native and remix context. An owner-controlled, per-adventure-branch preference, `show_original_alongside`, defaults to false, persists independently of checkpoints and saves, and when enabled instructs the host to show the exact same turn's native output in a separate **Original game output** section. The owner can change it in the authenticated private-session page; Original always displays native output regardless of preference. The branch-scoped preference is removed with the branch and is not part of portable saves. Existing sessions default to false.

Native execution, outcomes, inventory, prompts, puzzle mechanics, clues and failure remain authoritative. A committed scene presentation may replace corresponding native room presentation in Modified, without changing native mechanics or suppressing clues. If an edit and a native clue conflict or classification is uncertain, show the relevant original wording and explain the limitation rather than fabricate an outcome. Committed remix facts apply within their supported ownership; uncommitted prose is never state.

Before showing a Modified rewrite, the host performs a separate fidelity pass over its draft against the exact committed native output, receipt, and permitted current remix facts: check outcomes, directions, clues, dialogue, refusals, invented consequences, and spoilers. Submit representable consequential claims to the existing receipt narration selector; this checks submitted claims only, not completeness or semantic equivalence. If a material conflict, missing evidence, unrepresentable claim, failed check, or meaningful uncertainty remains, fall back to the exact native output and separately identified supported remix facts; do not suppress a committed transcript merely because semantic grounding is unresolved. Pure operational failures without a committed turn must not be represented as native output. Host instructions and model review reduce risk but cannot guarantee clue detection or constrain an uncooperative host.

The owner-authenticated, active-lineage transcript page provides exact original output by turn, with navigation over pages. Generated narration and host notes remain visibly distinct from native output and each other; their prose is non-authoritative. Live-host behavior and reliable detection of subtle omissions require separate evaluation; no test result is implied by this decision.
