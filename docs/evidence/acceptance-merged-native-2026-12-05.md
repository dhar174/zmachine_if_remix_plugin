# Accepted native relocation intake

PR #100 merged as `155f765120d3ec894181ef4b341fc7af50c1f5dc`, whose Git tree `778ac344325d7c679ff386903cf741202cf0d4e0` matches the reviewed and tested head `b5d399fee4160a38f8d7c1c9b4dcee917924933c`. The PR describes author-separated, read-only review approval of that exact head after the identified findings were addressed. Its GitHub review list contains no submitted formal review; the review is recorded in the PR description. The reviewer did not execute the tests or verify CI. All 15 hosted PR checks passed at `b5d399fee4160a38f8d7c1c9b4dcee917924933c`, including the engine Node 24 and 26 jobs on Windows and Ubuntu. Post-merge main checks are separate from that PR-head result. [PR #100](https://github.com/dhar174/zmachine_if_remix_plugin/pull/100) · [Accepted capability report](https://github.com/dhar174/zmachine_if_remix_plugin/blob/155f765120d3ec894181ef4b341fc7af50c1f5dc/docs/capabilities/seeded-brass-key-relocation.md)

The PR reports seven selected local tests, build, typecheck, lint, nine schema checks, and a compiled-adapter smoke passing on Windows Node 24.13.0. It also reports a full local engine suite of 163/163 passing on that exact head with test concurrency two. The fixture SHA-256 is `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b`; the interpreter revision is `6ac63e6b61144d4353a168df16c4ad5c22526f88`, with build `d225d898a0c93b7efc020549d16bda391561632c3cc5b06dc62119d498863454`. The source adapter build is `6d0a03eda64a0166111ed8343c1c04da3c8e91d255bbe74b4b9f09313f846cc1` and the compiled adapter build is `36adbaedfb76da6df7c8a71adb52e14b3c9a387f96cb9fcc460174ad68283016`.

A separate local repetition of the seven selected tests passed 7/7 on the #31 worktree's merge commit `3f8d34c819b021765f5f967e11f683e7d665a9cc`, Windows Node 24.13.0. From `engine/`:

```powershell
node --disable-warning=ExperimentalWarning --test --test-name-pattern '^#29|^authenticated native object inspection|^native restore rejects incompatible saved images' tests/fixture-mcp.test.ts tests/native-relocation.test.ts
```

This recheck is attached to the #31 merge commit, not substituted for the earlier PR-head runs. It uses test authentication and is not a live ChatGPT or physical-device observation.

## Scoped observations

The authenticated test approves relocation of the held brass key to the Probe Chamber floor at the original line prompt, with the vault gate locked and closed. It compares the expected native object-tree changes with the rest of the checkpoint, preserves both clocks, and later checks the original parser's inventory, floor take, and normal vault progression. The tests also cover protected holder and container effects under both story-qualified and legacy IDs, including native drop and gallery implicit take; wrong story, build, item, destination and input-boundary denials; interruptions before publication; exact concurrent retry after a lost response; signed import and previous-image restore; and stale approval rejection. A signed history with a contradictory holder, an unqualified prior adapter label, or an active policy forbidding the move is rejected. These are fixture and test-route results, not general native mutation or cross-device qualification.

The story-qualified key and holder IDs have bounded protection coverage. This is not a mutation test choosing between two objects with the same display name. The separate inspector evidence covers distinct duplicate-name identities. The active native NPC dialogue conflict required by A20 remains unexercised, and the interpreter's separate undo stack remains unqualified. Earlier #27 attempts and both A41 waiver dispositions are unaffected.

## Preserved timed-continuation regression

At predecessor `368f4863ec12a27e0ce9da421b9c69e5055405d5`, all four hosted engine jobs for Node 24 and 26 on Windows and Ubuntu failed the unsupported timed-continuation assertion. The rejection occurred at the generic history boundary and returned “The saved checkpoint or its history is invalid or incompatible.” where the test expected “Invalid native fixture image.” [Failed hosted run](https://github.com/dhar174/zmachine_if_remix_plugin/actions/runs/47548799081)

The runtime change in `b5d399fee4160a38f8d7c1c9b4dcee917924933c` applies the transition membership check when the key holder actually changes. Direct restore consistency and the other relocation and signed-image checks remain in place. The selected restore regression passed on the later #31 merge, and all 15 hosted checks passed on the accepted PR head. This is a preserved error-boundary regression and fix, not evidence that the failed predecessor passed or that all possible bad images were tested. [Exact fix](https://github.com/dhar174/zmachine_if_remix_plugin/commit/b5d399fee4160a38f8d7c1c9b4dcee917924933c)
