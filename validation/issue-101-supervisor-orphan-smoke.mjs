// Kill an owned coordinator at a widened journal boundary, then exercise real supervisor recovery.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { writeSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { DockerWorkerSupervisor } from "../engine/dist/native/supervisor-docker.js";
import { SupervisorJournal } from "../engine/dist/native/supervisor-journal.js";
import { payloadDigest } from "../engine/dist/native/supervisor-protocol.js";

const mode = process.argv[2];
const fault = mode === "child" ? process.argv[3] : mode;
assert.ok(fault === "before-attach" || fault === "before-finish" || fault === "recovery-confinement");
const beforeAttachment = fault !== "before-finish";
const path = "/tmp/zirp-101-orphan-" + fault + ".sqlite";
const payload = Buffer.from(JSON.stringify({ request: { kind: "bootstrap" } }));
const claim = payloadDigest(Buffer.from("orphan-test-claim"));

if (mode === "child") {
  const supervisor = await DockerWorkerSupervisor.start(path);
  if (beforeAttachment) {
    const original = SupervisorJournal.prototype.attach;
    SupervisorJournal.prototype.attach = function (lease, container) {
      writeSync(1, JSON.stringify({ kind: "window", lease, container }) + "\n");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
      return original.call(this, lease, container);
    };
  } else {
    const original = SupervisorJournal.prototype.finish;
    SupervisorJournal.prototype.finish = function (lease, token) {
      const row = this.get(lease);
      if (!token && row?.state === "removing") {
        writeSync(1, JSON.stringify({ kind: "window", lease, container: row.container }) + "\n");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
      }
      return original.call(this, lease, token);
    };
  }
  process.stdout.write(JSON.stringify({ kind: "ready" }) + "\n");
  await once(process.stdin, "data", { signal: AbortSignal.timeout(10_000) });
  await supervisor.execute(payload, claim, AbortSignal.timeout(30_000));
  throw new Error("The test did not interrupt the selected window.");
} else {
  const docker = (...args) => {
    const result = spawnSync("/usr/bin/docker", ["--config", "/nonexistent/zirp-docker-config",
      "--host", "unix:///var/run/docker.sock", ...args], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 3_000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    return result.stdout.trim();
  };
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", fileURLToPath(import.meta.url), "child", fault],
    { stdio: ["pipe", "pipe", "pipe"], env: {} });
  let closed = false;
  child.once("close", () => { closed = true; });
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (part) => { errors += part; });
  const lines = createInterface({ input: child.stdout });
  let journal;
  try {
    const [ready] = await once(lines, "line", { signal: AbortSignal.timeout(10_000) });
    assert.equal(JSON.parse(ready).kind, "ready");
    const reached = once(lines, "line", { signal: AbortSignal.timeout(10_000) });
    child.stdin.write("go\n");
    const [message] = await reached;
    const window = JSON.parse(message);
    assert.equal(window.kind, "window");
    assert.match(window.lease, /^[a-f0-9]{32}$/u);
    assert.match(window.container, /^[a-f0-9]{64}$/u);
    journal = new SupervisorJournal(path);
    const before = journal.get(window.lease);
    assert.ok(before);
    const listed = () => docker("ps", "-a", "--no-trunc", "--filter", "id=" + window.container, "--format", "{{.ID}}");
    if (beforeAttachment) {
      assert.equal(before.state, "intent");
      assert.equal(before.container, null);
      assert.equal(before.confirmed, 0);
      assert.equal(listed(), window.container);
      const inspected = JSON.parse(docker("inspect", window.container));
      assert.equal(inspected.length, 1);
      assert.equal(inspected[0].Id, window.container);
      assert.equal(inspected[0].Image, before.image);
      assert.equal(inspected[0].Name, "/zirp-native-" + window.lease);
      assert.equal(inspected[0].Config.Labels["org.zirp.role"], "native-worker-v1");
      assert.equal(inspected[0].Config.Labels["org.zirp.lease"], window.lease);
    } else {
      assert.equal(before.state, "removing");
      assert.equal(before.container, window.container);
      assert.equal(listed(), "");
    }
    const exited = once(child, "close", { signal: AbortSignal.timeout(5_000) });
    assert.equal(child.kill("SIGKILL"), true);
    const [code, signal] = await exited;
    assert.equal(code, null);
    assert.equal(signal, "SIGKILL");
    assert.equal(errors, "");
    if (fault === "recovery-confinement") {
      try {
        assert.equal(docker("container", "update", "--pids-limit", "63", window.container), window.container);
        const [changed] = JSON.parse(docker("inspect", window.container));
        assert.equal(changed.HostConfig.PidsLimit, 63);
        await assert.rejects(DockerWorkerSupervisor.start(path), /identity or confinement differs/u);
        assert.equal(listed(), window.container);
        assert.equal(journal.get(window.lease)?.state, "removing");
        assert.equal(journal.get(window.lease)?.confirmed, 0);
      } finally {
        if (listed() === window.container) assert.equal(docker("rm", "--force", window.container), window.container);
        assert.equal(listed(), "");
      }
      process.stdout.write(JSON.stringify({ fault, observed_window: true, prior_process_exited: true,
        supervisor_refused_control: true, synthetic_fixture_cleanup: true }) + "\n");
    } else {
      const replacement = await DockerWorkerSupervisor.start(path);
      assert.equal(listed(), "");
      const reaped = journal.get(window.lease);
      assert.equal(reaped?.state, "reaped");
      assert.equal(reaped?.container, window.container);
      assert.equal(reaped?.confirmed, 1);
      await replacement.recover(false);
      assert.equal(listed(), "");
      assert.deepEqual(journal.get(window.lease), reaped);
      process.stdout.write(JSON.stringify({ fault, observed_window: true, prior_process_exited: true,
        replacement_cleaned: true, creation_confirmed: true, cleanup_replayed: true }) + "\n");
    }
  } finally {
    journal?.close();
    if (!closed) child.kill("SIGKILL");
  }
}
