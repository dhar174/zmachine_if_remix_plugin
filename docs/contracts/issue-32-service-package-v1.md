# Internal service package v1

The v1 service package is an internal rehearsal format for the seeded `native-z5` fixture service. The owner selected the [MIT license](../../LICENSE) for project-authored engine and plugin code and confirmed its scope for the eight runtime support files named in the notice. Third-party components and fixtures retain their own terms. Final artifact and notice verification, hardened-candidate acceptance, and host qualification remain open. The ChatGPT plugin is packaged separately.

## Contents and dependencies

The tracked [package manifest](../../engine/package/service-package.v1.json) names the permitted source inputs, the runtime paths, the fixture digest, the entry point, and the supported Node and npm versions. The checker normalizes the manifest to LF before hashing and packaging it. When the selected source commit has a tracked regular root `LICENSE`, the checker also includes its exact bytes in the archive and file inventory. Source commits without that file preserve their historical package contents. The build selects compiled JavaScript from `engine/dist` and excludes TypeScript sources, declaration files, development dependencies, and rehearsal tests. It includes the checkpoint and interpreter files required by the pinned runtime identity, the purpose-built fixture at its required `tests/fixtures/zmachine/fixture.z5` runtime path, the fixture grant and Inform library terms, and the vendored ifvms MIT notice.

The archive also contains `notices/npm-inventory.json` and the actual license or notice files found in each installed production dependency. Before packing, the checker compares each production lock entry's path, version, resolved source and integrity with the [pinned f3 baseline](../../engine/package/service-runtime-dependencies.v1.json). It also compares installed package versions, license metadata, lifecycle declarations, and notice hashes with the [observed inventory](../evidence/issue-32-runtime-notices-f3e91bd.json). A difference in these checked identities stops the check for review. Other lock metadata, dependency provenance, and redistribution terms still require separate review. The archived inventory records the selected source revision and lockfile digest.

`package-files.json` lists every other archive file with its size and SHA-256. `service-package.v1.json` is included and its digest is recorded in the file inventory. The generated file inventory is not a signature: compare the whole archive's independently recorded digest and review the manifest and contents before trusting or distributing an artifact.

The uncompressed USTAR archive does not include an installed `engine/node_modules` tree, the Node executable, npm's cache, a service configuration, an identity provider, TLS material, databases, user uploads, saves, transcripts, private URLs, or credentials. The package is therefore not a self-contained deployment. Installation requires a compatible Node runtime and the exact locked production dependencies from an appropriately prepared local npm cache or a separately authorized source. The present rehearsal uses `npm ci --offline --omit=dev --ignore-scripts`; it never establishes the behavior of an online installation. Optional privately imported stories, including Heidi, are not bundled.

## Reproduce the local check

Use a checkout containing the checker and the full source commit, Node 24 or 26 as specified by the manifest, npm 11.12.1, Git, tar, OpenSSL, and an npm cache already containing the pinned build and production dependencies. An unavailable cache entry causes the offline run to fail. On Windows, the synthetic browser-approval test can use the OpenSSL executable bundled with Git.

```text
node engine/scripts/verify-service-package.mjs <full-source-commit>
node --test engine/scripts/verify-service-package.test.mjs
```

To retain a locally reviewed preview, add `--output <new-archive-path>` to the first command. The parent directory must exist outside every registered repository worktree and outside any ancestor containing a `.git` entry, and the target must not already exist. The ancestor check follows the resolved parent directory and detects ordinary `.git` directories and linked-worktree `.git` files, including in unrelated repositories. It does not identify every possible bare repository or unconventional Git layout, so select a location outside Git content. Choose an access-controlled local directory. The checker creates the file exclusively only after the archive, clean-install, compiled-service, and temporary-stage checks succeed; it rereads the retained bytes and compares their digest. The resulting file is a private rehearsal input and is not publication or deployment authorization.

When using a Node executable separate from the system npm launcher, set `ZIRP_PACKAGE_NPM_CLI` for the checker process to the trusted local `npm-cli.js` for npm 11.12.1. The checker invokes that CLI with its own Node executable and puts that executable's directory first in the build subprocess path. This selects the toolchain for that run without changing machine settings. Without the variable, it uses the system npm command.

