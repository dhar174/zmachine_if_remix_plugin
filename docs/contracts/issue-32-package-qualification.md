# Package contents and notice qualification

This procedure prepares the issue #32 release review. The source stage, plugin archive, and dependency inventory are preliminary inputs. Re-run the checks against the composed hardened candidate and its actual final artifacts.

## Production dependency inventory

The disposable Windows rehearsal extracted `engine/package.json` and `engine/package-lock.json` from preview commit `f3e91bd5b4a420d0c5b3c50ed4eaafdd9deaac2a`. This #29 preview was awaiting its own review and checks. It was inspected without merging it into the #32 branch. The lockfile SHA-256 was `667aa12e9868fcbabcddbfbf7d51941d483dd261166f553c6c7376d8f046287e`.

From the extracted `engine` directory, `npm ci --omit=dev --ignore-scripts --no-audit --no-fund` installed four packages. `npm ls --omit=dev --all --json` exited successfully. The three direct dependencies were `@modelcontextprotocol/server`, `jose`, and `zod`. The server's closure also included `@modelcontextprotocol/core` and shared `zod`. No nonoptional production lock entry was absent. None of the four installed manifests declared an install or prepare lifecycle script.

| Installed package | Metadata license | Installed notice file and SHA-256 |
| --- | --- | --- |
| `@modelcontextprotocol/core@2.4.0` | Apache-2.0 | `LICENSE`, `0382b0057770ca05e9c350a50aa3b1c1fea84da0bc81d723bf00b9aa841be58a` |
| `@modelcontextprotocol/server@2.4.0` | Apache-2.0 | `LICENSE`, `0382b0057770ca05e9c350a50aa3b1c1fea84da0bc81d723bf00b9aa841be58a` |
| `jose@6.2.13` | MIT | `LICENSE.md`, `8078b0829d6c3e9ecde2f003e1966e4cad3efc6e7a640efbab0313cc166b1af1` |
| `zod@4.6.7` | MIT | `LICENSE`, `3f1189b28e3866e0d979968d466b78f813f76827cfdca1fbb124cc0a5c8841f8` |

Both installed MCP `LICENSE` files contain the project's transition notice, Apache-2.0 and MIT texts, and a CC-BY-4.0 documentation reference. Preserve the full installed notice and assess the relevant terms for the files actually distributed. The filename inventory found no separate `NOTICE` file in these four packages. The [machine-readable inventory](../evidence/issue-32-runtime-notices-f3e91bd.json) records paths, metadata, lifecycle names, and hashes without registry credentials or local paths.

The `npm ci` invocation skipped lifecycle scripts for the inventory. The inventory was regenerated and matched the stored output using the checker at `15db00222efcf74a95512cecff113ef74fcbb3fb`. The separate compiled-service rehearsal uses its recorded full development install and build. The production manifest and lockfile in this preview match the earlier #32 stage, while the service source differs. The preview is not a final release candidate. The separately created production-only inventory directory remained pending cleanup when automatic command review blocked its removal. It contains public package audit inputs and no private trial data.

## Reproduce the inventory

Use a fresh disposable directory outside the repository and an exact source commit. This PowerShell example extracts only the engine manifests. Inspect command exit statuses and retain the resulting JSON in a private workspace until it has been reviewed for publication.

```powershell
$sourceRevision = 'f3e91bd5b4a420d0c5b3c50ed4eaafdd9deaac2a'
$stageDirectory = 'C:\replace\new-empty-stage'
if (Test-Path -LiteralPath $stageDirectory) { throw 'Choose a new empty stage path.' }
New-Item -ItemType Directory -Path $stageDirectory -ErrorAction Stop | Out-Null
git archive --format=tar --output="$stageDirectory\inputs.tar" $sourceRevision engine/package.json engine/package-lock.json
if ($LASTEXITCODE -ne 0) { throw 'Archive failed.' }
tar.exe -xf "$stageDirectory\inputs.tar" -C $stageDirectory
if ($LASTEXITCODE -ne 0) { throw 'Extraction failed.' }
Push-Location "$stageDirectory\engine"
try {
  npm ci --omit=dev --ignore-scripts --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw 'Production install failed.' }
  npm ls --omit=dev --all --json
  if ($LASTEXITCODE -ne 0) { throw 'Dependency tree check failed.' }
} finally { Pop-Location }
node engine/scripts/inventory-runtime-notices.mjs "$stageDirectory\engine" $sourceRevision
if ($LASTEXITCODE -ne 0) { throw 'Notice inventory failed.' }
```

The inventory compares the two staged manifests with the selected Git commit, checks installed package versions against the lockfile, walks nested package installations, and records matching license and notice filenames and SHA-256 hashes. It reports nonoptional production lock paths absent from the installation. Review nonempty missing paths, packages without notices, metadata discrepancies, optional or platform-specific packages, and `npm ls` errors. A filename scan and SPDX metadata are inputs to the rights review.

