// Owned fixture only: race recovery starters while one claimant holds an actual worker.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync,
  readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { DockerWorkerSupervisor, confinedContainer } from "../engine/dist/native/supervisor-docker.js";
import { SupervisorJournal, currentProcessIdentity, processGone } from "../engine/dist/native/supervisor-journal.js";
import { payloadDigest } from "../engine/dist/native/supervisor-protocol.js";

const modes = ["owner", "contender-a", "contender-b"];
const refusal = "Internal rehearsal mode requires a valid parent-owned scratch run.\n";
const [mode, targetLease, targetContainer, ...extra] = process.argv.slice(2);
const script = fileURLToPath(import.meta.url);
const sha = (value) => createHash("sha256").update(value).digest("hex");
const refuse = () => { writeSync(2, refusal); process.exit(2); };
const markerStat = (path, directory, permission) => {
  const stat = lstatSync(path);
  assert.equal(directory ? stat.isDirectory() : stat.isFile(), true);
  assert.equal(stat.isSymbolicLink(), false);
  assert.equal(stat.uid, process.getuid());
  assert.equal(stat.mode & 0o777, permission);
  if (!directory) assert.equal(stat.nlink, 1);
  return stat;
};
const readMarkerBinding = (path) => {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    assert.equal(stat.isFile(), true);
    assert.equal(stat.uid, process.getuid());
    assert.equal(stat.mode & 0o777, 0o600);
    assert.equal(stat.nlink, 1);
    return { value: readFileSync(fd, "utf8"), dev: stat.dev, ino: stat.ino };
  } finally { closeSync(fd); }
};
const journalStatBinding = (stat) => {
  assert.equal(stat.isFile(), true);
  assert.equal(stat.uid, process.getuid());
  assert.equal(stat.mode & 0o7777, 0o600);
  assert.equal(stat.nlink, 1);
  return { dev: stat.dev, ino: stat.ino, uid: stat.uid, mode: stat.mode & 0o7777, nlink: stat.nlink };
};
const readJournalBinding = (path) => {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try { return journalStatBinding(fstatSync(fd)); } finally { closeSync(fd); }
};
const assertJournalBinding = (path, binding) => assert.deepEqual(readJournalBinding(path), binding);
const createJournalBinding = (path) => {
  const fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  let binding;
  try {
    const stat = fstatSync(fd);
    assert.equal(stat.size, 0);
    binding = journalStatBinding(stat);
  } finally { closeSync(fd); }
  assert.deepEqual(readJournalBinding(path), binding);
  return binding;
};
const assertAbsent = (path) => {
  try { lstatSync(path); } catch (error) { if (error?.code === "ENOENT") return; throw error; }
  throw new Error("Unexpected existing rehearsal journal.");
};
const parseJournalBinding = (value) => {
  const binding = JSON.parse(value ?? "null");
  assert.deepEqual(Object.keys(binding ?? {}).sort(), ["dev", "ino", "mode", "nlink", "uid"]);
  for (const key of ["dev", "ino", "uid", "mode", "nlink"]) assert.ok(Number.isSafeInteger(binding[key]) && binding[key] >= 0);
  assert.equal(binding.uid, process.getuid());
  assert.equal(binding.mode, 0o600);
  assert.equal(binding.nlink, 1);
  return binding;
};
const identityOfParent = () => {
  const current = currentProcessIdentity();
  const pid = process.ppid;
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const closing = stat.lastIndexOf(")");
  assert.ok(closing > 0);
  assert.equal(Number(stat.slice(0, stat.indexOf(" "))), pid);
  const start = stat.slice(closing + 1).trim().split(/\s+/u)[19];
  assert.match(start ?? "", /^\d+$/u);
  return { pid, start, boot: current.boot, namespace: readlinkSync(`/proc/${pid}/ns/pid`) };
};
const childEnvironment = (directory, token, journal) => ({ ZIRP_101_TEST_RUN: directory, ZIRP_101_TEST_TOKEN: token,
  ...(journal ? { ZIRP_101_TEST_JOURNAL: JSON.stringify(journal) } : {}) });
