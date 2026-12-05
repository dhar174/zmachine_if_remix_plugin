# Release packaging rehearsal

This is an initial local packaging rehearsal for [issue #32](https://github.com/dhar174/zmachine_if_remix_plugin/issues/32). The release candidate and its host qualification remain open. The rehearsal on December 5, 2026 used source commit `c8c6c799497952e67048707d3b656e654f6e37e4` on Windows with Node 24.13.0, npm 11.12.1, Git 2.49.0.windows.1, and bsdtar 3.8.9.

## Observed package and local checks

| Input or result | SHA-256 |
| --- | --- |
| Engine lockfile | `667aa12e9868fcbabcddbfbf7d51941d483dd261166f553c6c7376d8f046287e` |
| Git archive of tracked plugin files | `479da43415a2f5be0fe1a1a97636b7e91f0cdfe7b6c0b60fba9e37345cce25af` |

Two archives of the pinned plugin tree were byte-identical. Each contained the manifest, the v1 fixture MCP reference, and the four instruction-only skill files. The engine build and `engine/tests/fixture-package.test.ts` passed on this checkout. The package test verified the four skills and their references to the actual eight-tool fixture catalog. Both temporary archives were removed.

The independent `npm ci` reported eight audit findings, including one classified critical. Dependency scope, remediation, and notices remain to be reviewed for the candidate. The archive above contains the plugin tree. Service packaging, dependency licenses, the fixture's redistribution terms, and the final artifact's content and privacy audit remain open.

## Reproduce the archive check

Use Git, Node, and a `tar` executable on the path. Run the checker from a checkout containing the script and pass the full commit ID of the tree to inspect. Record the checker's own revision or working diff alongside the inspected revision.

```text
node engine/scripts/verify-plugin-archive.mjs c8c6c799497952e67048707d3b656e654f6e37e4
```

The checker creates two archives of the committed `plugin` tree in a temporary directory, compares their bytes, verifies their file entries and contents against the committed tree, prints the revision, digest, and file list, then removes its temporary archives. It rejects a missing or abbreviated revision, unsupported tree entry, duplicate archive entry, or content mismatch. Re-run it using the final candidate revision. Examine the resulting file list and file contents as part of the separate rights and private-content audit.

For the candidate's clean engine rehearsal, create a fresh isolated checkout at the full candidate commit. Record `node --version`, `npm --version`, the lockfile SHA-256, and the actual output and exit status for the following commands from its `engine` directory.

```text
npm ci
npm run build
node --test tests/fixture-package.test.ts
```

Keep the candidate package, runtime, adapter, and schema versions together in the results. A clean install and build are preliminary checks. The packaged service still needs a clean startup, use, and restore rehearsal on the configuration proposed for release.

## Host qualification procedure

For each proposed client and device, record the date, product and client version, operating system and device, account or workspace eligibility where visible, displayed model and setting, package digest, engine and adapter revisions, schema version, fixture digest, policy intent, and tool count. Record unavailable telemetry explicitly. Use the same packaged candidate throughout a comparable trial and identify every retest by its own revision.

With an authorized owner and a disposable redistributable fixture, observe the actual client through discovery and installation, private file selection, initial directive review and approval, Play and Editor switching, an intentional committed edit, long narrative reading, keyboard interaction, interrupted or retried calls, combined save and restore, and deletion or cleanup. Compare consequential changes with the resulting receipts and state. Check whether an optional panel preserves access to controls, scrolling, and session state. Record accessibility and reduced-motion behavior for any component included in that candidate.

Record the steps reached, actual player-visible result, tool or receipt evidence, failures, and unexercised steps for each host. Record privacy, retention, backup and restore, rollback, and spoiler limitations for the deployed configuration. Keep private story bytes, saved games, credentials, private URLs, authorization headers, and raw transcripts out of public evidence.

| Host | Available evidence | Candidate qualification |
| --- | --- | --- |
| ChatGPT web in Chrome on Windows | A one-owner private transfer trial used engine revision `6e8e430af98be8a11547182c763517736e6fd3fb` and a private app and tunnel. Its precise host and model details and observed failures are recorded in [private transfer evidence](g3-private-transfers.md#private-chatgpt-web-trial-on-november-22-2026). | Pending on the final package. Issue #27 is conducting a separate integrated live run. |
| ChatGPT desktop | No candidate trial recorded here. | Unverified. |
| ChatGPT on a physical Android device | No candidate trial recorded here. | Unverified. |

An emulator result records the emulator's behavior. A host claim requires observations on that host and device. Record A39–A42 results in the issue #31 evidence intake with their actual revisions and trial denominators.

## Release decision

The review needs completed evidence from [#27](https://github.com/dhar174/zmachine_if_remix_plugin/issues/27), [#29](https://github.com/dhar174/zmachine_if_remix_plugin/issues/29), [#30](https://github.com/dhar174/zmachine_if_remix_plugin/issues/30), and [#31](https://github.com/dhar174/zmachine_if_remix_plugin/issues/31), plus the package, rights, privacy, and host checks above. Qualification must use the packaged hardened candidate. The project owner must explicitly authorize a tag, publication, hosting, or deployment after reviewing the final report.
