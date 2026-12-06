import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

async function fixture(stage, statePath, key) {
  const { default: assert } = await import("node:assert/strict");
  const { createHash } = await import("node:crypto");
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { DatabaseSync } = await import("node:sqlite");
  const { pathToFileURL } = await import("node:url");
  const load = relative => import(pathToFileURL(join(stage, "engine", "dist", relative)).href);
  const [
    { TurnService }, { SQLiteTurns }, { createNativeFixtureExecutor }, { decodePortable }, { nativePayload, validateCheckpoint },
  ] = await Promise.all([
    load("turn/service.js"), load("turn/sqlite-turns.js"), load("native/executor.js"), load("fixture/portable-session.js"),
    load("native/checkpoint.js"),
  ]);

  const sourceRevision = "a92d59bf4db86c1dbc09da3a4d7500465898dc99";
  const fixtureDigest = "96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b";
  const adapter = "dcd0848a105798679f43c542a8402ea4df28cd1b7ced4aea843f2251430b4e49";
  const digest = bytes => createHash("sha256").update(bytes).digest("hex");
  const inventory = JSON.parse(readFileSync(join(stage, "package-files.json"), "utf8"));
  assert.equal(inventory.source_revision, sourceRevision);
  assert.equal(inventory.files.length, 82);
  for (const entry of inventory.files) {
    const bytes = readFileSync(join(stage, entry.path));
    assert.equal(bytes.length, entry.size);
    assert.equal(digest(bytes), entry.sha256);
  }
  for (const [name, release] of [
    ["@modelcontextprotocol/core", "2.4.0"], ["@modelcontextprotocol/server", "2.4.0"], ["jose", "6.2.13"], ["zod", "4.6.7"],
  ]) {
    const pkg = JSON.parse(readFileSync(join(stage, "engine/node_modules", name, "package.json"), "utf8"));
    assert.equal(pkg.version, release);
  }
  const story = readFileSync(join(stage, "tests/fixtures/zmachine/fixture.z5"));
  assert.equal(digest(story), fixtureDigest);
  const owner = "owner:g6-portability-rehearsal";
  const store = new SQLiteTurns(statePath);
  const service = new TurnService(store, createNativeFixtureExecutor(), Date.now, undefined, "native-z5", { key });
  const selection = head => ({ owner_id: owner, session_id: head.session_id, branch_id: head.branch_id });
  function take(result) {
    assert.ok(result.ok, JSON.stringify(result.error));
    return result.value;
  }

  async function source() {
    const launch = take(service.uploadPrivateStory(owner, "open", story));
    const draft = take(await service.openFixture(owner, launch));
    const access = selection(draft.head);
    const request = { ...draft.head, request_id: "request:migration-rehearsal-directive" };
    const text = "Set the room label to Lantern Room.";
    const source_ref = take(service.recordFixtureSource(owner, { ...request, purpose: "initial", text }));
    const { compiler } = take(service.fixtureCompilerContext(access, source_ref, { request_id: request.request_id }));
    const version = "1.0.0";
    const interpretation = {
      version,
      context_digest: compiler.context_digest,
      clauses: [{
        id: "label",
        quote: text,
        source: { source_id: compiler.source_id, start: 0, end: [...text].length },
        entries: [{ kind: "assignment", entity_id: "remix:room", field: "presentation:label", value: "Lantern Room" }],
      }],
    };
    const action = { kind: "directive", source_ref };
    const inactive = take(service.prepareFixture(access, request, { ...action, interpretation }, true));
    assert.equal(inactive.kind, "inactive");
    const stage = take(service.selectFixtureSubset(owner, {
      source_ref, proposal_digest: inactive.proposal.digest, clause_ids: ["label"],
    }));
    assert.equal(stage.kind, "prepared");
    take(service.browser.confirm(owner, stage.handle.candidate_id, stage.diff_digest));
    take(await service.commitFixture(access, request, action, stage.handle.candidate_id, stage.diff_digest, true));

    await play(access, "request:migration-rehearsal-menu", { kind: "line", text: "menu" });
    const current = take(service.readFixture(access));
    assert.equal(current.pending_input, "character");
    const image = store.head(access);
    assert.equal(image.checkpoint.adapter_build, adapter);
    const save = take(service.recovery.save(owner, { ...current.head, request_id: "request:migration-rehearsal-save" }));
    const grant = take(service.authorizePrivateDownload(access, save.save_id));
    const bytes = take(service.exportPrivateSession(access, save.save_id, grant));
    assert.ok(bytes.length > 0 && bytes.length < 1024 * 1024);
    const payload = decodePortable(bytes, owner, key);
    assert.ok(payload && payload.length >= 2);
    assert.deepEqual(payload.at(-1).image, image);
    return { access, image, bytes };
  }

  async function play(access, request_id, input) {
    const { head } = take(service.readFixture(access));
    const request = { ...head, request_id };
    const action = { kind: "play", input };
    const stage = take(service.prepareFixture(access, request, action, true));
    assert.equal(stage.kind, "prepared");
    const committed = take(await service.commitFixture(access, request, action, stage.handle.candidate_id, stage.diff_digest, true));
    assert.equal(committed.receipt.in_fiction_result, "success");
    return committed;
  }

  function snapshot() {
    const db = new DatabaseSync(statePath, { readOnly: true });
    try {
      assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
      return {
        heads: db.prepare("SELECT * FROM heads ORDER BY branch").all(),
        checkpoints: db.prepare("SELECT * FROM checkpoints ORDER BY id").all(),
        requests: db.prepare("SELECT * FROM requests ORDER BY id").all(),
        events: db.prepare("SELECT * FROM events ORDER BY id").all(),
        imports: db.prepare("SELECT * FROM private_imports ORDER BY id").all(),
        stories: db.prepare("SELECT * FROM private_stories ORDER BY branch").all(),
        uploads: db.prepare("SELECT * FROM private_uploads ORDER BY id").all(),
      };
    } finally { db.close(); }
  }

  async function verifyPeer(local, peerArchive, peerNode) {
    const foreignHistory = decodePortable(peerArchive, owner, key);
    assert.ok(foreignHistory && foreignHistory.length >= 2, "Signed package must authenticate for the same synthetic owner.");
    const foreign = foreignHistory.at(-1).image;
    assert.equal(foreign.checkpoint.story_sha256, fixtureDigest);
    assert.equal(foreign.checkpoint.runtime_build, local.image.checkpoint.runtime_build);
    assert.equal(foreign.checkpoint.adapter_build, adapter);
    assert.equal(foreign.checkpoint.native_state.pending_input.kind, "character");
    const payload = nativePayload.parse(foreign.native);
    assert.equal(payload.checkpoint.identity.platform, process.platform);
    assert.equal(payload.checkpoint.identity.arch, process.arch);
    assert.equal(payload.checkpoint.identity.nodeVersion, peerNode);
    const resident = nativePayload.parse(local.image.native).checkpoint.identity;
    assert.equal(resident.nodeVersion, process.versions.node);
    assert.equal(resident.v8Version, process.versions.v8);
    assert.notEqual(peerNode, resident.nodeVersion);
    assert.notEqual(payload.checkpoint.identity.v8Version, resident.v8Version);
    assert.throws(() => validateCheckpoint(payload.checkpoint, fixtureDigest), { code: "E_RUNTIME" });
    const upload = take(service.uploadPrivateStory(owner, "combined", story));
    const initial = snapshot();
    assert.equal(initial.heads.length, 1);
    assert.equal(initial.uploads.length, 1);
    const rejected = await service.importPrivateSession(owner, upload, "request:foreign-identity", peerArchive);
    assert.ok(!rejected.ok);
    assert.equal(rejected.error.status, "VALIDATION_FAILED");
    assert.equal(rejected.error.retry, "none");
    assert.deepEqual(snapshot(), initial);
    assert.deepEqual(await service.importPrivateSession(owner, upload, "request:foreign-identity", peerArchive), rejected);
    assert.deepEqual(snapshot(), initial);

    const compatible = take(await service.importPrivateSession(owner, upload, "request:compatible-identity", local.bytes));
    assert.equal(compatible.status, "IMPORTED");
    assert.deepEqual(take(await service.importPrivateSession(owner, upload, "request:compatible-identity", local.bytes)), compatible);
    const primary = selection(compatible.head);
    const imported = store.head(primary);
    assert.notEqual(imported.checkpoint.generation_id, local.image.checkpoint.generation_id);
    assert.deepEqual(imported.native, local.image.native);
    assert.deepEqual(imported.snapshot.policy, local.image.snapshot.policy);
    assert.deepEqual(imported.snapshot.world, local.image.snapshot.world);
    assert.deepEqual(imported.checkpoint.clocks, local.image.checkpoint.clocks);
    const shown = snapshot();
    assert.equal(shown.imports.length, initial.imports.length + 1);
    assert.equal(shown.heads.length, initial.heads.length + 1);
    assert.equal(shown.uploads.length, 0);

    const choice = { kind: "character", value: "a" };
    const before = await play(local.access, "request:original-character", choice);
    const after = await play(primary, "request:imported-character", choice);
    assert.equal(after.receipt.time_cost, 1);
    assert.deepEqual(after.receipt.native_output, before.receipt.native_output);
    assert.deepEqual(store.head(primary).native, store.head(local.access).native);
    return {
      platform: process.platform, architecture: process.arch, peer_node: peerNode, node: process.versions.node,
      peer_v8: payload.checkpoint.identity.v8Version, v8: process.versions.v8,
      runtime_build: local.image.checkpoint.runtime_build, adapter_build: adapter, fixture_sha256: fixtureDigest,
      signature_and_same_owner_story_verified: true, underlying_codec: "E_RUNTIME", import_status: rejected.error.status,
      import_retry: rejected.error.retry, inspected_sqlite_rows_unchanged: true, foreign_import_replayed_as_denial: true,
      same_upload_compatible_import_succeeded: true, new_generation: true, compatible_character_replay_matched: true,
    };
  }
  function reopenSource(access, bytes) {
    const history = decodePortable(bytes, owner, key);
    assert.ok(history && history.length >= 2);
    const image = store.head(access);
    assert.deepEqual(image, history.at(-1).image);
    return { access, image, bytes };
  }
  return { source, reopenSource, verifyPeer, close: () => service.close() };
}