const expectRefusal = (childMode, environment = {}) => {
  const args = childMode === "owner" ? [childMode] : [childMode, "a".repeat(32), "b".repeat(64)];
  const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", script, ...args],
    { env: environment, encoding: "utf8", timeout: 5_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 2);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, refusal);
};
const directChecks = () => {
  for (const childMode of modes) {
    expectRefusal(childMode);
    expectRefusal(childMode, childEnvironment("/tmp/not-a-rehearsal-run", "0".repeat(64)));
  }
};
const waitFile = (path) => {
  const deadline = Date.now() + 20_000;
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  while (!existsSync(path)) {
    if (Date.now() >= deadline) throw new Error("Test gate expired.");
    Atomics.wait(sleep, 0, 0, 10);
  }
};
if (mode === "--guard-check" && targetLease === undefined && extra.length === 0) {
  directChecks();
  writeSync(1, JSON.stringify({ direct_mode_attempts_refused: modes.length * 2, docker_started: false }) + "\n");
  process.exit(0);
}

const authorizeChild = (childMode, environment = process.env) => {
  const directory = environment.ZIRP_101_TEST_RUN;
  const token = environment.ZIRP_101_TEST_TOKEN;
  assert.equal(process.platform, "linux");
  assert.match(directory ?? "", /^\/tmp\/zirp-101-worker-contenders-[a-f0-9]{32}$/u);
  assert.match(token ?? "", /^[a-f0-9]{64}$/u);
  assert.equal(realpathSync(directory), directory);
  const dirStat = markerStat(directory, true, 0o700);
  const marker = readMarkerBinding(join(directory, "run.json"));
  const manifest = JSON.parse(marker.value);
  assert.deepEqual(Object.keys(manifest).sort(), ["dev", "directory", "ino", "parent", "tokens", "uid", "version"]);
  assert.equal(manifest.version, 1);
  assert.equal(manifest.directory, directory);
  assert.equal(manifest.uid, process.getuid());
  assert.equal(manifest.dev, dirStat.dev);
  assert.equal(manifest.ino, dirStat.ino);
  assert.deepEqual(manifest.parent, identityOfParent());
  assert.deepEqual(Object.keys(manifest.tokens).sort(), [...modes].sort());
  const expected = manifest.tokens[childMode];
  assert.match(expected ?? "", /^[a-f0-9]{64}$/u);
  assert.equal(timingSafeEqual(Buffer.from(sha(Buffer.from(token, "hex")), "hex"), Buffer.from(expected, "hex")), true);
  const entries = readdirSync(directory).sort();
  let journal = null;
  if (childMode === "owner") {
    assert.equal(environment.ZIRP_101_TEST_JOURNAL, undefined);
    assert.deepEqual(entries, ["run.json"]);
    assertAbsent(join(directory, "journal.sqlite"));
  }
  else {
    const allowed = new Set(["run.json", "journal.sqlite", "used-owner", "used-contender-a", "used-contender-b"]);
    assert.ok(entries.every((entry) => allowed.has(entry)));
    for (const required of ["run.json", "journal.sqlite", "used-owner"]) assert.ok(entries.includes(required));
    assert.equal(entries.includes("used-" + childMode), false);
    journal = parseJournalBinding(environment.ZIRP_101_TEST_JOURNAL);
    assert.deepEqual(readJournalBinding(join(directory, "journal.sqlite")), journal);
    for (const entry of entries.filter((name) => name.startsWith("used-"))) {
      markerStat(join(directory, entry), true, 0o700);
      assert.deepEqual(readdirSync(join(directory, entry)), []);
    }
  }
  const ticket = join(directory, "used-" + childMode);
  mkdirSync(ticket, { mode: 0o700 });
  const ticketStat = markerStat(ticket, true, 0o700);
  assert.deepEqual(readdirSync(ticket), []);
  return { directory, parent: manifest.parent, mode: childMode, tokenHash: expected, journal,
    directoryId: { dev: dirStat.dev, ino: dirStat.ino }, marker,
    ticketId: { dev: ticketStat.dev, ino: ticketStat.ino } };
};

