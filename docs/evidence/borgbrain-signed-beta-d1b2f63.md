# Release-signed BorgBrain beta

On December 15, 2026 Eastern, the owner approved this signed package for the owner-only Chrome beta on BorgBrain and removed its scheduled operating cutoff. Public GitHub distribution and ChatGPT directory publication are separate release steps. [Issue #32](https://github.com/dhar174/zmachine_if_remix_plugin/issues/32)

## Approved package

Source commit `d1b2f63c799df0a4820d05649a4673de45d89f83` produced the service, worker, and canonical plugin archives. The release signature covers the worker pin, which binds the source, service and worker archive digests, loaded worker image, and native adapter build. The verifier checked these inputs against an independently pinned release-key fingerprint and rejected the rehearsal signer. The release-signed installation used the rehearsal archive bytes.

| Artifact or identity | SHA-256 |
| --- | --- |
| `service.tar` | `d6f74705bc6c12075c1d1ee4e5b5d55c7822993c78dd2436f447565b7dbb25fb` |
| `worker.tar` | `5e9abb4f8a8f216bc694173473dc9630bf5aa424c2ea0562f28ef65ba07e2d65` |
| `plugin.tar` | `b5c4b4845cdec4ae302cc7b105a2528f1fb358517d79fa25a266338d024f60d4` |
| `worker-pin.manifest` | `f3291bc98a1c7f64635e4a912a58edefbeff5cc5706961404620b4cfecb03522` |
| Detached Ed25519 signature | `6692015ed26fc5df57d252bd44782f78cd771ed153b76a74e89c66fc503eef80` |
| Release public key, SPKI DER | `d5e0ee870ff935f41a1e5eef0a404c6ed828b219d58f2b1764fea470767d7d62` |
| Loaded Docker image | `a405d21665e3e30c84e8334150e5242e746549abec7c8b50bcfb64eef49e6918` |
| Native adapter build | `900451dbfb00284ae1eb9f0bacb793ebc89b67a34ede222460ee0a6afebd6540` |

The GitHub prerelease draft uses version `v1.0.0-beta.1` and targets this tested source commit. [PR #112](https://github.com/dhar174/zmachine_if_remix_plugin/pull/112) merged as `9d46bfbeffeae65bad7da49ecf570a4821afda76` after 15 successful checks, which closed [issue #101](https://github.com/dhar174/zmachine_if_remix_plugin/issues/101). The diff from the tested source is limited to the supervisor harness and its record.

## Executed checks

- **Signed package.** Under Ubuntu WSL 2, Node 24.23.0, and the Docker worker supervisor, two disposable saved sessions passed failure, exact retry, receipt replay, and native restore. The failed head stayed intact until retry, the logical turn committed once, both saved native checkpoints restored, and all 12 worker launches were reaped.
- **BorgBrain capacity.** Four rounds at two concurrent sessions produced eight bootstraps and eight turns. The slowest turn took 4,521 ms against a 5,000 ms bound, leaving 479 ms on the fixture workload. All 33 launches were reaped. The first separate cold preflight exited with one disposable worker present. Startup reconciliation removed it on restart and the repeat completed. The cause of the first exit is unverified.
- **BorgBrain restart alert.** An injected cleanup failure emitted a restart-required event that the test monitor received and the operator relayed to the owner. Restart removed the worker, replayed the committed receipt exactly, and let the interrupted request commit once. All 11 launches were reaped. This drill ran with the operator present.
- **Signed-in Chrome.** The embedded picker uploaded the repository's synthetic Z5 and opened a fresh Play Original adventure. Taking the brass key committed revision 1, which was saved. Dropping it committed revision 2. The authenticated browser restored the saved checkpoint at revision 3 with matching state and clocks, and inventory confirmed the key at revision 4. In a separate Edit adventure, the owner approved the `Lantern Room` label and the change committed at revision 1. SQLite integrity passed and all 32 recorded private-route worker launches were reaped. The redacted Chrome receipt SHA-256 is `82ab343e9b8b7f643ca19b916c0e8c1ea8532c6db514af39af643e057c66eae4`.
- **Operating cutoff.** After the timed process exited, a listener check confirmed its port closed on Windows and WSL. The replacement came online with active tunnel polling and no scheduled expiry. It returned HTTP 200 for OAuth metadata and 401 for anonymous MCP and picker access. Read-only SQLite snapshots matched across seven durable tables, including heads, checkpoints, turn requests, and saves. Existing saves stayed on their tested runtime.

The observed load applies to the two-session fixture rehearsal. Production alert delivery and reboot startup are unverified. See [public ChatGPT submission preparation](../contracts/issue-32-public-chatgpt-submission.md) for public hosting and review prerequisites. The [worker base-image notice inventory](release-readiness.md#worker-base-image-notice-inventory) records the remaining notice and corresponding-source review before public GitHub distribution.

## Docker 29.10.2 compatibility rehearsal

On December 15, 2026, BorgBrain reported Docker Engine 29.10.2, Linux amd64, with cgroup v2. A local candidate at source revision 00aa4edee4c9254f64eed2557e5e8042311e8cef changed the supervised runtime version check for this host. Its service archive SHA-256 was 701a2c9ab7fa16510434b474b7dfd97204e3628eeff4cebca753b9f0e6518657, its worker archive SHA-256 was b26252f4674044c7c41438648a2a2b42c3d4b433666d013414e10ac6ff462278, and its loaded worker image ID was sha256:426a8be22584716950feb148078ef9a24a43c93433f88be2734f62e121db20d6. The signed pin was checked against the owner-approved release public-key fingerprint.

On Linux Node 24.23.0, the isolated compiled service and matching worker passed the synthetic fixture rehearsal for browser approval, native relocation, combined save and restore, character replay, and stale-head denial. The supervisor journal recorded all 19 worker launches as reaped. The retained result JSON has SHA-256 e026caa7d7d6a71b302600462482850ef8df21d88a5e26672622639470a9f558. An earlier attempt incorrectly supplied the pinned fixture as a generic story and stopped on the harness identity assertion; the reported pass used the fixture scenario.

This evidence covers that package and host configuration. PR #116 has a different service and worker identity, and its current head needs its own signed package and host qualification before deployment.
