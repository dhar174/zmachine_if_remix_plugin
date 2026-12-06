# Issue #101: synthetic supervisor outcome rehearsal

On December 6, 2026 Eastern, the dedicated outcome drivers at source revision
`4cfaf76955a373530e13fb451e2b441f05ac32f7`, tree
`c7555f30f662194f31127e6d504f9369e60c6785`, completed the command below on a
Windows Node 24.13.0 host with Docker Engine 29.8.0 and a Linux amd64 cgroup-v2
daemon. The coordinators and workers ran Linux Node 24.23.0. This revision's
`engine/src` tree was `65039caa9c4af843dc6f41a2c652e08a5ffb2160`, identical
to `9f961546d7568dd6c3b834cf2e8e558811f4a261` and the previously tested
runtime. It predates the independent identification of the late-create journal
defect and does not test a correction for it.

```powershell
node validation/issue-101-build-outcome-smoke.mjs sha256:1d1debf5d73c0ab216eec04076ab9e7f628050a5d6972af9c93b94d3e3a967a6 sha256:0a27540204ee1365a4ccfe30f24482caa9f4022688dbdda11206d32853c729c6
```

The clean worker was
`sha256:1d1debf5d73c0ab216eec04076ab9e7f628050a5d6972af9c93b94d3e3a967a6`.
The clean coordinator was
`sha256:0a27540204ee1365a4ccfe30f24482caa9f4022688dbdda11206d32853c729c6`.
The test checked both images' complete compiled engine tree against the local
build, SHA-256 `de591aca1dfbee3528b785ca4a1649bc1e955725b267067cb1ca486b32de0e2e`,
and checked the clean reporter SHA-256
`96724dee7861d93416eb5eb47d508e4650cc79fd9bc23feb4b0d0b65ceef9395`.
The driver files had SHA-256
`012b45993abdbe2a5a8b793ac2686119bc1b86ac789c2ea70b15bf5b638b7b26`
(`issue-101-build-outcome-smoke.mjs`) and
`524db033408068c9e95f0ff81fa446ab7cab8f98f06a48562b9152e04444f6a3`
(`issue-101-supervisor-outcome-smoke.mjs`). The clean test coordinator, which
added only the latter driver, was
`sha256:4131d2ed8b9351e21fc03ef81c4a3e12fef193562fb0f435f556d4d78cb9b8a3`.

The harness derived three **test-only** worker images. For one owned fixture
input, the first reporter spawned a test program that drained standard input
and exited normally with code 137; the real reporter generated the exit frame.
The other two test reporters produced, respectively, no frame and a malformed
frame. Bootstrapping and clean retries used the original reporter behavior.
The injected child did not use the production worker's Node permission flags;
the container confinement and supervisor code followed the selected profile.
No release image was changed or selected.

| Injected case | Direct supervisor result | Turn failure and permitted follow-up | Test-only worker image | Modified reporter SHA-256 |
| --- | --- | --- | --- | --- |
| Normal child exit 137 | `complete`, code `137`, in 691 ms | `CAPABILITY_MISSING` / `none`; a fresh request committed and replayed | `sha256:2dc0643208df8a1dd55b2527b51ea9e96a9d9bb46a0c5605b9f93696b289a860` | `153b8e37e4406146eb6ec7acef4bfe728a63ccff9bc358547e0d289636332927` |
| Missing reporter frame | `unavailable`, in 623 ms | `ABORTED` / `same_request`; the identical request committed and replayed | `sha256:1f5b61767635354a4423171b45e2b69f3cccc4e7d556c2b0522be47cba76c2d2` | `04583df06a9cd8b979c77e18a26102c820a7762beb22cb9b6befc9a894613796` |
| Malformed reporter frame | `unavailable`, in 624 ms | `ABORTED` / `same_request`; the identical request committed and replayed | `sha256:3f834f68e14a869dc0d16671d09c8678c06a8fbef0f45b07299da76290c52fa6` | `20f22ad72fb3e8ba5e1f265026c4392c2013a8c6e0d848410edf87cd7f043604` |

The corresponding test-only coordinator images, in table order, were
`sha256:6e44a8487e93d96fda43a3bbd57cdc8155bea1f25a7a4002d2db6afe5d1f8e40`,
`sha256:37c5447248cc4986fa14fb1d8de2b05fdce97fa6eee2441dc3846e6f6d6d98ad`, and
`sha256:6efe03ef23b16452ed6656e68c265787849bc5a140d7645dd08cfb93c7b30abe`.
They differed from the clean test coordinator by the pinned test worker image.

For every case, the failing turn preserved the synthetic heads, complete
checkpoint rows and bodies, and events; its claim was cleared and no receipt
was published. After reopening SQLite under the clean worker image, the
appropriate follow-up committed exactly one new checkpoint and replayed the
same receipt after another reopen. Each direct probe had two confirmed reaped
journal entries. Each service journal had four confirmed reaped entries after
the fault and seven cumulative entries after the successful follow-up. The
cleanup checked the journaled worker identities, found no matching worker
requiring forced removal, and removed the uniquely labeled synthetic volumes.

These are local, controlled outcome injections using a redistributable seeded
fixture. They do not establish the cause of a real workload failure, the fixed
late-create crash window, simultaneous recovery contender fencing, deployment
capacity, actual client/device behavior, or release readiness. Exact-candidate
qualification, independent review and the existing release gates remain open.