The checker uses empty temporary npm user and global configuration files, explicitly includes development dependencies for each offline build, and disables install lifecycle scripts. It verifies the installed local TypeScript version against the exact source lockfile and invokes that local compiler with the checker's Node executable. It builds two independent extracted copies from the source commit and compares the resulting archives byte-for-byte. It checks the tar entry list and an extracted copy against the generated file inventory. It then installs production dependencies offline into that copy, verifies the notice inventory and package files again, and starts the compiled service with a disposable loopback identity provider. The check exercises the eight-tool catalog, independent browser approval, native key relocation and receipt replay, a combined restore, and character-prompt continuation. It closes its listeners and removes the specifically created temporary stage. The injected-install-failure test checks cleanup on that failure path.

Record the checker's own full Git revision or working diff separately from the package's source commit. The checker prints Node, npm, platform, architecture, Git and tar versions, archive and manifest hashes, file count, adapter identity, individual results, and cleanup status. The test uses OpenSSL for a temporary certificate. Record its version alongside the output. Both package checkers override Git's local line-ending conversion during source export to preserve the tracked runtime digests and plugin bytes. The service checker writes USTAR headers directly with sorted paths, fixed timestamps and file modes, zero owner IDs, and two terminating blocks. It uses the system tar to extract and verify the archives. The hosted `service-package-reproduction` check compares the separately verified Ubuntu and Windows service and plugin digests for the same pull-request revision. Keep older archive checksums with the checker and source revisions that produced them. Without `--output`, the service archive is removed with the disposable stage.

After acceptance of the composed hardened revision, repeat the check with that full commit, independently review the artifact and its notices, and retain a separately approved archive digest. A source-commit change produces a separate package observation even if the runtime code is unchanged. The [operator runbook](issue-32-operator-runbook.md) and [release readiness report](../evidence/release-readiness.md) cover the other checks and approvals needed before any real host trial or release.

## Exercise the supervised service package

