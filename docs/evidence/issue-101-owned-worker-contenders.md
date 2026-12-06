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

## Guarded direct-entry follow-up

At public base `810152127fb610c436c53f0913610145935779d9`, independent review
identified that the original driver's internal `owner` and `contender-*` modes
could be invoked directly against a fixed, pre-existing journal. The follow-up
driver at `91b2bed7d337cba738bacaa6621d2be83fcd3f77`, tree
`65e1f068f5e790323b5b76e5e8421d5c20292bd9`, changes only that validation
driver; `engine/src` remains `fe50080d923c909c3a5f1926ae89ca2d52ea85b9`.
The earlier result above remains pinned to its original driver and image.

The parent now creates a random scratch directory exclusively under `/tmp` and
an exclusive run marker. It checks the directory's owner, `0700` mode,
canonical path and filesystem identity, and reads the owned `0600` marker
without following a symbolic link. Before opening a journal or starting a
supervisor, an internal child must verify that marker, its distinct per-role
token, the live parent's PID, start time, boot and PID namespace, and the
expected scratch contents. It claims an owned, empty per-role marker with an
exclusive directory creation. Unexpected state or a repeated internal owner
is refused. The parent rechecks scratch ownership before recovery cleanup;
the existing worker identity and confinement checks still govern removal.
These checks scope a disposable rehearsal, rather than establish a security
boundary against another actor controlling the same host account.

The following no-Docker check passed on Windows Node 24.13.0:

```powershell
node --disable-warning=ExperimentalWarning validation/issue-101-worker-recovery-contenders-smoke.mjs --guard-check
```

It reported six rejected direct-mode attempts: each of the three internal
modes without a parent run and with a malformed run path. The same check
passed in an isolated Linux Node 24.23.0 container with no Docker socket. An
initial Windows invocation omitted the warning flag and failed its test
assertion because Node's SQLite experimental warning preceded the expected
refusal; the corrected command above passed without starting the rehearsal.

The exact guarded Linux driver SHA-256 was
`dbd4cf6793c603c364ece18b01e2f03fc0425e4708cb781af1784b8e37004e7c`;
it was checked on disk and inside disposable coordinator image
`sha256:dc11fadf084d5b4e8cbc62804700635e5d85b2a3543a236fc43ff4b0f7b0712b`,
derived from the fixed coordinator image above by adding that driver and a
test label. The full guarded rehearsal used:

```powershell
docker run --rm --pull never --name zirp-101-guard-run-dbd4cf67 --label org.zirp.issue101=guard-run --network none --pid host --cpus 1 --memory 192m --memory-swap 192m --pids-limit 128 --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m --mount type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock --entrypoint /usr/local/bin/node sha256:dc11fadf084d5b4e8cbc62804700635e5d85b2a3543a236fc43ff4b0f7b0712b --disable-warning=ExperimentalWarning /fixture/validation/issue-101-worker-recovery-contenders-smoke.mjs
```

Before creating a worker, the Linux run also rejected an incorrect token,
an indirect child with the wrong parent, contenders without the expected
journal, and an owner invocation against a pre-existing synthetic sentinel
journal; the sentinel bytes were unchanged. After startup, a repeated owner
invocation was rejected and the journal's SHA-256 was unchanged. The two
authorized recovery starters then repeated the owned-worker race: one won,
the loser was refused and fenced, the worker remained present through denial,
and normal winner recovery removed it. All three journal rows were confirmed
reaped. Gate release through both results and worker inspection took 329 ms;
the command exited zero in 7.17 seconds. The staging, direct-check and run
containers were absent afterward, as were labeled workers from the matching
fixed worker image. This follow-up does not change the evidence boundaries
described above.

The later driver `0affe215c1334a2043c1dbff64dd4e9ee94602bd`, tree
`432ca7521a00bd0232a4765947872ef505e12251`, adds live-parent rechecks after
the contender's start gate, before opening its journal or starting its
supervisor, and after the winning claimant's release gate. Its SHA-256 was
`e5422fce31b97ca7bee53806185af56a8acdded6d64a27a840c6f58c64634624`,
verified on disk and inside the derived test coordinator image
`sha256:46209e5b688d548a53365548ea3f07734917d58338e637be236db51d49b94c7f`.
The Windows no-Docker and Linux no-socket direct checks again rejected six
attempts each. The full synthetic rehearsal was rerun with that image:

```powershell
docker run --rm --pull never --name zirp-101-guard-run-e5422fce --label org.zirp.issue101=guard-run --network none --pid host --cpus 1 --memory 192m --memory-swap 192m --pids-limit 128 --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m --mount type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock --entrypoint /usr/local/bin/node sha256:46209e5b688d548a53365548ea3f07734917d58338e637be236db51d49b94c7f --disable-warning=ExperimentalWarning /fixture/validation/issue-101-worker-recovery-contenders-smoke.mjs
```

It again refused the wrong-token, wrong-parent, pre-existing-journal and
repeated-owner cases, then completed the same one-winner, fenced-loser and
confirmed-worker-cleanup assertions with three reaped rows. Gate release
through follow-up inspection took 327 ms; the command exited zero in 6.64
seconds. Its named staging, direct-check and run containers were absent, as
were matching labeled workers. The successful run exercised a live parent;
it did not inject parent death after either gate.

## Post-gate scratch binding follow-up

At public base `b05371200b388ff7e8a2208e877c22b16b8a9593`, review identified
that the prior post-gate checks revalidated the parent process but did not
recheck the scratch path and markers. The validation-only follow-up at
`cba3dfd2c2849d717e18a38959d3f54ac6f64e59`, tree
`1f094d253f65a46828765834151d80e687772384`, keeps `engine/src` at
`fe50080d923c909c3a5f1926ae89ca2d52ea85b9`. Initial child authorization now
captures the scratch directory's device and inode, the no-follow run marker's
bytes and identity, the role token digest, and the consumed ticket's device
and inode. A reusable read-only check verifies these bindings, marker and
directory ownership and modes, ticket emptiness, and the live parent identity
after each gate and before the child's supervisor or journal operations. It
does not issue a second ticket. The parent also checks its original marker
identity before its journal observations and cleanup.

The driver's SHA-256 was
`4ec9e5368b5bacd47c09acfeb5028205ab303b98e3e7af1d895cb1ecad1de4e2`,
verified on disk and in disposable coordinator image
`sha256:fd079eba76701b1eb9cdf511d776aae56a5a114e39f661600054621a7a28bd09`,
derived from the fixed coordinator image by adding the driver and a test
label. Windows Node 24.13.0 and a Linux Node 24.23.0 container without a
Docker socket each repeated the six direct-mode refusals.

The following Linux check used no Docker socket or host data mount. A Node
test parent launched the check as its same-container child so the existing
parent-identity check could read that child's actual parent:

```powershell
docker run --rm --pull never --name zirp-101-binding-negative-4ec9e536b --label org.zirp.issue101=binding-negative --network none --pid host --cpus 1 --memory 192m --memory-swap 192m --pids-limit 128 --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m --entrypoint /usr/local/bin/node sha256:fd079eba76701b1eb9cdf511d776aae56a5a114e39f661600054621a7a28bd09 --disable-warning=ExperimentalWarning --eval 'const r=require("node:child_process").spawnSync(process.execPath,["--disable-warning=ExperimentalWarning","/fixture/validation/issue-101-worker-recovery-contenders-smoke.mjs","--binding-check"],{stdio:"inherit"});if(r.error){process.stderr.write(String(r.error));process.exit(1)}process.exit(r.status??1)'
```

Within its exclusively created temporary fixture, the check signaled a test
gate and verified rejection of a wrong token, an identical-content replacement
run marker, a replacement consumed ticket, and a replacement scratch
directory. It verified the original binding again after each restoration and
removed the synthetic scratch without starting Docker or creating a journal.
The first no-socket invocation launched the check as the container's top
process and failed before journal or worker creation because it could not read
its host parent's PID namespace link after capabilities were dropped. The
same-container parent command above passed; the failed container's temporary
filesystem was discarded.

The real owned-worker rehearsal then ran with the same derived image:

```powershell
docker run --rm --pull never --name zirp-101-binding-run-4ec9e536 --label org.zirp.issue101=binding-run --network none --pid host --cpus 1 --memory 192m --memory-swap 192m --pids-limit 128 --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m --mount type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock --entrypoint /usr/local/bin/node sha256:fd079eba76701b1eb9cdf511d776aae56a5a114e39f661600054621a7a28bd09 --disable-warning=ExperimentalWarning /fixture/validation/issue-101-worker-recovery-contenders-smoke.mjs
```

