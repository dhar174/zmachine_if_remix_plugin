# Private Z5 beta setup and play

Use the existing private service and plugin packages with a verified worker image from the same source revision. Follow the [operator runbook](issue-32-operator-runbook.md) for the private listener, identity provider, worker pin, plugin connection, and database permissions. In the private service configuration enable `private_story_files` and `private_z5_beta` and select `native_worker_supervision` value `docker-linux-v1` with profile `native-z5`. The beta defaults off and startup refuses to combine it with demo trace capture. Keep the database and its backup outside the checkout.

## Play an adventure

1. Open the private **Import a story** page, sign in, choose a raw V5 file up to 256 KiB, and review the upload consent. **Play Original** starts at the real interpreter prompt. Copy the session and branch shown on the adventure page into the connected chat when needed.
2. Send ordinary commands to the story, or one character when prompted. Ask the plugin to save the current version. Return through **Your private adventures** or reuse the same version references in a fresh chat to continue at the latest committed boundary.
3. To revisit a save, select **Load** beside the saved revision on the version’s adventure page. This action loads the selected state and establishes a fresh Play generation. An intervening turn or load asks you to refresh the page before selecting again. Setup covers the same adventure’s play, save and load. The service still verifies current credentials and honors expiry and owner access.
4. Use **Edit** on the same adventure to open its independent draft. When a qualified adapter is available, the page identifies its verified starting point and links to the existing Editor controls. The seeded fixture draft starts at the fixture’s qualified opening. An unfamiliar story can retain an Edit draft and report unavailable native editing. A supported edit still needs its usual exact confirmation. Switch to **Play Modified** after committing a supported edit, or return to **Play Original**. Their progress and saves are separate.

The beta supports ordinary untimed text prompts and recoverable line and character boundaries. Compatibility depends on the story behavior reached. Unsupported VM features can stop a candidate with the previous committed state intact. Use the adventure saves for game-managed file save and undo limitations. Generic Original shows the interpreter output and prompt. Story-authored mechanics, room and inventory inspection, graphics, sound, timed input, and arbitrary native editing have no broad compatibility claim.

Story bytes, checkpoints, and authentication state stay in the private engine store. Story output shared in chat follows the host’s retention rules. The beta’s ordinary Play authorization excludes export, deletion and privileged edits. The adventure page has a separate owner-confirmed delete action. Beta saves remain local to this database and compatible producing build. The legacy diagnostic and Heidi paths keep their existing admission and browser restore approval.

## Verify a retained candidate

Use the focused `private Z5 beta` tests in `engine/tests/fixture-mcp.test.ts`. To exercise the author’s unregistered story, point `ZIRP_BETA_ACCEPTANCE_Z5` at a local copy of [The Never-Ending Maze](https://catseye.tc/article/Games#The_Never-Ending_Maze). The author’s raw V5 download used for the trial has SHA-256 `1d32693f54557e40c2a196157f19565bf8cce0a8145b0666d15c2a4ed9130a96`. Keep the story outside the repository and package.

Record the source revision, archive and worker identities, host and device, browser and MCP sign-in behavior, save and resume results, and unsupported outcomes before calling a connected private trial verified. A protocol rehearsal with a synthetic identity is a separate check.