This procedure requires a separately reviewed service archive whose startup configuration accepts `native_worker_supervision: "docker-linux-v1"`, as in the [recorded local #101 composition](../evidence/release-readiness.md#rehearsal-after-the-admission-fix). A #30 and #32 composition built before #101 integration uses the direct profile. Its strict startup configuration rejects the supervisor field supplied by this helper. Use the default compiled rehearsal for that archive.

On a disposable Linux amd64 Node 24.23.0 coordinator, check the exact service archive digest, its extracted inventory, and the offline-installed dependency identities first. Stage the reviewed worker image pin as `engine/native-worker-image.json` in that extracted service copy. Build and pin the worker from the same supervisor revision as its coordinator so the worker protocol, compiled adapter, and Node/V8 identities agree. The trusted coordinator uses the local Docker socket, and the launch configuration confines its workers. Keep the stage, certificate files, and SQLite databases disposable.

With absolute paths for the staged service and an empty disposable scratch directory, run the compiled HTTP rehearsal from the checkout that owns the checker. It uses a synthetic identity and exercises exact browser approval, native relocation, combined restore, character replay, and stale-head denial.

```sh
node --input-type=module -e '
  import { runCompiledRestore } from "./engine/scripts/compiled-restore-rehearsal.mjs";
  const [stage, scratch] = process.argv.slice(1);
  console.log(JSON.stringify(await runCompiledRestore(stage, scratch, undefined, { nativeRelocation: true, supervisedNative: true })));
' "$stage" "$scratch"
```

Record the service archive, worker image, adapter, runtime, and checker identities. A successful run must include confirmed cleanup in the supervisor journal. Compare the exact owned Docker workers before and after the run to verify absence, then remove the disposable stage. This rehearsal covers the packaged synthetic HTTP path. Release capacity, fault handling, and actual ChatGPT clients have their own checks.

## Re-run the confined Linux rehearsal

Run from the checker checkout at `8bfc6b65c88090dcc348cc22236cbeeb8e0c365b` with Docker Engine and its local Alpine Node image. Supply `$archive` as the absolute path to the retained licensed service archive and `$cacheSeed` as an absolute path to a directory containing only the five verified public `.tgz` files. The service archive SHA-256 is checked below.

Prepare the seed offline from a cache that already has npm and the four public tarballs. Use `npm pack --offline --ignore-scripts --pack-destination $cacheSeed` with the four public `resolved` tarball URLs from the archive's `engine/package-lock.json` and `https://registry.npmjs.org/npm/-/npm-11.12.1.tgz`. Before mounting the seed, compare each dependency archive's SHA-512 SRI with its lockfile entry. The npm tarball's observed SRI was `sha512-zcoUuF1kezGSAo0CqtvoLXX3mkRqzuqYdL6Y5tdo8g69NVV3CkjQ6ZBhBgB4d7vGkPcV6TcvLi3GRKPDFX+xTA==`. Only the temporary OpenSSL setup container requires registry access. Record the rebuilt image ID for the new execution.

```powershell
$base = 'sha256:6bf06de8117fff9f34ff54aa84eac04906fef1af102cf31f1f685697afca887d'
$setupName = 'zirp-32-linux-ssl-' + [guid]::NewGuid().ToString('N')
$setup = docker create --pull never --name $setupName --entrypoint /bin/sh $base -c `
  'apk add --no-cache --upgrade openssl=3.5.10-r0 libssl3=3.5.10-r0 libcrypto3=3.5.10-r0 && openssl version && node --version'
if ($LASTEXITCODE -ne 0 -or $setup -notmatch '^[0-9a-f]{64}$') { throw 'Could not create the setup container' }
try {
  docker start --attach $setup
  if ($LASTEXITCODE -ne 0) { throw 'OpenSSL setup failed' }
  $testImage = docker commit --change 'LABEL org.zirp.rehearsal=openssl-test-only' $setup
  if ($LASTEXITCODE -ne 0 -or $testImage -notmatch '^sha256:[0-9a-f]{64}$') { throw 'Could not record the test image' }
} finally {
  docker container rm $setup
  if ($LASTEXITCODE -ne 0) { throw 'Setup container cleanup failed' }
}
docker image inspect --format '{{.Id}}' $testImage
if ($LASTEXITCODE -ne 0) { throw 'Could not verify the test image' }
```

Run the verified archive in a separate disposable container. This step uses local loopback authentication with a synthetic owner, and no external network. It fails if the extracted archive, installed dependency notices, compiled identity, or restore assertions differ.

```powershell
$noticeHarness = (Get-Item -LiteralPath 'engine/scripts/inventory-runtime-notices.mjs' -ErrorAction Stop).FullName.Replace('\','/')
$harness = (Get-Item -LiteralPath 'engine/scripts/compiled-restore-rehearsal.mjs' -ErrorAction Stop).FullName.Replace('\','/')
$expected = 'ed84120f58bf0d79c8f3d234f458cb89c0a2fa967f895f7e021e4ab3e2d3abdd'
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant() -ne $expected) { throw 'Packaged archive digest mismatch' }
if (@(Get-ChildItem -LiteralPath $cacheSeed -File -Filter '*.tgz' -ErrorAction Stop).Count -ne 5) { throw 'Public cache seed files missing' }
$containerName = 'zirp-32-compiled-restore-' + [guid]::NewGuid().ToString('N')
@'
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { networkInterfaces } from 'node:os';
import { performance } from 'node:perf_hooks';
import { runCompiledRestore } from '/trial-input/compiled-restore-rehearsal.mjs';
import { inventoryRuntimeNotices } from '/trial-input/inventory-runtime-notices.mjs';
assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
assert.equal(readFileSync('/sys/fs/cgroup/cpu.max','utf8').trim(), '100000 100000');
assert.equal(readFileSync('/sys/fs/cgroup/memory.max','utf8').trim(), '201326592');
const stage = '/tmp/staged-service';
const scratch = '/tmp/restore-rehearsal';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const expected = 'ed84120f58bf0d79c8f3d234f458cb89c0a2fa967f895f7e021e4ab3e2d3abdd';
assert.equal(sha(readFileSync('/trial-input/service.tar')), expected);
const inventory = JSON.parse(readFileSync(join(stage, 'package-files.json'),'utf8'));
assert.equal(inventory.files.length, 82);
for (const file of inventory.files) {
  const bytes = readFileSync(join(stage, file.path));
  assert.equal(sha(bytes), file.sha256);
  assert.equal(bytes.length, file.size);
}
const dependencies = [['@modelcontextprotocol/core', '2.4.0'], ['@modelcontextprotocol/server','2.4.0'], ['jose','6.2.13'], ['zod','4.6.7']];
for (const [name, version] of dependencies) {
  const dependency = JSON.parse(readFileSync(join(stage, 'engine/node_modules', name, 'package.json'), 'utf8'));
  assert.equal(dependency.version, version);
}
assert.deepEqual(readdirSync(join(stage,'engine/node_modules')).filter(name=>!name.startsWith('.')).sort(), ['@modelcontextprotocol','jose','zod']);
const pinnedNotices = JSON.parse(readFileSync(join(stage, 'notices/npm-inventory.json'), 'utf8'));
assert.deepEqual({ source_revision:inventory.source_revision, ...inventoryRuntimeNotices(join(stage, 'engine')) }, pinnedNotices);
mkdirSync(scratch);
const oomCount = () => Number(/^oom_kill (\d+)$/m.exec(readFileSync('/sys/fs/cgroup/memory.events','utf8'))[1]);
const oomBefore = oomCount();
const started = performance.now();
const result = await runCompiledRestore(stage, scratch, undefined, { nativeRelocation: true });
assert.equal(result.story_sha256,'96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b');
assert.equal(result.adapter_build,'dcd0848a105798679f43c542a8402ea4df28cd1b7ced4aea843f2251430b4e49');
assert.equal(result.native_relocation, 'passed');
assert.equal(result.save_and_restore, 'passed');
assert.equal(oomCount() - oomBefore, 0);
console.log(JSON.stringify({node:process.version, archive_sha256:expected, checked_archive_files:inventory.files.length + 1, production_dependencies:dependencies.length, archive_dependency_notices_match:true, npm:'11.12.1', clean_offline_install:true, rehearsal_ms:Math.round(performance.now()-started), loopback_listeners_closed:true, cgroup_oom_kill_delta:0, ...result}));
'@ | docker run --rm --name $containerName --pull never -i `
  --network none --cgroupns private --cpus 1 --memory 192m --memory-swap 192m --pids-limit 64 `
  --read-only --tmpfs '/tmp:rw,nosuid,nodev,noexec,size=48m,mode=1777' --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges `
  --mount "type=bind,source=$archive,target=/trial-input/service.tar,readonly" `
  --mount "type=bind,source=$cacheSeed,target=/trial-input/public-cache-seed,readonly" `
  --mount "type=bind,source=$noticeHarness,target=/trial-input/inventory-runtime-notices.mjs,readonly" `
  --mount "type=bind,source=$harness,target=/trial-input/compiled-restore-rehearsal.mjs,readonly" `
  $testImage `
  -c 'set -eu
openssl version
mkdir /tmp/staged-service /tmp/npm-tool /tmp/npm-cache
tar -xf /trial-input/service.tar -C /tmp/staged-service
tar -xf /trial-input/public-cache-seed/npm-11.12.1.tgz -C /tmp/npm-tool --strip-components=1
test "$(node /tmp/npm-tool/bin/npm-cli.js --version)" = 11.12.1
touch /tmp/npm-userrc /tmp/npm-globalrc
export npm_config_cache=/tmp/npm-cache npm_config_userconfig=/tmp/npm-userrc npm_config_globalconfig=/tmp/npm-globalrc
node /tmp/npm-tool/bin/npm-cli.js cache add --offline --ignore-scripts /trial-input/public-cache-seed/modelcontextprotocol-core-2.4.0.tgz /trial-input/public-cache-seed/modelcontextprotocol-server-2.4.0.tgz /trial-input/public-cache-seed/jose-6.2.13.tgz /trial-input/public-cache-seed/zod-4.6.7.tgz
node /tmp/npm-tool/bin/npm-cli.js ci --offline --omit=dev --ignore-scripts --no-audit --no-fund --prefix /tmp/staged-service/engine
exec node --disable-warning=ExperimentalWarning --input-type=module -'
$testExit = $LASTEXITCODE
$leftover = docker ps -a --filter "name=^/$containerName$" --quiet
if ($LASTEXITCODE -ne 0 -or $leftover) { throw 'Disposable rehearsal container remained or cleanup could not be verified' }
'Verified the named disposable container was removed.'
if ($testExit -ne 0) { exit $testExit }
```

After recording the new result, remove the exact untagged test-only image identified by `$testImage` and verify Docker no longer lists it. The `--rm` rehearsal container owns its tmpfs, local certificate, private test key, and SQLite state. Verify these stages separately from any actual-host trial.
