# Issue #101: owned-worker recovery contention

On December 6, 2026 Eastern, the dedicated test driver at
`7d608e4b9d38f4af8f893cc76330564f604952b8`, tree
`ee798ac3ad8b0ffb82842991bf8ab606949a3a98`, exercised two recovery starters
against a worker created from the redistributable seeded fixture. Its runtime
source tree was `fe50080d923c909c3a5f1926ae89ca2d52ea85b9`, the same as the
published `34978e15ff2858b2a3206a87846d5d7dbd571bc8` and the separately
tested fix `9c560a4241953e450febcfc95743ff8c56c35769`.

The coordinator image containing that fixed compiled runtime was
`sha256:d2b13b5506d0b2fccbec6e613b97b0850f34e10e336d38a63e5a9d14e9bf95d8`;
its pinned worker was
`sha256:f7b5c2ad4348fd3013c53ab29b4c4850ea6259a98d8a16d3e45799a8417d4a7d`.
The compiled tree was previously checked against source at `34978e15`, SHA-256
`459fceffc4a8f7bd2f532195e5047b15750a597e3603e4701bff83dd4ac8c610`.
A disposable coordinator image
`sha256:b0fce9e8f8345297d8260f83351540891013d82e52aabef4c231b73164d05864`
added only the dedicated driver and a test label to that coordinator. The
driver's SHA-256 was
`4c0d7bf5c53554320c2a81aed76438b6249e5b60843d286437068e9f9ce4a7fa`,
verified both on disk and inside the disposable image.

The exact Linux Node 24.23.0 test command was:

```powershell
docker run --rm --pull never --name zirp-101-recover-run-4c0d7bf5 --label org.zirp.issue101=recover-run --network none --pid host --cpus 1 --memory 192m --memory-swap 192m --pids-limit 128 --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m --mount type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock --entrypoint /usr/local/bin/node sha256:b0fce9e8f8345297d8260f83351540891013d82e52aabef4c231b73164d05864 --disable-warning=ExperimentalWarning /fixture/validation/issue-101-worker-recovery-contenders-smoke.mjs
```

The temporary coordinator used an isolated `/tmp` journal, a Docker socket
and the host PID namespace for process-identity checks. It created an owned
worker and paused the fixture coordinator after container creation and before
the journal recorded the ID. The harness verified the container's exact ID,
image, labels, name and confinement, then terminated that coordinator. Two
other live recovery processes reached a gate before being released together.

One process acquired the recovery claim and paused before recording the worker
ID. With the claimant's own process identity, a wrong token could neither
record the target nor finish the journal row. The other process was refused
startup and could neither claim, record nor finish with its test token; record
and finish also failed for that process with the active claimant's token. The
exact worker was still present and matched the confinement check after the
denial. From gate release through both responses and that follow-up inspection
took 324 ms. Once released, the winner's normal supervisor recovery recorded
and removed the worker; all three journal rows were confirmed reaped. The
command exited zero in 4.54 seconds. The uniquely named stage and run
containers were absent afterward, and a check found no remaining labeled
workers from the fixed worker image.

The first attempt, at driver revision
`a2a352e3423ffe705a17959674d25097dcba5e06`, failed in the test harness: its
pause hook intercepted the loser's wrong-token check and asserted that token
was the winner's. The harness force-removed its owned worker during failure
cleanup; the stage, run and matching worker were verified absent. Revision
`7d608e4` restored the real journal method before the loser's negative checks
and is the successful observation above. The first result is not a product
failure or a passing contention test.

This bounded rehearsal supports the observed journal and owned-worker
recovery boundaries. It does not instrument exact SQLite transaction overlap
or every Docker command a contender may have attempted. Separate deterministic
[protocol tests](../../engine/tests/native-supervisor-protocol.test.ts) assert
one-shot frame presentation and reject a mismatched lease, payload digest, or
claim digest; a [turn-service test](../../engine/tests/turn-service.test.ts)
asserts that a replacement coordinator fences an older staged publication.
Those fixture tests exercise different boundaries. This worker-recovery race
does not exercise a late worker result through coordinator publication, real
stories, deployment capacity, actual clients, or a release candidate.
