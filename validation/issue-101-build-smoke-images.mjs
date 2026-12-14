// Rehearsal only: assemble explicitly named public files into disposable local images.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createSmokePhaseTracker } from "./issue-101-smoke-phase.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const engine = join(root, "engine");
const dockerBinary = realpathSync(process.argv[2] ?? "");
const base = "sha256:6bf06de8117fff9f34ff54aa84eac04906fef1af102cf31f1f685697afca887d";
const nonce = randomBytes(8).toString("hex");
const workerStage = "zirp-101-worker-stage-" + nonce;
const coordinatorStage = "zirp-101-coordinator-stage-" + nonce;
const runName = "zirp-101-service-smoke-" + nonce;
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function command(program, args, options = {}) {
  const result = spawnSync(program, args, { cwd: root, encoding: "utf8", maxBuffer: 4 * 1024 * 1024,
    timeout: 60_000, windowsHide: true, ...options });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${program} ${args[0]}: ${result.stderr}`);
  assert.equal(result.stderr, "", `${program} ${args[0]} wrote diagnostics`);
  return result.stdout.trim();
}
const docker = (...args) => command("docker", args);
const git = (...args) => command("git", args);
assert.equal(git("status", "--porcelain", "--untracked-files=normal"), "", "Commit the exact rehearsal source first.");
const revision = git("rev-parse", "HEAD");
const tree = git("rev-parse", "HEAD^{tree}");
assert.match(revision, /^[a-f0-9]{40}$/u);
assert.equal(docker("image", "inspect", "--format", "{{.Id}} {{.Os}} {{.Architecture}}", base), base + " linux amd64");
command(process.execPath, [join(engine, "node_modules/typescript/bin/tsc"), "-p", join(engine, "tsconfig.build.json")]);
command(process.execPath, [join(engine, "src/mcp/ui/build-picker.mjs")], { cwd: engine });
const sources = git("ls-files", "-z", "--", "engine/src").split("\0").filter((name) => name.endsWith(".ts"));
const expected = new Set(sources.flatMap((name) => {
  if (name === "engine/src/mcp/ui/z5-picker.ts") return ["mcp/ui/z5-picker.bundle.js"];
  const stem = name.slice("engine/src/".length, -3);
  return [stem + ".js", stem + ".d.ts"];
}));
const actual = [];
const findEmitted = (directory) => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    assert.equal(entry.isSymbolicLink(), false);
    const file = join(directory, entry.name);
    if (entry.isDirectory()) findEmitted(file);
    else if (entry.isFile()) actual.push(relative(join(engine, "dist"), file).split(sep).join("/"));
    else throw new Error("Unexpected compiled output entry.");
  }
};
findEmitted(join(engine, "dist"));
assert.deepEqual(actual.sort(), [...expected].sort(), "Compiled output contains a stale or unexpected file.");
assert.equal(git("ls-files", "--others", "--ignored", "--exclude-standard", "--", "experiments/vm-checkpoint/lib",
  "experiments/vm-io/vendor/ifvms/src"), "", "A staged runtime directory contains ignored files.");
const adapter = command(process.execPath, ["--input-type=module", "-e",
  "import('./dist/native/checkpoint.js').then(m=>console.log(m.nativeIdentity().adapter_build))"], { cwd: engine });
assert.match(adapter, /^[a-f0-9]{64}$/u);

function treeDigest(path) {
  const entries = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = join(directory, entry.name);
      assert.equal(entry.isSymbolicLink(), false);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) entries.push([relative(path, file).split(sep).join("/"), sha(readFileSync(file))]);
      else throw new Error("Unexpected dependency entry.");
    }
  };
  visit(path);
  return sha(Buffer.from(JSON.stringify(entries)));
}
const zod = join(engine, "node_modules/zod");
assert.equal(JSON.parse(readFileSync(join(zod, "package.json"), "utf8")).version, "4.6.7");
const dependencyDigest = treeDigest(zod);
const compiledDigest = treeDigest(join(engine, "dist"));
const dockerDigest = sha(readFileSync(dockerBinary));
const cache = join(engine, "node_modules/.cache");
mkdirSync(cache, { recursive: true });
const temporary = mkdtempSync(join(cache, "zirp-101-smoke-"));
assert.ok(realpathSync(cache).startsWith(realpathSync(root) + sep));
assert.ok(realpathSync(temporary).startsWith(realpathSync(cache) + sep));
let workerImage, coordinatorImage;
let before = new Set();
let receipt;
let failure;
const phases = createSmokePhaseTracker();
const cleanupNamed = (name, label, expectedImage) => {
  const ids = docker("ps", "-a", "--no-trunc", "--filter", "name=^/" + name + "$", "--format", "{{.ID}}").split("\n").filter(Boolean);
  assert.ok(ids.length <= 1);
  for (const id of ids) {
    assert.match(id, /^[a-f0-9]{64}$/u);
    const inspected = JSON.parse(docker("inspect", id));
    assert.equal(inspected.length, 1);
    assert.equal(inspected[0].Id, id);
    assert.equal(inspected[0].Name, "/" + name);
    assert.equal(inspected[0].Config.Labels["org.zirp.issue101"], label);
    if (expectedImage) assert.equal(inspected[0].Image, expectedImage);
    assert.equal(docker("rm", "--force", id), id);
  }
  assert.equal(docker("ps", "-a", "--no-trunc", "--filter", "name=^/" + name + "$", "--format", "{{.ID}}"), "");
};
try {
  before = new Set(docker("ps", "-a", "--no-trunc", "--filter", "label=org.zirp.role=native-worker-v1", "--format", "{{.ID}}").split("\n").filter(Boolean));
  docker("create", "--pull", "never", "--network", "none", "--name", workerStage, "--label", "org.zirp.issue101=worker-stage",
    "--entrypoint", "/bin/mkdir", base, "-p", "/fixture/engine/node_modules", "/fixture/experiments/vm-checkpoint",
    "/fixture/experiments/vm-io/adapters", "/fixture/experiments/vm-io/vendor/ifvms", "/fixture/tests/fixtures/zmachine");
  docker("start", "--attach", workerStage);
  for (const [source, destination] of [
    ["engine/dist", "/fixture/engine/"], ["engine/package.json", "/fixture/engine/"], ["engine/node_modules/zod", "/fixture/engine/node_modules/"],
    ["experiments/vm-checkpoint/lib", "/fixture/experiments/vm-checkpoint/"],
    ["experiments/vm-io/adapters/ifvms-adapter.js", "/fixture/experiments/vm-io/adapters/"],
    ["experiments/vm-io/glksim.js", "/fixture/experiments/vm-io/"],
    ["experiments/vm-io/vendor/ifvms/src", "/fixture/experiments/vm-io/vendor/ifvms/"],
    ["tests/fixtures/zmachine/fixture.z5", "/fixture/tests/fixtures/zmachine/"],
  ]) docker("cp", source, workerStage + ":" + destination);
  workerImage = docker("commit", "--change", "LABEL org.zirp.issue101=worker-smoke", workerStage);
  assert.match(workerImage, /^sha256:[a-f0-9]{64}$/u);
  docker("rm", workerStage);

  const pin = JSON.stringify({ version: 1, image: workerImage, adapter_build: adapter });
  const pinPath = join(temporary, "native-worker-image.json");
  writeFileSync(pinPath, pin);
  assert.equal(readFileSync(pinPath, "utf8"), pin);
  const validation = join(temporary, "validation");
  mkdirSync(validation);
  for (const name of ["issue-101-supervised-service-smoke.mjs", "issue-101-supervised-cancel-smoke.mjs", "issue-101-supervised-kill-smoke.mjs",
    "issue-101-supervisor-capacity-smoke.mjs", "issue-101-journal-process-smoke.mjs", "issue-101-supervisor-orphan-smoke.mjs",
    "issue-101-supervisor-concurrency-smoke.mjs", "issue-101-smoke-phase.mjs"]) {
    const script = join(root, "validation", name);
    const copied = join(validation, name);
    copyFileSync(script, copied);
    assert.equal(sha(readFileSync(copied)), sha(readFileSync(script)));
  }
  docker("create", "--pull", "never", "--network", "none", "--name", coordinatorStage,
    "--label", "org.zirp.issue101=coordinator-stage", "--entrypoint", "/bin/chmod", workerImage, "+x", "/usr/bin/docker");
  docker("cp", dockerBinary, coordinatorStage + ":/usr/bin/docker");
  docker("cp", pinPath, coordinatorStage + ":/fixture/engine/native-worker-image.json");
  docker("cp", validation, coordinatorStage + ":/fixture/");
  docker("start", "--attach", coordinatorStage);
  coordinatorImage = docker("commit", "--change", "LABEL org.zirp.issue101=coordinator-smoke", coordinatorStage);
  assert.match(coordinatorImage, /^sha256:[a-f0-9]{64}$/u);
  docker("rm", coordinatorStage);
  const run = (suffix, script, ...extra) => phases.run(suffix.slice(1), () => JSON.parse(docker("run", "--rm", "--pull", "never", "--name", runName + suffix,
    "--label", "org.zirp.issue101=service-smoke", "--network", "none", "--pid", "host", "--cpus", "1", "--memory", "192m",
    "--memory-swap", "192m", "--pids-limit", "128", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=64m", "--mount", "type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock",
    "--entrypoint", "/usr/local/bin/node", coordinatorImage, "--disable-warning=ExperimentalWarning", "/fixture/validation/" + script, ...extra)));
  const result = await run("-normal", "issue-101-supervised-service-smoke.mjs");
  const cancellation = await run("-cancel", "issue-101-supervised-cancel-smoke.mjs");
  const workerKill = await run("-kill", "issue-101-supervised-kill-smoke.mjs");
  const workerTimeout = await run("-timeout", "issue-101-supervised-kill-smoke.mjs", "timeout");
  const admission = await run("-capacity", "issue-101-supervisor-capacity-smoke.mjs");
  const processFence = await run("-process", "issue-101-journal-process-smoke.mjs");
  const orphanBeforeId = await run("-orphan-attach", "issue-101-supervisor-orphan-smoke.mjs", "before-attach");
  const orphanAfterRemoval = await run("-orphan-finish", "issue-101-supervisor-orphan-smoke.mjs", "before-finish");
  const recoveryConfinement = await run("-orphan-confinement", "issue-101-supervisor-orphan-smoke.mjs", "recovery-confinement");
  const concurrency = await run("-concurrent", "issue-101-supervisor-concurrency-smoke.mjs");
  const after = docker("ps", "-a", "--no-trunc", "--filter", "label=org.zirp.role=native-worker-v1", "--format", "{{.ID}}").split("\n").filter(Boolean);
  assert.deepEqual(after.filter((id) => !before.has(id)), [], "A test worker remained after the rehearsal.");
  assert.equal(git("status", "--porcelain", "--untracked-files=normal"), "", "Rehearsal source changed during the run.");
  receipt = { source_revision: revision, source_tree: tree, base_image: base, worker_image: workerImage,
    coordinator_image: coordinatorImage, adapter_build: adapter, compiled_tree_sha256: compiledDigest, zod_tree_sha256: dependencyDigest,
    docker_cli_sha256: dockerDigest, smoke: result, cancellation, worker_kill: workerKill, worker_timeout: workerTimeout, admission,
    process_fence: processFence, orphan_before_id: orphanBeforeId, orphan_after_removal: orphanAfterRemoval,
    recovery_confinement: recoveryConfinement, concurrency,
    worker_cleanup: "verified" };
} catch (error) {
  failure = error;
} finally {
  const cleanupErrors = [];
  for (const [name, label, expectedImage] of [
    [workerStage, "worker-stage", base], [coordinatorStage, "coordinator-stage", workerImage],
    ...["-normal", "-cancel", "-kill", "-timeout", "-capacity", "-process", "-orphan-attach", "-orphan-finish", "-orphan-confinement", "-concurrent"]
      .map((suffix) => [runName + suffix, "service-smoke", coordinatorImage]),
  ]) {
    try { cleanupNamed(name, label, expectedImage); } catch (error) { cleanupErrors.push(error); }
  }
  if (workerImage) {
    try {
      const ids = docker("ps", "-a", "--no-trunc", "--filter", "label=org.zirp.role=native-worker-v1",
        "--filter", "ancestor=" + workerImage, "--format", "{{.ID}}").split("\n").filter((id) => id && !before.has(id));
      for (const id of ids) {
        assert.match(id, /^[a-f0-9]{64}$/u);
        const values = JSON.parse(docker("inspect", id));
        assert.equal(values.length, 1);
        const found = values[0];
        const lease = found.Config.Labels["org.zirp.lease"];
        assert.match(lease, /^[a-f0-9]{32}$/u);
        assert.equal(found.Name, "/zirp-native-" + lease);
        assert.equal(found.Image, workerImage);
        assert.equal(found.Config.Labels["org.zirp.role"], "native-worker-v1");
        assert.equal(docker("rm", "--force", id), id);
      }
      if (ids.length) cleanupErrors.push(new Error("The rehearsal left worker containers that required forced cleanup."));
    } catch (error) { cleanupErrors.push(error); }
  }
  try {
    assert.ok(realpathSync(temporary).startsWith(realpathSync(cache) + sep));
    rmSync(temporary, { recursive: true });
  } catch (error) { cleanupErrors.push(error); }
  if (cleanupErrors.length) failure = new AggregateError([...(failure ? [failure] : []), ...cleanupErrors], "Rehearsal or cleanup failed.");
}
if (failure) {
  process.stderr.write(JSON.stringify({ source_revision: revision, worker_image: workerImage, coordinator_image: coordinatorImage,
    completed_and_failed_phases: phases.receipt() }) + "\n");
  throw failure;
}
process.stdout.write(JSON.stringify(receipt) + "\n");