// Read-only: a consumed ticket remains bound to the same run, marker, role and parent.
const revalidateChild = (binding, environment = process.env) => {
  assert.equal(environment.ZIRP_101_TEST_RUN, binding.directory);
  const token = environment.ZIRP_101_TEST_TOKEN;
  assert.match(token ?? "", /^[a-f0-9]{64}$/u);
  assert.equal(realpathSync(binding.directory), binding.directory);
  const directoryStat = markerStat(binding.directory, true, 0o700);
  assert.deepEqual({ dev: directoryStat.dev, ino: directoryStat.ino }, binding.directoryId);
  assert.deepEqual(readMarkerBinding(join(binding.directory, "run.json")), binding.marker);
  const manifest = JSON.parse(binding.marker.value);
  assert.equal(manifest.tokens[binding.mode], binding.tokenHash);
  assert.equal(timingSafeEqual(Buffer.from(sha(Buffer.from(token, "hex")), "hex"), Buffer.from(binding.tokenHash, "hex")), true);
  assert.deepEqual(identityOfParent(), binding.parent);
  if (binding.mode === "owner") assert.equal(environment.ZIRP_101_TEST_JOURNAL, undefined);
  else assert.deepEqual(parseJournalBinding(environment.ZIRP_101_TEST_JOURNAL), binding.journal);
  const journalPath = join(binding.directory, "journal.sqlite");
  if (binding.journal === null) assertAbsent(journalPath);
  else assertJournalBinding(journalPath, binding.journal);
  const ticket = join(binding.directory, "used-" + binding.mode);
  const ticketStat = markerStat(ticket, true, 0o700);
  assert.deepEqual({ dev: ticketStat.dev, ino: ticketStat.ino }, binding.ticketId);
  assert.deepEqual(readdirSync(ticket), []);
};

