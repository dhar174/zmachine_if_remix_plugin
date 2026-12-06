// Rehearsal only: inject controlled child/reporter outcomes into disposable images.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const worker = process.argv[2];
const coordinator = process.argv[3];
assert.match(worker ?? "", /^sha256:[a-f0-9]{64}$/u);
assert.match(coordinator ?? "", /^sha256:[a-f0-9]{64}$/u);
const nonce = randomBytes(8).toString("hex");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
function command(program, args) {
  const result = spawnSync(program, args, { cwd: root, encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout: 60_000, windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${program} ${args[0]}: ${result.stderr}`);
  assert.equal(result.stderr, "");
  return result.stdout.trim();
}
const docker = (...args) => command("docker", args);
const git = (...args) => command("git", args);
assert.equal(git("status", "--porcelain", "--untracked-files=normal"), "", "Commit the exact rehearsal source first.");
const revision = git("rev-parse", "HEAD");
const tree = git("rev-parse", "HEAD^{tree}");
const pin = JSON.parse(docker("run", "--rm", "--pull", "never", "--network", "none", "--entrypoint", "/bin/cat",
  coordinator, "/fixture/engine/native-worker-image.json"));
assert.equal(pin.version, 1);
assert.equal(pin.image, worker);
assert.match(pin.adapter_build, /^[a-f0-9]{64}$/u);
const localAdapter = command(process.execPath, ["--input-type=module", "--eval",
  "import('./engine/dist/native/checkpoint.js').then(m=>console.log(m.nativeIdentity().adapter_build))"]);
assert.equal(pin.adapter_build, localAdapter);
const fileTree = (directory) => {
  const entries = [];
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      assert.equal(entry.isSymbolicLink(), false);
      const file = join(current, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) entries.push([relative(directory, file).split(sep).join("/"), sha(readFileSync(file))]);
      else throw new Error("Unexpected compiled entry.");
    }
  };
  visit(directory);
  return sha(Buffer.from(JSON.stringify(entries)));
};
const compiledTree = fileTree(join(root, "engine/dist"));
const treeReader = `const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
  const root='/fixture/engine/dist',rows=[],sha=b=>crypto.createHash('sha256').update(b).digest('hex');
  function visit(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
    if(e.isSymbolicLink())throw Error('symlink');const p=path.join(dir,e.name);
    if(e.isDirectory())visit(p);else if(e.isFile())rows.push([path.relative(root,p).split(path.sep).join('/'),sha(fs.readFileSync(p))]);
    else throw Error('unexpected entry');}}visit(root);process.stdout.write(sha(Buffer.from(JSON.stringify(rows))));`;
for (const image of [worker, coordinator]) {
  const observed = docker("run", "--rm", "--pull", "never", "--network", "none", "--read-only", "--user", "1000:1000",
    "--cap-drop", "ALL", "--entrypoint", "/usr/local/bin/node", image, "--eval", treeReader);
  assert.equal(observed, compiledTree, "The image's compiled engine differs from the checked source build.");
}
const reporter = readFileSync(join(root, "engine/dist/native/supervisor-reporter.js"), "utf8");
const reporterHash = sha(Buffer.from(reporter));
const insideHash = docker("run", "--rm", "--pull", "never", "--network", "none", "--entrypoint", "/usr/bin/sha256sum",
  worker, "/fixture/engine/dist/native/supervisor-reporter.js").split(" ")[0];
assert.equal(insideHash, reporterHash, "Build and use matching committed worker/coordinator images.");
const marker = 'const child = spawn(process.execPath, [...nativeWorkerOptions, script], { env: {}, stdio: ["pipe", "pipe", "pipe"] });';
assert.equal(reporter.split(marker).length, 2);
const cache = join(root, "engine/node_modules/.cache");
mkdirSync(cache, { recursive: true });
const temporary = mkdtempSync(join(cache, "zirp-101-outcome-"));
assert.ok(realpathSync(cache).startsWith(realpathSync(root) + sep));
assert.ok(realpathSync(temporary).startsWith(realpathSync(cache) + sep));

const stages = [];
const runs = [];
const volumes = [];
const faultImages = [];
const results = [];
let cleanCoordinator;
let failure;
const listName = (name) => docker("ps", "-a", "--no-trunc", "--filter", "name=^/" + name + "$", "--format", "{{.ID}}").split("\n").filter(Boolean);
const cleanupContainer = (name, label, expectedImage) => {
  const ids = listName(name);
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
  assert.equal(listName(name).length, 0);
};
const makeStage = (name, image, label) => {
  stages.push({ name, image, label });
  docker("create", "--pull", "never", "--network", "none", "--name", name, "--label", "org.zirp.issue101=" + label,
    "--entrypoint", "/bin/true", image);
};
const commitStage = (name, label) => {
  const id = docker("commit", "--change", "LABEL org.zirp.issue101=" + label, name);
  assert.match(id, /^sha256:[a-f0-9]{64}$/u);
  docker("rm", name);
  return id;
};
const run = (name, image, volume, phase, outcome) => {
  runs.push({ name, image });
  return JSON.parse(docker("run", "--rm", "--pull", "never", "--name", name, "--label", "org.zirp.issue101=outcome-run",
    "--network", "none", "--pid", "host", "--cpus", "1", "--memory", "192m", "--memory-swap", "192m", "--pids-limit", "128",
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=64m",
    "--mount", "type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock", "--mount", "type=volume,source=" + volume + ",target=/data",
    "--entrypoint", "/usr/local/bin/node", image, "--disable-warning=ExperimentalWarning",
    "/fixture/validation/issue-101-supervisor-outcome-smoke.mjs", phase, outcome));
};
const cleanupVolumeWorkers = (volume) => {
  if (!cleanCoordinator) return;
  const reader = `const fs=require('node:fs');const {DatabaseSync}=require('node:sqlite');const rows=[];
    for(const file of ['/data/probe-workers.sqlite','/data/service-workers.sqlite']){
      if(!fs.existsSync(file))continue;const db=new DatabaseSync(file,{readOnly:true});
      try{rows.push(...db.prepare("SELECT lease,image,claim_digest,container,state,confirmed FROM launches").all());}finally{db.close();}}
    process.stdout.write(JSON.stringify(rows));`;
  const rows = JSON.parse(docker("run", "--rm", "--pull", "never", "--network", "none", "--read-only",
    "--mount", "type=volume,source=" + volume + ",target=/data,readonly", "--entrypoint", "/usr/local/bin/node", cleanCoordinator,
    "--disable-warning=ExperimentalWarning", "--eval", reader));
  let removed = 0;
  const live = new Map(docker("ps", "-a", "--no-trunc", "--filter", "label=org.zirp.role=native-worker-v1",
    "--format", "{{.Names}} {{.ID}}").split("\n").filter(Boolean).map((line) => line.split(" ")));
  for (const row of rows) {
    assert.match(row.lease, /^[a-f0-9]{32}$/u);
    assert.match(row.claim_digest, /^[a-f0-9]{64}$/u);
    assert.ok(row.image === worker || faultImages.includes(row.image));
    const name = "zirp-native-" + row.lease;
    const ids = live.has(name) ? [live.get(name)] : [];
    assert.ok(ids.length <= 1);
    for (const id of ids) {
      const found = JSON.parse(docker("inspect", id))[0];
      assert.match(id, /^[a-f0-9]{64}$/u);
      assert.equal(found.Id, id);
      assert.equal(found.Name, "/" + name);
      assert.equal(found.Image, row.image);
      assert.equal(found.Config.Labels["org.zirp.role"], "native-worker-v1");
      assert.equal(found.Config.Labels["org.zirp.lease"], row.lease);
      assert.equal(found.Config.Labels["org.zirp.claim"], row.claim_digest);
      if (row.container) assert.equal(id, row.container);
      assert.equal(docker("rm", "--force", id), id);
      removed++;
    }
    if (ids.length) assert.equal(listName(name).length, 0);
  }
  return removed;
};

try {
  const cleanStage = "zirp-101-outcome-clean-stage-" + nonce;
  makeStage(cleanStage, coordinator, "outcome-clean-stage");
  docker("cp", "validation/issue-101-supervisor-outcome-smoke.mjs", cleanStage + ":/fixture/validation/");
  cleanCoordinator = commitStage(cleanStage, "outcome-clean-coordinator");
  for (const outcome of ["nonzero", "missing", "malformed"]) {
    const condition = 'const testOperation = JSON.parse(parsed.payload.toString("utf8")).request;\n' +
      '    const inject = testOperation?.kind === "execute" && testOperation.input?.kind === "line" && testOperation.input.text === "take brass key";\n' +
      '    ';
    let changed;
    if (outcome === "nonzero") {
      // Drain stdin before exiting so the real reporter can emit a normal exit frame.
      const program = 'process.stdin.resume();process.stdin.once("end",()=>process.exit(137));';
      const injected = condition + 'const child = spawn(process.execPath, inject ? ["--eval", ' + JSON.stringify(program) +
        '] : [...nativeWorkerOptions, script], { env: {}, stdio: ["pipe", "pipe", "pipe"] });';
      changed = reporter.replace(marker, injected);
    } else {
      const proofMarker = 'const beforeOom = oomKills();';
      assert.equal(reporter.split(proofMarker).length, 2);
      const injected = condition + 'if (inject) { clearTimeout(timeout); ' +
        (outcome === "malformed" ? 'process.stdout.write("{not-json"); ' : '') +
        'return; }\n    ' + proofMarker;
      changed = reporter.replace(proofMarker, injected);
    }
    assert.notEqual(changed, reporter);
    const changedPath = join(temporary, "reporter-" + outcome + ".js");
    writeFileSync(changedPath, changed);
    assert.equal(readFileSync(changedPath, "utf8"), changed);
    const workerStage = "zirp-101-outcome-worker-" + outcome + "-" + nonce;
    makeStage(workerStage, worker, "outcome-worker-stage");
    docker("cp", changedPath, workerStage + ":/fixture/engine/dist/native/supervisor-reporter.js");
    const faultWorker = commitStage(workerStage, "outcome-worker-" + outcome);
    faultImages.push(faultWorker);

    const pinPath = join(temporary, "pin-" + outcome + ".json");
    const testPin = JSON.stringify({ version: 1, image: faultWorker, adapter_build: pin.adapter_build });
    writeFileSync(pinPath, testPin);
    assert.equal(readFileSync(pinPath, "utf8"), testPin);
    const coordinatorStage = "zirp-101-outcome-coordinator-" + outcome + "-" + nonce;
    makeStage(coordinatorStage, cleanCoordinator, "outcome-coordinator-stage");
    docker("cp", pinPath, coordinatorStage + ":/fixture/engine/native-worker-image.json");
    const faultCoordinator = commitStage(coordinatorStage, "outcome-coordinator-" + outcome);
    const volume = "zirp-101-outcome-" + outcome + "-" + nonce;
    volumes.push(volume);
    assert.equal(docker("volume", "create", "--label", "org.zirp.issue101=outcome-data", volume), volume);
    const fault = run("zirp-101-outcome-fault-" + outcome + "-" + nonce, faultCoordinator, volume, "fault", outcome);
    const retry = run("zirp-101-outcome-retry-" + outcome + "-" + nonce, cleanCoordinator, volume, "retry", outcome);
    results.push({ outcome, injected_reporter_sha256: sha(Buffer.from(changed)), fault_worker_image: faultWorker,
      fault_coordinator_image: faultCoordinator, fault, retry });
  }
  assert.equal(git("status", "--porcelain", "--untracked-files=normal"), "", "Rehearsal source changed during the run.");
} catch (error) { failure = error; }
finally {
  const cleanupErrors = [];
  for (const { name, image, label } of stages) {
    try { cleanupContainer(name, label, image); } catch (error) { cleanupErrors.push(error); }
  }
  for (const { name, image } of runs) {
    try { cleanupContainer(name, "outcome-run", image); } catch (error) { cleanupErrors.push(error); }
  }
  for (const image of faultImages) {
    try {
      const ids = docker("ps", "-a", "--no-trunc", "--filter", "label=org.zirp.role=native-worker-v1",
        "--filter", "ancestor=" + image, "--format", "{{.ID}}").split("\n").filter(Boolean);
      if (ids.length) cleanupErrors.push(new Error("A fault worker remained after its run."));
    } catch (error) { cleanupErrors.push(error); }
  }
  for (const volume of volumes) {
    try {
      const names = docker("volume", "ls", "--format", "{{.Name}}").split("\n").filter((name) => name === volume);
      assert.ok(names.length <= 1);
      if (names.length) {
        assert.equal(names[0], volume);
        const value = JSON.parse(docker("volume", "inspect", volume))[0];
        assert.equal(value.Name, volume);
        assert.equal(value.Labels["org.zirp.issue101"], "outcome-data");
        const removed = cleanupVolumeWorkers(volume);
        assert.equal(docker("volume", "rm", volume), volume);
        if (removed) cleanupErrors.push(new Error("Journaled outcome workers required forced cleanup."));
      }
      assert.equal(docker("volume", "ls", "--format", "{{.Name}}").split("\n").filter((name) => name === volume).length, 0);
    } catch (error) { cleanupErrors.push(error); }
  }
  try {
    assert.ok(realpathSync(temporary).startsWith(realpathSync(cache) + sep));
    rmSync(temporary, { recursive: true });
  } catch (error) { cleanupErrors.push(error); }
  if (cleanupErrors.length) failure = new AggregateError([...(failure ? [failure] : []), ...cleanupErrors], "Outcome rehearsal or cleanup failed.");
}
if (failure) throw failure;
process.stdout.write(JSON.stringify({ source_revision: revision, source_tree: tree, clean_worker_image: worker,
  clean_coordinator_image: coordinator, clean_test_coordinator_image: cleanCoordinator,
  compiled_tree_sha256: compiledTree, compiled_reporter_sha256: reporterHash, results, synthetic_volumes_removed: true }) + "\n");
