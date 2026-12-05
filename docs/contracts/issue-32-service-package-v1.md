# Internal service package v1

The v1 service package is an internal rehearsal format for the seeded `native-z5` fixture service. It is not an authorized release or a claim about an actual ChatGPT installation. The project license, final dependency and fixture rights review, hardened-candidate acceptance, and host qualification remain open. The separately packaged ChatGPT plugin is not part of this service archive.

## Contents and dependencies

The tracked [package manifest](../../engine/package/service-package.v1.json) names the permitted source inputs, the runtime paths, the fixture digest, the entry point, and the supported Node and npm versions. The build selects compiled JavaScript from `engine/dist` and excludes TypeScript sources, declaration files, development dependencies, and rehearsal tests. It includes the checkpoint and interpreter files required by the pinned runtime identity, the purpose-built fixture at its required `tests/fixtures/zmachine/fixture.z5` runtime path, the fixture grant and Inform library terms, and the vendored ifvms MIT notice.

The archive also contains `notices/npm-inventory.json` and the actual license or notice files found in each installed production dependency. The checker compares the installed package versions, license metadata, lifecycle declarations, and notice hashes with the [observed inventory](../evidence/issue-32-runtime-notices-f3e91bd.json). A changed dependency or notice stops the check for a new review; it does not inherit the earlier disposition automatically. The archived inventory records the selected source revision and lockfile digest.

`package-files.json` lists every other archive file with its size and SHA-256. `service-package.v1.json` is included and its digest is recorded in the file inventory. The generated file inventory is not a signature: compare the whole archive's independently recorded digest and review the manifest and contents before trusting or distributing an artifact.

The uncompressed USTAR archive does not include an installed `engine/node_modules` tree, the Node executable, npm's cache, a service configuration, an identity provider, TLS material, databases, user uploads, saves, transcripts, private URLs, or credentials. The package is therefore not a self-contained deployment. Installation requires a compatible Node runtime and the exact locked production dependencies from an appropriately prepared local npm cache or a separately authorized source. The present rehearsal uses `npm ci --offline --omit=dev --ignore-scripts`; it never establishes the behavior of an online installation. Optional privately imported stories, including Heidi, are not bundled.

## Reproduce the local check

Use a checkout containing the checker and the full source commit, Node 24 or 26 as specified by the manifest, npm 11.12.1, Git, tar, OpenSSL, and an npm cache already containing the pinned build and production dependencies. An unavailable cache entry causes the offline run to fail. On Windows, the synthetic browser-approval test can use the OpenSSL executable bundled with Git.

```text
node engine/scripts/verify-service-package.mjs <full-source-commit>
node --test engine/scripts/verify-service-package.test.mjs
```

To retain a locally reviewed preview, add `--output <new-archive-path>` to the first command. The parent directory must exist outside every registered repository worktree, and the target must not already exist. Choose an access-controlled local directory. The checker creates the file exclusively only after the archive, clean-install, compiled-service, and temporary-stage checks succeed; it rereads the retained bytes and compares their digest. The resulting file is a private rehearsal input and is not publication or deployment authorization.

When using a Node executable separate from the system npm launcher, set `ZIRP_PACKAGE_NPM_CLI` for the checker process to the trusted local `npm-cli.js` for npm 11.12.1. The checker invokes that CLI with its own Node executable and puts that executable's directory first in the build subprocess path. This selects the toolchain for that run without changing machine settings. Without the variable, it uses the system npm command.

The checker uses empty temporary npm user and global configuration files, disables install lifecycle scripts, builds two independent extracted copies from the source commit, and compares the resulting archives byte-for-byte. It checks the tar entry list and an extracted copy against the generated file inventory. It then installs production dependencies offline into that copy, verifies the notice inventory and package files again, and starts the compiled service with a disposable loopback identity provider. The check exercises the eight-tool catalog, independent browser approval, native key relocation and receipt replay, a combined restore, and character-prompt continuation. It closes its listeners and removes the specifically created temporary stage. The injected-install-failure test checks cleanup on that failure path.

Record the checker's own full Git revision or working diff separately from the package's source commit. The checker prints Node, npm, platform, architecture, Git and tar versions, archive and manifest hashes, file count, adapter identity, individual results, and cleanup status. The test uses OpenSSL for a temporary certificate; record its version alongside the output. File order, timestamps, and modes are normalized for the two local archives, but byte equality across operating systems, tar implementations, tool versions, and independent machines remains to be demonstrated. Without `--output`, the archive is removed with the disposable stage.

After acceptance of the composed hardened revision, repeat the check with that full commit, independently review the artifact and its notices, and retain a separately approved archive digest. A source-commit change produces a separate package observation even if the runtime code is unchanged. The [operator runbook](issue-32-operator-runbook.md) and [release readiness report](../evidence/release-readiness.md) cover the other checks and approvals needed before any real host trial or release.
