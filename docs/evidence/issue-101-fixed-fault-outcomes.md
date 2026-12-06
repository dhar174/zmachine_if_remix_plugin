# Issue #101: fixed-runtime synthetic fault outcomes

On December 6, 2026 Eastern, the existing bounded fault rehearsals were rerun
from the clean, publicly published source revision
`34978e15ff2858b2a3206a87846d5d7dbd571bc8`, tree
`1a311492a31e4de4a477ac6eb6dde8914d0fb63b`. Its `engine/src` tree was
`fe50080d923c909c3a5f1926ae89ca2d52ea85b9`, identical to the separately
tested journal fix `9c560a4241953e450febcfc95743ff8c56c35769`. The local
checkout and public feature branch both pointed to `34978e15` before testing.
These are new observations; the older resource and outcome receipts retain
their original revision and image pins.

The Windows host used Node 24.13.0 and Docker Engine 29.8.0 with a Linux amd64
cgroup-v2 daemon. The coordinator and workers used Linux Node 24.23.0. A local
`npm run build` completed, and each rehearsal checked both supplied images'
complete compiled engine tree against the local build: SHA-256
`459fceffc4a8f7bd2f532195e5047b15750a597e3603e4701bff83dd4ac8c610`. The
clean reporter SHA-256 was
`96724dee7861d93416eb5eb47d508e4650cc79fd9bc23feb4b0d0b65ceef9395`.
The commands, executed sequentially, were:

```powershell
node validation/issue-101-build-resource-smoke.mjs sha256:f7b5c2ad4348fd3013c53ab29b4c4850ea6259a98d8a16d3e45799a8417d4a7d sha256:d2b13b5506d0b2fccbec6e613b97b0850f34e10e336d38a63e5a9d14e9bf95d8
node validation/issue-101-build-outcome-smoke.mjs sha256:f7b5c2ad4348fd3013c53ab29b4c4850ea6259a98d8a16d3e45799a8417d4a7d sha256:d2b13b5506d0b2fccbec6e613b97b0850f34e10e336d38a63e5a9d14e9bf95d8
```

The resource builder and coordinator-driver SHA-256 values were respectively
`d42fbeee7a19e183790ce73beeea64c49ba0d5e78abe7e1c10f0e75054a4682d2` and
`7fd3f837e955d8453e06e2514e0a35262be780a24581084c1505442acfc40fab`.
The outcome builder and coordinator-driver SHA-256 values were respectively
`012b45993abdbe2a5a8b793ac2686119bc1b86ac789c2ea70b15bf5b638b7b26` and
`524db033408068c9e95f0ff81fa446ab7cab8f98f06a48562b9152e04444f6a3`.
Their clean test coordinators, which added only the respective driver, were
`sha256:59509b3ecbc69c113a770c128da435c5a3616bdb9fcdfb2e59ac0ad087e0a47e`
and `sha256:0aa69bd8d1a27be5e1a823b2ae3a541d6951fea0399a4f88e7b047d9a0612596`.

## Resource cases

| Synthetic load | Direct supervisor result | Test-only worker image | Test reporter SHA-256 |
| --- | --- | --- | --- |
| CPU, finite eight-second wall-time ceiling | `SIGKILL`, 2,002,428 cgroup CPU microseconds, 2,637 ms | `sha256:600757e58030c79057dbf4a6fc94563fee5b5da15362f27db847cd2c4fa63760` | `60940bfbe63ccdc0c4cbcf8b02136fea3b46923b7b026d091b95f46b1048f291` |
| Memory, at most 80 filled 4 MiB buffers | `resource_oom`, one recorded OOM kill, 224,856 CPU microseconds, 892 ms | `sha256:feece64738a3bab14e2487267fd27752e2f7b701208d0b49772993c63b6ee46e` | `b2fe8724ced4b8f2fa9b74c990adc1a17bbc7ebf4735db877b9916e33d396d41` |

Their test-only coordinators were
`sha256:59da0cc5cc9016854a4ca84b5cbbcb2da973e9c2406d8a07b559d65158b3f55a`
and `sha256:4aa4ce3e4e0e64cb7fd6e9971a3dffcd4bb15fccdb962352f341b01aa57bcb0d`.
Each fault produced a service `ABORTED` / `same_request` response and left the
synthetic heads, checkpoint identities/digests/publication and claim fields,
and events unchanged. The request remained uncancelled and staged, with no
claim or receipt. A coordinator using the clean worker committed the identical
request and replayed its exact receipt after SQLite reopened. The CPU cgroup
figure includes the reporting parent; the configured child limit was two CPU
seconds, but the source of `SIGKILL` was
not independently instrumented. The OOM classification came from the cgroup
kill counter. The injected children did not use the production worker's Node
permission flags; the container bounds and clean retry used the selected
profile. The script completed with no forced worker cleanup required and
removed the uniquely labeled synthetic volumes.

## Child and reporter outcomes

| Injection | Direct supervisor result | Service response and follow-up | Test-only worker image | Test reporter SHA-256 |
| --- | --- | --- | --- | --- |
| Normal child exit 137 | `complete`, code `137`, 658 ms | `CAPABILITY_MISSING` / `none`; fresh request committed and replayed | `sha256:22f7ea3a9e23b954a93ebab8b8ff2d98d0103903b0836be604e737d5121908d5` | `153b8e37e4406146eb6ec7acef4bfe728a63ccff9bc358547e0d289636332927` |
| Missing frame | `unavailable`, 792 ms | `ABORTED` / `same_request`; identical retry committed and replayed | `sha256:20abf382efcdbe56dcb99d4caa041c21c748f18910f6399560ee0cde602baf37` | `04583df06a9cd8b979c77e18a26102c820a7762beb22cb9b6befc9a894613796` |
| Malformed frame | `unavailable`, 642 ms | `ABORTED` / `same_request`; identical retry committed and replayed | `sha256:c0b299af5de3915f0218c9e9b4dc3d888a9415c9feaec494b4d706edeb7d6906` | `20f22ad72fb3e8ba5e1f265026c4392c2013a8c6e0d848410edf87cd7f043604` |

The corresponding test-only coordinators, in table order, were
`sha256:3be7f2e132f06892a2d98b0e5813cababf26ba988a39b0ae290c84372b69695a`,
`sha256:0a276dbe16f1a2ed0cff884127cfcbe6870b6a89d8eea84c7740bac48d581b91`, and
`sha256:0e96d88cab784a99777fefa4132306880b167c1b75073eacecce7bd51d2414e1`.
For each fault, full synthetic checkpoint rows and bodies, heads, and events
were unchanged; no receipt was published and the request claim cleared. Each
direct probe had two confirmed reaped journal entries; each service journal
had four after the fault and seven cumulative entries after the clean-image
follow-up. Journaled worker identities were checked, no matching worker needed
forced removal, and the synthetic volumes were removed. The normal-exit test
child drained its input before exit and did not use the production Node
permission flags; the missing and malformed frames came from test-only
reporters.

These controlled injections do not establish that a real story exhausts a
resource limit or identify the cause of a real workload failure. They do not
qualify host capacity, actual client/device behavior, independent review, or a
release. Separate candidate-wide and release gates remain open.