It again rejected the wrong-token,
wrong-parent, pre-existing-journal and repeated-owner cases. Two contenders
produced one winner; the loser was fenced, the exact owned worker remained
present through denial and was removed by normal winner recovery, and all
three journal rows were confirmed reaped. Gate release through worker
inspection took 352 ms; the command exited zero in 7.03 seconds. The stage,
direct-check, both negative-check and run containers were absent afterward,
as were matching labeled workers. The synthetic replacement check exercises
the shared post-gate validation function; it does not simulate an adversary
controlling the same host account or a real story.

## Owned journal binding follow-up

At source base `b1ca805e496787b19931e5f092e868afc8801210`, review identified
that the scratch directory and marker checks did not bind contenders or
parent cleanup to the original SQLite journal file. The validation-only
follow-up at `fc0024530bff95393fc888a04b03795e75790a08`, tree
`7d362c94df6680b544637d91eb825d0e470aaf73`, leaves `engine/src` at
`fe50080d923c909c3a5f1926ae89ca2d52ea85b9`.

The owner first verifies that the journal is absent, creates an empty `0600`
file exclusively without following a symbolic link, and reports its device,
inode, owner, mode and link count to the parent. The parent verifies and pins
that identity before allowing supervisor startup. Each contender receives
the pinned identity and checks the same regular, owned, single-link file at
authorization and at subsequent gate and journal-control checks. Parent
recovery and cleanup also verify the pinned file and refuse to follow an
unbound or replaced journal. This is a bounded test harness using a trusted
parent and isolated temporary filesystem. It checks pathname identity at the
gates and before invoking startup; it does not defend against a concurrent
same-account replacement inside production supervisor startup's asynchronous
preflight and journal-open interval.

The driver SHA-256 was
`e7bb5cea1550e94c9b7aa66ee30525e4200553f23594c65e56d45ed14f3d06ea`,
verified on disk and inside disposable coordinator image
`sha256:2f9cf7bafee9809703b291228790eecc2230312e578fbb355251a109a1eeeac5`,
derived from the fixed coordinator image by adding the driver and a test
label. Windows Node 24.13.0 and a Linux Node 24.23.0 container without a
Docker socket each repeated the six direct-mode refusals.

The no-socket synthetic binding check ran as a same-container child:

```powershell
docker run --rm --pull never --name zirp-101-journal-negative-e7bb5cea --label org.zirp.issue101=journal-negative --network none --pid host --cpus 1 --memory 192m --memory-swap 192m --pids-limit 128 --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m --entrypoint /usr/local/bin/node sha256:2f9cf7bafee9809703b291228790eecc2230312e578fbb355251a109a1eeeac5 --disable-warning=ExperimentalWarning --eval 'const r=require("node:child_process").spawnSync(process.execPath,["--disable-warning=ExperimentalWarning","/fixture/validation/issue-101-worker-recovery-contenders-smoke.mjs","--binding-check"],{stdio:"inherit"});if(r.error){process.stderr.write(String(r.error));process.exit(1)}process.exit(r.status??1)'
```

After checking the existing token, marker, ticket and directory cases, it
created two owned SQLite fixtures with different `user_version` values. It
temporarily replaced the original journal pathname with the second file in
the same scratch directory. Post-gate child revalidation, contender
authorization and the shared parent journal-identity check all rejected the
replacement; both fixture values remained unchanged. The original file was
restored and the synthetic files and scratch were removed. This checks the
parent's identity-check function directly; it does not force cleanup of an
actual worker while a replacement journal is present.

The owned-worker rehearsal then used the same derived image:

```powershell
docker run --rm --pull never --name zirp-101-journal-run-e7bb5cea --label org.zirp.issue101=journal-run --network none --pid host --cpus 1 --memory 192m --memory-swap 192m --pids-limit 128 --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m --mount type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock --entrypoint /usr/local/bin/node sha256:2f9cf7bafee9809703b291228790eecc2230312e578fbb355251a109a1eeeac5 --disable-warning=ExperimentalWarning /fixture/validation/issue-101-worker-recovery-contenders-smoke.mjs
```

It rejected the prior direct-entry negatives, then observed one winning
recovery claimant and one fenced loser; the verified owned worker remained
present through denial and was removed by normal winner recovery. Three
journal rows were confirmed reaped. Gate release through worker inspection
took 354 ms, and the command exited zero in 6.77 seconds. Staging, no-socket
negative, direct-check and run containers were absent afterward, as were
matching labeled workers. Earlier receipts retain their original pins.