// Exercises the same post-gate check against only an owned, disposable scratch fixture.
if (mode === "--binding-check" && targetLease === undefined && extra.length === 0) {
  assert.equal(process.platform, "linux");
  assert.equal(realpathSync("/tmp"), "/tmp");
  const scratch = "/tmp/zirp-101-worker-contenders-" + randomBytes(16).toString("hex");
  mkdirSync(scratch, { mode: 0o700 });
  const dirStat = markerStat(scratch, true, 0o700);
  assert.equal(realpathSync(scratch), scratch);
  assert.deepEqual(readdirSync(scratch), []);
  const testTokens = Object.fromEntries(modes.map((name) => [name, randomBytes(32).toString("hex")]));
  const hashes = Object.fromEntries(modes.map((name) => [name, sha(Buffer.from(testTokens[name], "hex"))]));
  const manifest = JSON.stringify({ version: 1, directory: scratch, dev: dirStat.dev, ino: dirStat.ino,
    uid: process.getuid(), parent: identityOfParent(), tokens: hashes });
  const marker = join(scratch, "run.json");
  writeFileSync(marker, manifest, { flag: "wx", mode: 0o600 });
  assert.equal(readMarkerBinding(marker).value, manifest);
  const environment = childEnvironment(scratch, testTokens.owner);
  const binding = authorizeChild("owner", environment);
  revalidateChild(binding, environment);
  const gate = join(scratch, "test-gate");
  const rejectAfterGate = (env = environment) => {
    writeFileSync(gate, "go", { flag: "wx", mode: 0o600 });
    assert.equal(readFileSync(gate, "utf8"), "go");
    waitFile(gate);
    assert.throws(() => revalidateChild(binding, env));
    unlinkSync(gate);
    assert.equal(existsSync(gate), false);
  };
  const wrongToken = testTokens.owner === "0".repeat(64) ? "1".repeat(64) : "0".repeat(64);
  rejectAfterGate(childEnvironment(scratch, wrongToken));
  revalidateChild(binding, environment);

  const savedMarker = join(scratch, "run.saved");
  assert.equal(existsSync(savedMarker), false);
  renameSync(marker, savedMarker);
  assert.deepEqual(readMarkerBinding(savedMarker), binding.marker);
  writeFileSync(marker, manifest, { flag: "wx", mode: 0o600 });
  const replacementMarker = readMarkerBinding(marker);
  assert.equal(replacementMarker.value, manifest);
  assert.notDeepEqual({ dev: replacementMarker.dev, ino: replacementMarker.ino },
    { dev: binding.marker.dev, ino: binding.marker.ino });
  rejectAfterGate();
  assert.deepEqual(readMarkerBinding(marker), replacementMarker);
  unlinkSync(marker);
  assert.deepEqual(readMarkerBinding(savedMarker), binding.marker);
  renameSync(savedMarker, marker);
  revalidateChild(binding, environment);

  const ticket = join(scratch, "used-owner");
  const savedTicket = join(scratch, "used-owner.saved");
  assert.equal(existsSync(savedTicket), false);
  renameSync(ticket, savedTicket);
  const originalTicket = markerStat(savedTicket, true, 0o700);
  assert.deepEqual({ dev: originalTicket.dev, ino: originalTicket.ino }, binding.ticketId);
  mkdirSync(ticket, { mode: 0o700 });
  const replacementTicket = markerStat(ticket, true, 0o700);
  assert.notDeepEqual({ dev: replacementTicket.dev, ino: replacementTicket.ino }, binding.ticketId);
  rejectAfterGate();
  assert.deepEqual(readdirSync(ticket), []);
  const checkedTicket = markerStat(ticket, true, 0o700);
  assert.deepEqual({ dev: checkedTicket.dev, ino: checkedTicket.ino },
    { dev: replacementTicket.dev, ino: replacementTicket.ino });
  rmdirSync(ticket);
  const savedTicketStat = markerStat(savedTicket, true, 0o700);
  assert.deepEqual({ dev: savedTicketStat.dev, ino: savedTicketStat.ino }, binding.ticketId);
  renameSync(savedTicket, ticket);
  revalidateChild(binding, environment);

  const savedScratch = scratch + "-binding-saved";
  assert.equal(existsSync(savedScratch), false);
  renameSync(scratch, savedScratch);
  const originalScratch = markerStat(savedScratch, true, 0o700);
  assert.deepEqual({ dev: originalScratch.dev, ino: originalScratch.ino }, binding.directoryId);
  mkdirSync(scratch, { mode: 0o700 });
  const replacementScratch = markerStat(scratch, true, 0o700);
  assert.notDeepEqual({ dev: replacementScratch.dev, ino: replacementScratch.ino }, binding.directoryId);
  rejectAfterGate();
  assert.deepEqual(readdirSync(scratch), []);
  const checkedScratch = markerStat(scratch, true, 0o700);
  assert.deepEqual({ dev: checkedScratch.dev, ino: checkedScratch.ino },
    { dev: replacementScratch.dev, ino: replacementScratch.ino });
  rmdirSync(scratch);
  const savedScratchStat = markerStat(savedScratch, true, 0o700);
  assert.deepEqual({ dev: savedScratchStat.dev, ino: savedScratchStat.ino }, binding.directoryId);
  renameSync(savedScratch, scratch);
  revalidateChild(binding, environment);

  const fixtureJournal = join(scratch, "journal.sqlite");
  const savedJournal = scratch + "-journal-saved";
  binding.journal = createJournalBinding(fixtureJournal);
  const originalDb = new DatabaseSync(fixtureJournal);
  try { originalDb.exec("PRAGMA user_version=7"); } finally { originalDb.close(); }
  assertJournalBinding(fixtureJournal, binding.journal);
  revalidateChild(binding, environment);
  assertAbsent(savedJournal);
  renameSync(fixtureJournal, savedJournal);
  assertJournalBinding(savedJournal, binding.journal);
  const replacementJournal = createJournalBinding(fixtureJournal);
  assert.notDeepEqual(replacementJournal, binding.journal);
  const replacementDb = new DatabaseSync(fixtureJournal);
  try { replacementDb.exec("PRAGMA user_version=13"); } finally { replacementDb.close(); }
  assertJournalBinding(fixtureJournal, replacementJournal);
  rejectAfterGate();
  assert.throws(() => authorizeChild("contender-a", childEnvironment(scratch, testTokens["contender-a"], binding.journal)));
  assert.equal(existsSync(join(scratch, "used-contender-a")), false);
  assert.throws(() => assertJournalBinding(fixtureJournal, binding.journal));
  const verifyOriginal = new DatabaseSync(savedJournal, { readOnly: true });
  const verifyReplacement = new DatabaseSync(fixtureJournal, { readOnly: true });
  try {
    assert.equal(verifyOriginal.prepare("PRAGMA user_version").get().user_version, 7);
    assert.equal(verifyReplacement.prepare("PRAGMA user_version").get().user_version, 13);
  } finally { verifyOriginal.close(); verifyReplacement.close(); }
  assertJournalBinding(fixtureJournal, replacementJournal);
  unlinkSync(fixtureJournal);
  assertJournalBinding(savedJournal, binding.journal);
  renameSync(savedJournal, fixtureJournal);
  assertAbsent(savedJournal);
  revalidateChild(binding, environment);
  assertJournalBinding(fixtureJournal, binding.journal);
  unlinkSync(fixtureJournal);
  binding.journal = null;
  revalidateChild(binding, environment);
  assertAbsent(fixtureJournal);
  assert.deepEqual(readMarkerBinding(marker), binding.marker);
  unlinkSync(marker);
  const finalTicket = markerStat(ticket, true, 0o700);
  assert.deepEqual({ dev: finalTicket.dev, ino: finalTicket.ino }, binding.ticketId);
  assert.deepEqual(readdirSync(ticket), []);
  rmdirSync(ticket);
  const finalScratch = markerStat(scratch, true, 0o700);
  assert.deepEqual({ dev: finalScratch.dev, ino: finalScratch.ino }, binding.directoryId);
  assert.deepEqual(readdirSync(scratch), []);
  rmdirSync(scratch);
  assert.equal(existsSync(scratch), false);
  writeSync(1, JSON.stringify({ gate_rejected: ["token", "marker", "ticket", "directory", "journal"],
    contender_authorization_rejected: true, parent_journal_guard_rejected: true,
    original_binding_restored: true, synthetic_scratch_removed: true, docker_started: false }) + "\n");
  process.exit(0);
}