const artifactDigest = "876bcc47b1fb1aa5d41c9afd2bd160cacefd7cd0f7f8743ea4b7a6eb96f77381";
const localFile = fileURLToPath(import.meta.url);

function checked(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8", windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 90000, ...options,
  });
  assert.ifError(result.error);
  if (result.status !== 0 || result.stderr.trim()) {
    const error = result.stderr.trim().split(/\r?\n/u).slice(0, 10).join("\n");
    throw new Error(command + " returned " + result.status + (error ? "\n" + error : ""));
  }
  return result.stdout.trim();
}

async function fixtureChild(phase, stage, store) {
  assert.ok(["create", "verify"].includes(phase));
  assert.equal(process.platform, "win32");
  assert.equal(process.arch, "x64");
  assert.ok(["v24.13.0", "v26.0.0"].includes(process.version));
  const request = JSON.parse(readFileSync(0, "utf8"));
  const key = Buffer.from(request.syntheticKey, "hex");
  assert.equal(key.length, 32);
  const trial = await fixture(stage, store, key);
  try {
    if (phase === "create") {
      const local = await trial.source();
      console.log(JSON.stringify({ encoded: local.bytes.toString("base64"), access: local.access }));
      return;
    }
    const local = trial.reopenSource(request.local.access, Buffer.from(request.local.encoded, "base64"));
    const result = await trial.verifyPeer(local, Buffer.from(request.peerSave, "base64"), request.peerNode);
    console.log(JSON.stringify(result));
  } finally {
    trial.close();
    key.fill(0);
  }
}

