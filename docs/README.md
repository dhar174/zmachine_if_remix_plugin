# Documentation map

**Review status.** [D01–D37](decisions/decision-register.md) record the approved conceptual direction. The v0.2 design and owning contracts guide implementation planning. The [roadmap](ROADMAP.md#g1-closeout-status-2026-11-09) records the accepted G1 feasibility scope and the G2-A entry gate.

## Reading order

1. [Design v0.2](superpowers/specs/2026-10-21-chat-first-remix-design.md): what we are building and why.
2. [Policy](architecture/world-policy.md), then [turn resolution](architecture/turn-resolution.md): the core behavioral contract.
3. [State/VM bridge](architecture/state-and-vm-bridge.md), then [plugin contract](architecture/plugin-contract.md): boundaries and failure handling.
4. [Worked session](examples/session-walkthrough.md) and [acceptance matrix](quality/acceptance-matrix.md): what the rules mean in practice.
5. [Decision record](decisions/0001-chat-first-authority.md) and [roadmap](ROADMAP.md): approvals, recommendations, and milestone gates.

## Draft contracts

[remix-directive.schema.json](contracts/remix-directive.schema.json) specifies a **normalized policy document**, not a complete engine or a guarantee of semantic correctness. [initial-policy.json](examples/initial-policy.json) is a synthetic example. Initial state edits use a separate proposed world patch, as explained in the policy document.

The v0.2 schema remains a draft for the normalized policy portion. The G2-A [v1 directive bundle example](examples/initial-directive-bundle.v1.json) nests defaults, rules and invariants under the policy amendment and carries preferences, the one-time patch, and unresolved clauses separately. The [engine validators](../engine/src/contracts.ts) check the v1 structure and Unicode code-point spans. Source text and rule mappings from the draft example are preserved. Authorization, interpretation, and adapter capability require their own checks.

## Normative ownership

Within this proposal, policy semantics are defined in `architecture/world-policy.md`; turn order in `architecture/turn-resolution.md`; persistence in `architecture/state-and-vm-bridge.md`; host and tool boundaries in `architecture/plugin-contract.md`. Examples illustrate these contracts rather than override them. A contradiction is a documentation defect to resolve before implementation, not a reason to select whichever text is convenient.

[References](REFERENCES.md) distinguish external technical facts from our proposed design. [v0.1](design_draft_v0.1.md) remains archived. Its private audit attachment is not distributed here.

No runtime behavior, native compatibility, mobile compatibility, test pass, or deployment may be inferred from the presence of these documents. Documentation validation is separate from product validation.

## Engineering documentation

Agent-assisted engineering work (Zcode specialist subagents) is configured separately from the product design docs above:

- [agents/team-coordination.md](agents/team-coordination.md) — canonical coordination policy: roles, routing table, assignment and return contracts, shared invariants, platform loading behavior.
- [agents/README.md](agents/README.md) — roster, installation into `~/.zcode/agents/`, invocation examples, and the fresh-session verification checklist.
- `.zcode/agents/` (repository root) — versioned source templates for the specialist definitions; installed copies are not stored in the repository.
- `.agents/plugins/zmachine-ops/` (repository root) — Antigravity workspace plugin bundling MCP server setup, ChatGPT/Gemini client parity, and BorgBrain staging/Docker packaging rules and skills without machine-local paths or secrets.
- [contracts/operator-environment-variables.md](contracts/operator-environment-variables.md) — reference for `ZIRP_*`, secret/tunnel, runtime override, and packaging/rehearsal environment variables used across MCP servers, staging/beta packaging, and Gemini/ChatGPT parity.

## Evidence records

Feasibility-probe evidence (executed experiments, not design documents — each record states its own evidence layers and limitations):

- [evidence/g1-native-io.md](evidence/g1-native-io.md) — G1-A native fixture and interpreter I/O probe (Issue #11): fixture identity and reproducibility, interpreter comparison, measured results, and the conditional G1-B handoff.
- [evidence/g1-vm-recovery.md](evidence/g1-vm-recovery.md) — G1-B checkpoint, recovery, and candidate-isolation probe (Issue #12): recovery-state inventory, round-trip matrix per boundary and RNG mode, isolation results, the Bocfel 2.6 autosave-route investigation, and the evidence for the bounded D39 decision.
- [evidence/bocfel-autosave-2026-11-08/README.md](evidence/bocfel-autosave-2026-11-08/README.md) - Issue #51 pinned-source Bocfel autosave reproduction, separate canonical/conforming character cases and retained raw comparison evidence.
- [evidence/g1-chat-host.md](evidence/g1-chat-host.md) — G1-C host probe observations and dated evidence.
- [evidence/g1-chat-host-acceptance-audit.md](evidence/g1-chat-host-acceptance-audit.md) — G1-C supported-route acceptance audit and limitations.
- [evidence/g1-chat-host-closeout.md](evidence/g1-chat-host-closeout.md) — G1-C Issue #13 criterion mapping, bounded route limitations and owner acceptance.
- [evidence/g2-live-kernel.md](evidence/g2-live-kernel.md) — Issue #19 synthetic kernel and bounded live ChatGPT trial.
- [evidence/g3-native-turns.md](evidence/g3-native-turns.md) — Issue #20 seeded Z5 native turns, local MCP reproduction, and acceptance evidence.
- [evidence/g3-combined-restore.md](evidence/g3-combined-restore.md) — Issue #21 combined restore, branch freshness, and crash recovery evidence.
- [evidence/g3-private-transfers.md](evidence/g3-private-transfers.md) records Issue #22 private transfer evidence and links to the player and operator runbook.
- [evidence/g4-remix-world.md](evidence/g4-remix-world.md) records Issue #23 ownership, provenance, and deterministic acceptance evidence.

Probe implementation lives outside `docs/`: fixtures under `tests/fixtures/zmachine/`, the G1-A I/O harness under `experiments/vm-io/`, the G1-B checkpoint probe under `experiments/vm-checkpoint/`, and the G1-C host probe under `experiments/chat-host/`. Production adoption requires separate review.

## Approved decision consolidation (Issue #10)

- [Decision register: D01–D37 and exact approval sources](decisions/decision-register.md)
- [Contract reconciliation and unresolved scope/technology gates](decisions/contract-reconciliation.md)
- [Supplemental acceptance matrix S01–S24 (planned)](quality/decision-acceptance-supplement.md)
- [G1-A interpreter I/O probe brief](superpowers/plans/2026-10-22-g1-a-native-io-probe.md)
- [G1-B checkpoint/recovery probe brief](superpowers/plans/2026-10-22-g1-b-checkpoint-probe.md)
- [G1-C actual chatbot host/approval/import brief](superpowers/plans/2026-10-22-g1-c-chat-host-probe.md)

The older v0.1 draft remains historical. The v0.2 schema is a proposal and does **not** cover all newly approved future quest, identity, sharing or time policies; do not silently use absent schema fields as runtime support. D38 remains deferred and unapproved. The owner approved [D39 for the documented seeded Z5 fixture scope](decisions/decision-register.md#d39-owner-decision). G1-C acceptance covers the documented synthetic host route. The [G1 and G2-A owner decisions](decisions/decision-register.md#g1-and-g2-a-owner-decisions) select the foundation toolchain and a private/local-first development approach. Production runtime compatibility, hosting, authorization and device support remain evidence gates.