Afterward, remove the explicitly identified disposable stage and verify its removal. Keep the final candidate's dependency tree, notices, toolchain, artifact hashes, and review result with its qualification record.

## Proposed final artifact allowlist

The exact distribution format remains to be selected. Construct the candidate from an explicit manifest and check its extracted file list and hashes against that manifest.

The [internal service package v1](issue-32-service-package-v1.md) exercises one such manifest and an offline clean install. Its output remains a disposable rehearsal until the final candidate, rights, notices, and host checks are reviewed.

| Component | Candidate contents and review |
| --- | --- |
| Plugin | The v1 archive checker requires the pinned `plugin/plugin.json`, four skill files, and fixture MCP reference. It includes the root MIT notice when present and rejects extra tracked plugin files. Run the archive and bounded privacy checks, then review the complete extracted contents. |
| Service | The compiled `engine/dist`, engine manifest and lockfile, the installed production dependency closure, the applicable project license, and each applicable third-party license and notice file. Include operator and privacy instructions selected for the artifact. |
| Native support | The pinned checkpoint codec files under `experiments/vm-checkpoint/lib`, `experiments/vm-io/glksim.js`, the ifvms adapter, and the required vendored ifvms sources and MIT license. Preserve paths required by the compiled adapter and verify runtime and adapter identities. |
| Seeded fixture | The pinned project-authored `fixture.z5` and its documented grant and provenance. Review the Inform library terms and banner for the exact distribution and include the notices selected by that review. |
| Optional Heidi trial | Include only if selected for the release scope and retain its authors' copyright and redistribution notice. |

Keep user-uploaded stories, combined saves, private databases, access tokens, local credentials, test keys, raw transcripts, private URLs, and disposable test logs out of release artifacts. The current service-stage source archive includes test harness files for local verification. Select any tests or development tools for distribution explicitly and review their licenses separately. The vendored ifvms package manifest declares its own npm dependencies. The rehearsal loads its vendored source directly and did not install those dependencies as part of the engine production closure.

## Fixture and tool rights

The project author explicitly grants unrestricted reuse of the purpose-built fixture source and compiled Z5. The Inform 6 Library files carry a choice of the traditional Inform license or Artistic License 2.0, with both texts kept in the fixture library directory. Review the exact distribution and retain the applicable notices. [Fixture provenance and grant](../../tests/fixtures/zmachine/README.md#redistribution-rights) · [Traditional and Artistic terms](../../tests/fixtures/zmachine/lib/COPYING) · [Artistic License 2.0](../../tests/fixtures/zmachine/lib/ARTISTIC)

The separately gated Heidi source and compiled story carry the authors' notice, which permits copying and distribution subject to retaining that notice. [Heidi notice](../../tests/fixtures/zmachine/heidi/LICENSE)

The earlier Bocfel evidence records GNU Make 4.3 with a GPLv3-or-later license. That record is historical build metadata. GNU Make is not part of the source-stage allowlist above. If a future distribution includes a GPL-covered tool or any other additional component, inventory that exact component and review its obligations before including it. [Historical build identity](../evidence/bocfel-autosave-2026-11-08/build-identity.json)

The owner selected the [MIT license](../../LICENSE) for project-authored engine and plugin code and confirmed it covers the eight runtime support files listed in the notice. The engine package remains marked private. Third-party components and fixtures retain their own terms. The earlier `f3e91bd` and `fd36a797` source snapshots predate the root license file, so their recorded preview archives omit it. The [MIT-scope rebuild](../evidence/release-readiness.md#rebuild-with-the-confirmed-mit-scope) verified the notice in both archives and matched the eight shipped runtime files to their source blobs. Repeat those checks against the final archives and review any additional support files against their own terms.

## Final candidate checks

1. Pin the composed source commit, lockfile, build tools, platform, plugin archive, service artifact, runtime, adapter, schema, and fixture digests. Reproduce the build from a clean environment and retain the exact artifact hashes.
2. Regenerate the production inventory and compare installed paths, versions, lifecycle scripts, licenses and notice hashes against the actual extracted artifact. Review missing or unexpected files and retain required notices with their components.
3. Review all release files for privacy, copyright, and redistribution permissions, including optional assets and build tools. Verify that the project MIT notice accompanies covered code and resolve the remaining rights and notice questions with the owner.
4. Run the compiled-service startup and browser-approved save/restore rehearsal, the approved native capability checks, recovery and security checks, and package smoke tests on the composed candidate. Record each result by its exact revision and artifact digest.
5. Complete actual-host and physical-device checks for each claimed surface, or mark that surface unverified. Feed the dated outcomes and A39–A42 evidence to #31. A final release decision belongs to the owner.