async function main(archiveInput, npmInput, node26Input) {
  assert.ok(archiveInput && npmInput && node26Input, "Supply the service archive, npm 11.12.1 CLI, and Node 26.0.0 executable.");
  const [archive, npmCli, node26] = [archiveInput, npmInput, node26Input].map(input => realpathSync(input));
  assert.equal(process.platform, "win32");
  assert.equal(process.arch, "x64");
  assert.equal(process.version, "v24.13.0");
  assert.equal(checked(node26, ["-p", "process.platform+':'+process.arch+':'+process.version"]), "win32:x64:v26.0.0");
  assert.equal(checked(process.execPath, [npmCli, "--version"]), "11.12.1");
  assert.equal(artifactDigest, createHash("sha256").update(readFileSync(archive)).digest("hex"));
  const parent = realpathSync(tmpdir());
  const scratch = realpathSync(mkdtempSync(join(parent, "zirp-g6-node-portability-")));
  assert.equal(dirname(scratch), parent);
  assert.match(basename(scratch), /^zirp-g6-node-portability-[A-Za-z0-9]+$/u);
  const key = randomBytes(32);
  const result = [];
  try {
    const stage = join(scratch, "service");
    mkdirSync(stage);
    checked("tar", ["-xf", archive, "-C", stage]);
    checked(process.execPath, [npmCli, "--prefix", join(stage, "engine"), "ci", "--offline", "--omit=dev",
      "--ignore-scripts", "--no-audit", "--no-fund"]);
    const runtimes = [
      { executable: process.execPath, node: process.versions.node, store: join(scratch, "node24.sqlite") },
      { executable: node26, node: "26.0.0", store: join(scratch, "node26.sqlite") },
    ];
    function trial(runtime, phase, data = {}) {
      const request = JSON.stringify({ syntheticKey: key.toString("hex"), ...data });
      return JSON.parse(checked(runtime.executable, ["--disable-warning=ExperimentalWarning", localFile,
        "--fixture-child", phase, stage, runtime.store], { input: request }));
    }
    const origins = runtimes.map(runtime => trial(runtime, "create"));
    for (const [index, runtime] of runtimes.entries()) {
      const peer = 1 - index;
      const observed = trial(runtime, "verify", {
        local: origins[index], peerSave: origins[peer].encoded, peerNode: runtimes[peer].node,
      });
      assert.equal(observed.node, runtime.node);
      assert.equal(observed.peer_node, runtimes[peer].node);
      assert.ok(observed.inspected_sqlite_rows_unchanged && observed.compatible_character_replay_matched);
      result.push(observed);
    }
  } finally {
    key.fill(0);
    assert.equal(dirname(realpathSync(scratch)), parent);
    rmSync(scratch, { recursive: true });
    assert.equal(existsSync(scratch), false);
  }
  console.log(JSON.stringify({ archive_sha256: artifactDigest, npm: "11.12.1",
    observations: result, test_stores_removed: true, synthetic_payloads_retained: false }));
}

if (process.argv[2] === "--fixture-child") {
  await fixtureChild(...process.argv.slice(3));
} else {
  await main(...process.argv.slice(2));
}
