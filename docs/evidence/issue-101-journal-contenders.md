# Issue #101: concurrent journal claimant rehearsal

On December 6, 2026, a dedicated external test driver at source revision
`3e3e9788ff50a2edf70cc5dee762b87c4723805b`, tree
`7278ce4e85d7f8c0105257133c687cc988c81d14`, was run against the separately
built fixed runtime from `9c560a4241953e450febcfc95743ff8c56c35769`. The
driver and runtime were **not** built together from that driver revision; the
driver was copied into a disposable image based on the coordinator's fixed
image `sha256:d2b13b5506d0b2fccbec6e613b97b0850f34e10e336d38a63e5a9d14e9bf95d8`.
The external driver's SHA-256 was
`8c6615b718517c47d78b3220a8d82cb7327f9b6383d2b75853ee27ae6e6dbe3f`, verified
both on disk and inside the derived image
`sha256:3b213419289c2d9cb7c35f8122c5efafb61d286dd0eb6a117290c0279c31a842`.
That image was created at `2026-12-06T06:17:10.159047549Z`; the run completed
before the receipt was recorded at `2026-12-06T01:18:03-05:00` local time.
The latter timestamp is a receipt time, not a measured run start.

The run used Linux Node 24.23.0 and reported the full compiled engine-tree
SHA-256 `459fceffc4a8f7bd2f532195e5047b15750a597e3603e4701bff83dd4ac8c610`,
matching the fixed image's independent receipt. It used a read-only,
network-disabled container with a temporary `/tmp`, host PID namespace for the
process-identity checks, dropped capabilities and no Docker socket or game
data. Its exact test command was:

```powershell
docker run --rm --pull never --name zirp-101-contender-run-8c6615b7 --label org.zirp.issue101=contender-run --network none --pid host --cpus 1 --memory 192m --memory-swap 192m --pids-limit 128 --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,nodev,noexec,size=32m --entrypoint /usr/local/bin/node sha256:3b213419289c2d9cb7c35f8122c5efafb61d286dd0eb6a117290c0279c31a842 --disable-warning=ExperimentalWarning /fixture/validation/issue-101-journal-contenders-smoke.mjs
```

The test created a synthetic journal intent in an owned child process and
terminated that owner. Two other live child processes reached a shared gate
before either attempted recovery. After the gate opened, exactly one of the two
claims succeeded; both responses arrived in 13 ms. The losing process could
not claim again, record a synthetic removal target, or finish the row while the
winner lived. After the winner was terminated, the parent process claimed the
row; the loser remained fenced, and the previous tokens could not record or
finish under the new claim. The new claimant recorded a synthetic identifier
and completed the journal row. The command exited zero in 1.19 seconds, and
the uniquely named staging and run containers were verified absent afterward.

The gate makes both contenders ready before release; it does not instrument
their exact SQLite transaction overlap. The target identifier was synthetic:
no worker container or persisted game turn was created. This supports
real-process journal admission and fencing for this local run, not worker
control, coordinator-result fencing, host capacity, actual client behavior, or
final-candidate release qualification.
