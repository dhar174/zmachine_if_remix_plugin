# Parser diagnostic fixture

This original story isolates one vocabulary-rejection path through the Inform parser and an independently authored refusal. The story uses the redistributable Inform library described in the [fixture README](../README.md). The source and compiled story carry the same permissive grant as the other original project fixtures.

Build with Inform 6.44 and the pinned Inform Library 6.12.8 from `tests/fixtures/zmachine`. The optional `-k` compiler switch generates `gameinfo.dbg` for inspecting symbols. Keep that diagnostic file outside the repository.

```powershell
tools/inform6-6.44/inform6.exe -v5 +include_path=lib parser-diagnostic/parser-diagnostic.inf parser-diagnostic/parser-diagnostic.z5
```

The story SHA-256 is `cb1ed1d53ef8f5aa0536119f1df3d6200556d2a0972628a3b89baa5a3b331214`. The test starts with an ordinary `look`, then saves. The cloned `xyzzy` runs the Inform `ParserError(VERB_PE)` path with no native clock advancement. The cloned `unseal` runs the fixture's authored refusing action and advances the clone's native clock by one. Both render the same text. The two VM counters and `turns` are pinned by the compiler map. The classifier verifies the recovered line prompt and rejects unexplained changes in memory or stack on the vocabulary rejection path. The allowed slots are confined to the compiler's parser globals, input and token buffers, OOPS workspace and two observed parser-local stack slots. Other parser paths can be inconclusive.

Run the local MCP and persistence check from `engine`.

```powershell
node --test --test-name-pattern 'disposable parser diagnostic' tests/fixture-mcp.test.ts
```
