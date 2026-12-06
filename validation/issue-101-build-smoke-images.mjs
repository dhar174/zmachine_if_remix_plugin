// Rehearsal only: assemble explicitly named public files into disposable local images.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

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
const sources = git("ls-files", "-z", "--", "engine/src").split("\0").filter((name) => name.endsWith(".ts"));
const expected = new Set(sources.flatMap((name) => {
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
let workerCreated = false, coordinatorCreated = false;
const before = new Set(docker("ps", "-a", "--no-trunc", "--filter", "label=org.zirp.role=native-worker-v1", "--format", "{{.ID}}").split("\n").filter(Boolean));
try {
  docker("create", "--pull", "never", "--network", "none", "--name", workerStage, "--label", "org.zirp.issue101=worker-stage",
    "--entrypoint", "/bin/mkdir", base, "-p", "/fixture/engine/node_modules", "/fixture/experiments/vm-checkpoint",
    "/fixture/experiments/vm-io/adapters", "/fixture/experiments/vm-io/vendor/ifvms", "/fixture/tests/fixtures/zmachine");
  workerCreated = true;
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
  docker("rm", workerStage); workerCreated = false;

  const pin = JSON.stringify({ version: 1, image: workerImage, adapter_build: adapter });
  const pinPath = join(temporary, "native-worker-image.json");
  writeFileSync(pinPath, pin);
  assert.equal(readFileSync(pinPath, "utf8"), pin);
  const validation = join(temporary, "validation");
  mkdirSync(validation);
  const script = join(root, "validation/issue-101-supervised-service-smoke.mjs");
  const copied = join(validation, "issue-101-supervised-service-smoke.mjs");
  copyFileSync(script, copied);
  assert.equal(sha(readFileSync(copied)), sha(readFileSync(script)));
  docker("create", "--pull", "never", "--network", "none", "--name", coordinatorStage,
    "--label", "org.zirp.issue101=coordinator-stage", "--entrypoint", "/bin/chmod", workerImage, "+x", "/usr/bin/docker");
  coordinatorCreated = true;
  docker("cp", dockerBinary, coordinatorStage + ":/usr/bin/docker");
  docker("cp", pinPath, coordinatorStage + ":/fixture/engine/native-worker-image.json");
  docker("cp", validation, coordinatorStage + ":/fixture/");
  docker("start", "--attach", coordinatorStage);
  coordinatorImage = docker("commit", "--change", "LABEL org.zirp.issue101=coordinator-smoke", coordinatorStage);
  assert.match(coordinatorImage, /^sha256:[a-f0-9]{64}$/u);
  docker("rm", coordinatorStage); coordinatorCreated = false;
  const result = JSON.parse(docker("run", "--rm", "--pull", "never", "--name", runName, "--label", "org.zirp.issue101=service-smoke",
    "--network", "none", "--pid", "host", "--cpus", "1", "--memory", "192m", "--memory-swap", "192m", "--pids-limit", "128",
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=64m",
    "--mount", "type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock", "--entrypoint", "/usr/local/bin/node", coordinatorImage,
    "--disable-warning=ExperimentalWarning", "/fixture/validation/issue-101-supervised-service-smoke.mjs"));
  const after = docker("ps", "-a", "--no-trunc", "--filter", "label=org.zirp.role=native-worker-v1", "--format", "{{.ID}}").split("\n").filter(Boolean);
  assert.deepEqual(after.filter((id) => !before.has(id)), [], "A test worker remained after the rehearsal.");
  assert.equal(git("status", "--porcelain", "--untracked-files=normal"), "", "Rehearsal source changed during the run.");
  process.stdout.write(JSON.stringify({ source_revision: revision, source_tree: tree, base_image: base, worker_image: workerImage,
    coordinator_image: coordinatorImage, adapter_build: adapter, compiled_tree_sha256: compiledDigest, zod_tree_sha256: dependencyDigest,
    docker_cli_sha256: dockerDigest, smoke: result, worker_cleanup: "verified" }) + "\n");
} finally {
  if (coordinatorCreated) docker("rm", coordinatorStage);
  if (workerCreated) docker("rm", workerStage);
  assert.ok(realpathSync(temporary).startsWith(realpathSync(cache) + sep));
  rmSync(temporary, { recursive: true });
}