let directory;
let tokens;
let manifestText;
let manifestBinding;
let parentIdentity;
let scratchStat;
let childBinding;
if (modes.includes(mode)) {
  if (extra.length || (mode === "owner" && targetLease !== undefined) ||
      (mode !== "owner" && (!/^[a-f0-9]{32}$/u.test(targetLease ?? "") || !/^[a-f0-9]{64}$/u.test(targetContainer ?? "")))) refuse();
  try {
    const authorization = authorizeChild(mode);
    directory = authorization.directory;
    childBinding = authorization;
  } catch { refuse(); }
} else if (mode === undefined && targetLease === undefined && extra.length === 0) {
  assert.equal(process.platform, "linux");
  assert.equal(process.env.ZIRP_101_TEST_RUN, undefined);
  assert.equal(process.env.ZIRP_101_TEST_TOKEN, undefined);
  assert.equal(process.env.ZIRP_101_TEST_JOURNAL, undefined);
  assert.equal(realpathSync("/tmp"), "/tmp");
  directory = "/tmp/zirp-101-worker-contenders-" + randomBytes(16).toString("hex");
  mkdirSync(directory, { mode: 0o700 });
  assert.equal(realpathSync(directory), directory);
  const stat = markerStat(directory, true, 0o700);
  scratchStat = { dev: stat.dev, ino: stat.ino };
  assert.deepEqual(readdirSync(directory), []);
  parentIdentity = currentProcessIdentity();
  tokens = Object.fromEntries(modes.map((name) => [name, randomBytes(32).toString("hex")]));
  const hashes = Object.fromEntries(modes.map((name) => [name, sha(Buffer.from(tokens[name], "hex"))]));
  manifestText = JSON.stringify({ version: 1, directory, dev: stat.dev, ino: stat.ino,
    uid: process.getuid(), parent: parentIdentity, tokens: hashes });
  writeFileSync(join(directory, "run.json"), manifestText, { flag: "wx", mode: 0o600 });
  manifestBinding = readMarkerBinding(join(directory, "run.json"));
  assert.equal(manifestBinding.value, manifestText);
  assert.deepEqual(readdirSync(directory), ["run.json"]);
} else refuse();

const database = directory + "/journal.sqlite";
const startGate = directory + "/start";
const releaseGate = directory + "/release";
const claim = payloadDigest(Buffer.from("owned-worker-contender-claim"));
const payload = Buffer.from(JSON.stringify({ request: { kind: "bootstrap" } }));
const assertChildRun = () => revalidateChild(childBinding);

if (mode === "owner") {
  assertChildRun();
  childBinding.journal = createJournalBinding(database);
  assertChildRun();
  const startPermission = once(process.stdin, "data", { signal: AbortSignal.timeout(10_000) });
  writeSync(1, JSON.stringify({ kind: "owner-journal", identity: currentProcessIdentity(), journal: childBinding.journal }) + "\n");
  await startPermission;
  assertChildRun();
  const supervisor = await DockerWorkerSupervisor.start(database);
  const original = SupervisorJournal.prototype.attach;
  SupervisorJournal.prototype.attach = function (lease, container) {
    assertChildRun();
    writeSync(1, JSON.stringify({ kind: "owner-window", lease, container }) + "\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20_000);
    assertChildRun();
    return original.call(this, lease, container);
  };
  const executionPermission = once(process.stdin, "data", { signal: AbortSignal.timeout(10_000) });
  writeSync(1, JSON.stringify({ kind: "owner-ready", identity: currentProcessIdentity() }) + "\n");
  await executionPermission;
  assertChildRun();
  await supervisor.execute(payload, claim, AbortSignal.timeout(30_000));
  throw new Error("The owned coordinator was not interrupted.");
} else if (mode === "contender-a" || mode === "contender-b") {
  assert.match(targetLease ?? "", /^[a-f0-9]{32}$/u);
  assert.match(targetContainer ?? "", /^[a-f0-9]{64}$/u);
  const original = SupervisorJournal.prototype.recordRemovalTarget;
  SupervisorJournal.prototype.recordRemovalTarget = function (lease, container, token) {
    assertChildRun();
    if (lease === targetLease && container === targetContainer && token) {
      const row = this.get(lease);
      assert.equal(row?.state, "removing");
      assert.equal(row.token, token);
      assert.deepEqual(JSON.parse(row.recovery), currentProcessIdentity());
      const otherToken = token === "f".repeat(32) ? "e".repeat(32) : "f".repeat(32);
      assertChildRun();
      assert.equal(original.call(this, lease, container, otherToken), false);
      assertChildRun();
      assert.equal(this.finish(lease, otherToken), false);
      writeSync(1, JSON.stringify({ kind: "winner-held", identity: currentProcessIdentity(), wrong_token_fenced: true }) + "\n");
      waitFile(releaseGate);
      assertChildRun();
    }
    assertChildRun();
    return original.call(this, lease, container, token);
  };
  writeSync(1, JSON.stringify({ kind: "ready", identity: currentProcessIdentity() }) + "\n");
  waitFile(startGate);
  assertChildRun();
  try {
    await DockerWorkerSupervisor.start(database);
    writeSync(1, JSON.stringify({ kind: "winner-complete" }) + "\n");
  } catch (error) {
    // Negative journal checks below must call the real method, not the pause hook.
    SupervisorJournal.prototype.recordRemovalTarget = original;
    assert.equal(error.message, "Another supervisor retains an active worker.");
    assertChildRun();
    const journal = new SupervisorJournal(database);
    try {
      assertChildRun();
      const row = journal.get(targetLease);
      assert.equal(row?.state, "removing");
      assert.match(row.token ?? "", /^[a-f0-9]{32}$/u);
      const ownToken = row.token === "d".repeat(32) ? "c".repeat(32) : "d".repeat(32);
      assertChildRun(); assert.equal(journal.claimRecovery(targetLease, ownToken), false);
      assertChildRun(); assert.equal(journal.recordRemovalTarget(targetLease, targetContainer, ownToken), false);
      assertChildRun(); assert.equal(journal.finish(targetLease, ownToken), false);
      assertChildRun(); assert.equal(journal.recordRemovalTarget(targetLease, targetContainer, row.token), false);
      assertChildRun(); assert.equal(journal.finish(targetLease, row.token), false);
      writeSync(1, JSON.stringify({ kind: "loser-denied", claim_fenced: true, target_fenced: true, finish_fenced: true }) + "\n");
    } finally { journal.close(); }
  }
} else {
  assert.equal(mode, undefined);
  const assertOwnedScratch = () => {
    assert.equal(realpathSync(directory), directory);
    const stat = markerStat(directory, true, 0o700);
    assert.equal(stat.dev, scratchStat.dev);
    assert.equal(stat.ino, scratchStat.ino);
    assert.deepEqual(readMarkerBinding(join(directory, "run.json")), manifestBinding);
    assert.deepEqual(currentProcessIdentity(), parentIdentity);
  };
  assertOwnedScratch();
  directChecks();
  const wrongToken = tokens.owner === "0".repeat(64) ? "1".repeat(64) : "0".repeat(64);
  expectRefusal("owner", childEnvironment(directory, wrongToken));
  for (const name of ["contender-a", "contender-b"]) expectRefusal(name, childEnvironment(directory, tokens[name]));
  const helper = `const {spawnSync}=require('node:child_process');
    const r=spawnSync(process.execPath,['--disable-warning=ExperimentalWarning',process.argv[1],'owner'],{env:process.env,encoding:'utf8',timeout:5000});
    process.stdout.write(JSON.stringify({status:r.status,signal:r.signal,stdout:r.stdout,stderr:r.stderr}));`;
  const indirect = spawnSync(process.execPath, ["--eval", helper, script],
    { env: childEnvironment(directory, tokens.owner), encoding: "utf8", timeout: 10_000 });
  assert.ifError(indirect.error);
  assert.equal(indirect.status, 0);
  assert.equal(indirect.stderr, "");
  assert.deepEqual(JSON.parse(indirect.stdout), { status: 2, signal: null, stdout: "", stderr: refusal });
  const sentinel = "owned-preexisting-journal-sentinel";
  writeFileSync(database, sentinel, { flag: "wx", mode: 0o600 });
  assert.equal(readFileSync(database, "utf8"), sentinel);
  expectRefusal("owner", childEnvironment(directory, tokens.owner));
  assert.equal(readFileSync(database, "utf8"), sentinel);
  unlinkSync(database);
  assert.equal(existsSync(database), false);
  assertOwnedScratch();
  assert.deepEqual(readdirSync(directory), ["run.json"]);
  const pin = JSON.parse(readFileSync(new URL("../engine/native-worker-image.json", import.meta.url), "utf8"));
  assert.match(pin.image, /^sha256:[a-f0-9]{64}$/u);
  const docker = (...args) => {
    const result = spawnSync("/usr/bin/docker", ["--config", "/nonexistent/zirp-docker-config",
      "--host", "unix:///var/run/docker.sock", ...args], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 5_000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    return result.stdout.trim();
  };
  const children = new Set();
  let journalBinding;
  const launch = (childMode, lease, container) => {
    const args = ["--disable-warning=ExperimentalWarning", fileURLToPath(import.meta.url), childMode];
    if (lease) args.push(lease, container);
    const child = spawn(process.execPath, args, { stdio: ["pipe", "pipe", "pipe"],
      env: childEnvironment(directory, tokens[childMode], childMode === "owner" ? undefined : journalBinding) });
    children.add(child);
    child.once("close", () => children.delete(child));
    let errors = "";
    child.stderr.setEncoding("utf8").on("data", (part) => { errors += part; });
    const iterator = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const read = async () => {
      let timer;
      try {
        const next = await Promise.race([iterator.next(), new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Child response timed out.")), 20_000);
          timer.unref();
        })]);
        assert.equal(next.done, false, errors || "Child exited before responding.");
        assert.equal(errors, "");
        return JSON.parse(next.value);
      } finally { clearTimeout(timer); }
    };
    return { child, read };
  };
  const terminate = async (child) => {
    const closed = once(child, "close", { signal: AbortSignal.timeout(5_000) });
    assert.equal(child.kill("SIGKILL"), true);
    const [code, signal] = await closed;
    assert.equal(code, null);
    assert.equal(signal, "SIGKILL");
  };
  const find = (lease) => docker("ps", "-a", "--no-trunc", "--filter", "name=^/zirp-native-" + lease + "$", "--format", "{{.ID}}");
  let journal;
  let failure;
  let receipt;
  const assertOwnedJournal = () => {
    assertOwnedScratch();
    assert.ok(journalBinding);
    assertJournalBinding(database, journalBinding);
  };
  try {
    const owner = launch("owner");
    const created = await owner.read();
    assert.equal(created.kind, "owner-journal");
    assertOwnedScratch();
    journalBinding = parseJournalBinding(JSON.stringify(created.journal));
    assertOwnedJournal();
    const readyPromise = owner.read();
    owner.child.stdin.write("start\n");
    const ready = await readyPromise;
    assert.equal(ready.kind, "owner-ready");
    assert.deepEqual(ready.identity, created.identity);
    assertOwnedJournal();
    const priorJournalHash = sha(readFileSync(database));
    expectRefusal("owner", childEnvironment(directory, tokens.owner));
    assertOwnedJournal();
    assert.equal(sha(readFileSync(database)), priorJournalHash);
    const windowPromise = owner.read();
    owner.child.stdin.write("go\n");
    const window = await windowPromise;
    assert.equal(window.kind, "owner-window");
    assert.match(window.lease, /^[a-f0-9]{32}$/u);
    assert.match(window.container, /^[a-f0-9]{64}$/u);
    assertOwnedJournal();
    journal = new SupervisorJournal(database);
    const initial = journal.get(window.lease);
    assert.equal(initial.state, "intent");
    assert.equal(initial.confirmed, 0);
    assert.equal(initial.container, null);
    assert.equal(initial.image, pin.image);
    assert.equal(initial.claim_digest, claim);
    assert.equal(find(window.lease), window.container);
    const [inspected] = JSON.parse(docker("inspect", window.container));
    assert.equal(confinedContainer(inspected, initial, window.container), true);
    await terminate(owner.child);
    assert.equal(processGone(ready.identity, currentProcessIdentity()), true);

    assertOwnedJournal();
    const first = launch("contender-a", window.lease, window.container);
    const second = launch("contender-b", window.lease, window.container);
    const [firstReady, secondReady] = await Promise.all([first.read(), second.read()]);
    assert.equal(firstReady.kind, "ready");
    assert.equal(secondReady.kind, "ready");
    assert.notEqual(firstReady.identity.pid, secondReady.identity.pid);
    const firstResult = first.read();
    const secondResult = second.read();
    const start = performance.now();
    writeFileSync(startGate, "go", { flag: "wx" });
    assert.equal(readFileSync(startGate, "utf8"), "go");
    const results = await Promise.all([firstResult, secondResult]);
    const held = results.findIndex((result) => result.kind === "winner-held");
    const denied = results.findIndex((result) => result.kind === "loser-denied");
    assert.ok(held >= 0 && denied >= 0 && held !== denied);
    assert.equal(results[held].wrong_token_fenced, true);
    assert.equal(results[denied].claim_fenced, true);
    assert.equal(results[denied].target_fenced, true);
    assert.equal(results[denied].finish_fenced, true);
    const winner = held === 0 ? first : second;
    const winnerIdentity = held === 0 ? firstReady.identity : secondReady.identity;
    assert.deepEqual(results[held].identity, winnerIdentity);
    assertOwnedJournal();
    const during = journal.get(window.lease);
    assert.equal(during.state, "removing");
    assert.equal(during.container, null);
    assert.deepEqual(JSON.parse(during.recovery), winnerIdentity);
    assert.equal(processGone(winnerIdentity, currentProcessIdentity()), false);
    assert.equal(find(window.lease), window.container);
    const [stillPresent] = JSON.parse(docker("inspect", window.container));
    assert.equal(confinedContainer(stillPresent, during, window.container), true);
    const afterDenial = Math.round(performance.now() - start);

    const completion = winner.read();
    writeFileSync(releaseGate, "go", { flag: "wx" });
    assert.equal(readFileSync(releaseGate, "utf8"), "go");
    assert.equal((await completion).kind, "winner-complete");
    assert.equal(find(window.lease), "");
    assertOwnedJournal();
    const finished = journal.get(window.lease);
    assert.equal(finished.state, "reaped");
    assert.equal(finished.confirmed, 1);
    assert.equal(finished.container, window.container);
    assertOwnedJournal();
    const rows = journal.rows();
    assert.ok(rows.length >= 3);
    assert.ok(rows.every((row) => row.state === "reaped" && row.confirmed === 1));
    receipt = { fixed_worker_image: pin.image, unauthorised_direct_attempts_refused: 6,
      wrong_token_refused: true, wrong_parent_refused: true, preexisting_journal_refused: true,
      repeated_owner_refused: true, ready_contenders: 2, winning_claimants: 1,
      loser_refused: true, loser_claim_and_target_fenced: true, winner_wrong_token_fenced: true,
      owned_worker_survived_denial: true, normal_recovery_removed_worker: true,
      journal_confirmed_reaped: true, confirmed_reaped_rows: rows.length, elapsed_to_denial_ms: afterDenial };
  } catch (error) { failure = error; }
  finally {
    const cleanupErrors = [];
    for (const child of [...children]) {
      try {
        if (child.exitCode === null && child.signalCode === null) {
          const closed = once(child, "close", { signal: AbortSignal.timeout(5_000) });
          child.kill("SIGKILL");
          await closed;
        }
      } catch (error) { cleanupErrors.push(error); }
    }
    let owned = false;
    try {
      assertOwnedScratch();
      if (journalBinding) { assertOwnedJournal(); owned = true; }
      else {
        try { assertAbsent(database); }
        catch { cleanupErrors.push(new Error("Unbound rehearsal journal; cleanup refused.")); }
      }
    } catch (error) { cleanupErrors.push(error); }
    if (owned && !journal) {
      try { journal = new SupervisorJournal(database); } catch (error) { cleanupErrors.push(error); }
    }
    if (owned && journal) {
      try {
        for (const row of journal.rows()) {
          const id = find(row.lease);
          if (!id) continue;
          assert.match(id, /^[a-f0-9]{64}$/u);
          const [inspected] = JSON.parse(docker("inspect", id));
          assert.equal(row.image, pin.image);
          assert.equal(row.container === null || row.container === id, true);
          assert.equal(confinedContainer(inspected, row, id), true);
          assert.equal(docker("rm", "--force", id), id);
          assert.equal(find(row.lease), "");
          cleanupErrors.push(new Error("An owned worker required forced cleanup."));
        }
      } catch (error) { cleanupErrors.push(error); }
      journal.close();
    }
    if (!owned) journal?.close();
    if (cleanupErrors.length) failure = new AggregateError([...(failure ? [failure] : []), ...cleanupErrors], "Owned worker cleanup failed or was forced.");
  }
  if (failure) throw failure;
  process.stdout.write(JSON.stringify(receipt) + "\n");
}
