import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer as createHttpsServer, request as httpsRequest } from "node:https";
import { createConnection, createServer } from "node:net";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const version = "1.0.0";
const subject = "local-fixture-owner";
const client = "local-fixture-browser";
const supervisorProfile = "docker-linux-v1";
const expectedStory = "96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b";

async function seededWorkerDiagnostic(stage) {
  const native = join(stage, "engine/dist/native");
  const { nativeWorkerOptions } = await import(pathToFileURL(join(native, "executor.js")).href);
  const story = readFileSync(join(stage, "tests/fixtures/zmachine/fixture.z5"));
  assert.equal(createHash("sha256").update(story).digest("hex"), expectedStory);
  const probe = (request) => {
    const result = spawnSync(process.execPath, [...nativeWorkerOptions, join(native, "worker.js")], {
      cwd: stage, env: {}, windowsHide: true, encoding: "utf8", timeout: 5000, maxBuffer: 1024 * 1024,
      input: JSON.stringify({ request, story: story.toString("base64") }),
    });
    const code = result.error?.code ?? /\b(?:E_NATIVE|ENOENT|EPERM|EACCES|ERR_[A-Z_]+)\b/u.exec(result.stderr ?? "")?.[0];
    const evidence = { exit: result.status, code, stderr: Boolean(result.stderr), response: Boolean(result.stdout) };
    return result.status === 0 && !result.stderr
      ? { evidence, output: JSON.parse(result.stdout) }
      : { evidence };
  };
  const bootstrap = probe({ kind: "bootstrap" });
  if (!bootstrap.output) return { bootstrap: bootstrap.evidence };
  const verify = probe({ kind: "verify", checkpoint: bootstrap.output.checkpoint });
  return {
    bootstrap: bootstrap.evidence, verify: verify.evidence,
    story_matches: bootstrap.output.identity?.story_sha256 === expectedStory,
    fingerprint_matches: bootstrap.output.fingerprint === verify.output?.fingerprint,
    checkpoint_matches: JSON.stringify(bootstrap.output.checkpoint) === JSON.stringify(verify.output?.checkpoint),
  };
}

function opensslPath() {
  if (process.env.ZIRP_TEST_OPENSSL) return process.env.ZIRP_TEST_OPENSSL;
  if (process.platform === "win32") {
    const git = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
    if (!git.error && git.status === 0) {
      const candidate = resolve(git.stdout.trim(), "../../..", "usr/bin/openssl.exe");
      if (existsSync(candidate)) return candidate;
    }
  }
  return "openssl";
}

function makeCertificate(scratch) {
  const certificate = join(scratch, "loopback-ca.pem");
  const key = join(scratch, "loopback-key.pem");
  const config = join(scratch, "loopback-openssl.cnf");
  writeFileSync(config, "[req]\ndistinguished_name=subject\n[subject]\n");
  const command = spawnSync(opensslPath(), [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-config", config,
    "-keyout", key, "-out", certificate, "-subj", "/CN=127.0.0.1",
    "-addext", "subjectAltName=IP:127.0.0.1", "-addext", "basicConstraints=critical,CA:TRUE",
  ], { encoding: "utf8", windowsHide: true });
  if (command.error || command.status !== 0) {
    throw new Error("Could not generate the disposable loopback certificate: " +
      (command.error?.message || command.stderr?.trim() || command.status));
  }
  return { certificate, key, ca: readFileSync(certificate) };
}

async function freePort() {
  const server = createServer();
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  await new Promise((done, reject) => server.close((error) => error ? reject(error) : done()));
  return address.port;
}

async function bounded(promise, description) {
  let timer;
  try {
    return await Promise.race([
      promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(description + " timed out.")), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function closedPort(port) {
  await new Promise((done, reject) => {
    const connection = createConnection({ host: "127.0.0.1", port });
    connection.setTimeout(1000, () => { connection.destroy(); reject(new Error("Listener closure check timed out.")); });
    connection.once("connect", () => { connection.destroy(); reject(new Error("Disposable listener remains open.")); });
    connection.once("error", (error) => error.code === "ECONNREFUSED" ? done() : reject(error));
  });
}

function signJwt(privateKey, issuer, audience, extra = {}) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const header = encode({ alg: "RS256", kid: "local-signing-key", typ: "JWT" });
  const claims = encode({ iss: issuer, aud: audience, sub: subject, iat: now, exp: now + 300, ...extra });
  const signed = header + "." + claims;
  return signed + "." + sign("RSA-SHA256", Buffer.from(signed), privateKey).toString("base64url");
}

function authorize(url, ca) {
  return new Promise((done, reject) => {
    const request = httpsRequest(url, { ca }, (response) => {
      response.resume();
      response.once("end", () => done({ status: response.statusCode, location: response.headers.location }));
    });
    request.once("error", reject);
    request.setTimeout(5000, () => request.destroy(new Error("Test identity provider timed out.")));
    request.end();
  });
}

function publishedImage(database) {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const row = db.prepare("SELECT body FROM checkpoints JOIN heads ON checkpoints.id=heads.checkpoint").get();
    assert.equal(typeof row?.body, "string");
    return JSON.parse(row.body);
  } finally {
    db.close();
  }
}

function readSupervisionEvidence(database) {
  const journal = new DatabaseSync(database + ".native-workers", { readOnly: true });
  try {
    const { total, reaped } = journal.prepare("SELECT COUNT(*) AS total, " +
      "COUNT(*) FILTER (WHERE state = 'reaped' AND confirmed = 1) AS reaped FROM launches").get();
    assert.ok(total > 0, "Supervised rehearsal must launch a native worker.");
    assert.equal(reaped, total, "Every supervised launch must have a confirmed cleanup record.");
    return { profile: supervisorProfile, completed_worker_launches: total };
  } finally {
    journal.close();
  }
}

export async function runCompiledRestore(stage, scratch, afterReady = () => {}, options = {}) {
  if (options.supervisedNative === true) {
    assert.equal(readdirSync(scratch).length, 0, "Use an empty scratch directory for the supervised rehearsal.");
  }
  const externalCertificate = options.testCertificate;
  const { certificate, key, ca } = externalCertificate
    ? { ...externalCertificate, ca: readFileSync(externalCertificate.certificate) } : makeCertificate(scratch);
  const betaStory = options.genericBetaStory;
  const betaEdit = options.genericBetaEdit;
  assert.ok((!betaStory && !betaEdit) || options.supervisedNative === true, "The packaged generic beta must use the supervised worker.");
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "local-signing-key", alg: "RS256", use: "sig" };
  let servicePort;
  let origin;
  const audience = "https://fixture.invalid/resource";
  let issuer;
  const codes = new Map();
  const identity = createHttpsServer({ key: readFileSync(key), cert: ca }, async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", issuer);
      if (request.method === "GET" && url.pathname === "/authorize") {
        const redirect = url.searchParams.get("redirect_uri");
        const state = url.searchParams.get("state");
        const nonce = url.searchParams.get("nonce");
        const challenge = url.searchParams.get("code_challenge");
        assert.equal(redirect, origin + "/oauth/callback");
        assert.equal(url.searchParams.get("client_id"), client);
        assert.equal(url.searchParams.get("code_challenge_method"), "S256");
        assert.ok(state && nonce && challenge);
        const code = randomUUID();
        codes.set(code, { nonce, challenge });
        const callback = new URL(redirect);
        callback.search = new URLSearchParams({ code, state, iss: issuer }).toString();
        response.writeHead(302, { location: callback.href });
        response.end();
        return;
      }
      if (request.method === "POST" && url.pathname === "/token") {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        assert.ok(body.length <= 16_384);
        const params = new URLSearchParams(body.toString("utf8"));
        const code = params.get("code");
        const flow = code && codes.get(code);
        assert.ok(flow);
        codes.delete(code);
        assert.equal(params.get("grant_type"), "authorization_code");
        assert.equal(params.get("client_id"), client);
        assert.equal(params.get("redirect_uri"), origin + "/oauth/callback");
        const verifier = params.get("code_verifier");
        assert.ok(verifier);
        assert.equal(createHash("sha256").update(verifier).digest("base64url"), flow.challenge);
        const token = signJwt(privateKey, issuer, client, { nonce: flow.nonce });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ id_token: token }));
        return;
      }
      response.writeHead(404);
      response.end();
    } catch {
      response.writeHead(400);
      response.end();
    }
  });
  let identityPort;
  let child;
  let childClosed;
  let serviceReady = false;
  try {
    await new Promise((done, reject) => {
      identity.once("error", reject);
      identity.listen(0, "127.0.0.1", done);
    });
    const address = identity.address();
    assert.ok(address && typeof address === "object");
    identityPort = address.port;
    servicePort = await freePort();
    origin = `http://127.0.0.1:${servicePort}`;
    issuer = `https://127.0.0.1:${identityPort}/`;
    const database = join(scratch, "compiled-fixture.sqlite");
    const configPath = join(scratch, "compiled-fixture.json");
    writeFileSync(configPath, JSON.stringify({
      listen_port: servicePort, database_file: database, profile: "native-z5",
      ...(options.supervisedNative === true ? { native_worker_supervision: supervisorProfile } : {}),
      ...(betaStory || betaEdit ? { private_story_files: true, private_z5_beta: true,
        ...(betaEdit ? { in_chat_z5_upload: true } : {}), transfer_key_env: "ZIRP_TEST_TRANSFER_KEY" } : {}),
      auth: { issuer, audience, public_origin: origin, authorization_endpoint: issuer + "authorize",
        token_endpoint: issuer + "token", browser_client_id: client, subjects: [subject], jwks: { keys: [jwk] } },
    }));
    let stderr = "";
    const testTransferKey = randomUUID().replaceAll("-", "").repeat(2);
    const startService = async () => {
      child = spawn(process.execPath, ["--no-warnings", join(stage, "engine/dist/mcp/start.js"), configPath], {
        cwd: stage, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
        env: { ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), NODE_EXTRA_CA_CERTS: certificate,
          ...(betaStory || betaEdit ? { ZIRP_TEST_TRANSFER_KEY: testTransferKey } : {}) },
      });
      stderr = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      childClosed = new Promise((done) => child.once("close", (code, signal) => done({ code, signal })));
      await new Promise((done, reject) => {
        const timer = setTimeout(() => reject(new Error("Compiled fixture startup timed out.")), 15_000);
        let output = "";
        child.once("error", (error) => { clearTimeout(timer); reject(error); });
        child.once("exit", () => { clearTimeout(timer); reject(new Error("Compiled fixture exited before readiness.")); });
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk) => {
          output += chunk;
          if (output.includes("Fixture native-z5 listening on loopback port")) {
            clearTimeout(timer);
            done();
          }
        });
      });
      serviceReady = true;
    };
    await startService();
    afterReady();

    const get = (path, headers = {}) => fetch(origin + path, { headers, redirect: "manual", signal: AbortSignal.timeout(5000) });
    const post = (path, body, cookie) => fetch(origin + path, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(5000),
      headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const metadata = await get("/.well-known/oauth-protected-resource");
    assert.equal(metadata.status, 200);
    assert.equal((await metadata.json()).resource, audience);
    assert.equal((await get("/mcp")).status, 401);
    assert.equal((await get("/session")).status, 401);
    const login = await get("/login");
    assert.equal(login.status, 302);
    const flowCookie = login.headers.getSetCookie().find((value) => value.startsWith("fixture_flow="))?.split(";")[0];
    assert.ok(flowCookie);
    const loginUrl = new URL(login.headers.get("location"));
    assert.equal(loginUrl.origin, new URL(issuer).origin);
    const authorized = await authorize(loginUrl, ca);
    assert.equal(authorized.status, 302);
    const callback = new URL(authorized.location);
    assert.equal(callback.origin, origin);
    assert.equal((await get(callback.pathname + callback.search)).status, 401);
    const signedIn = await get(callback.pathname + callback.search, { cookie: flowCookie });
    assert.equal(signedIn.status, 302);
    const sessionCookie = signedIn.headers.getSetCookie().find((value) => value.startsWith("fixture_session="))?.split(";")[0];
    assert.ok(sessionCookie);
    const session = await get("/session", { cookie: sessionCookie });
    assert.equal(session.status, 200);
    const csrf = /name="csrf" value="([^"]+)"/u.exec(await session.text())?.[1];
    assert.ok(csrf);
    const token = signJwt(privateKey, issuer, audience, { scope: "probe:read probe:import probe:stage probe:commit" });
    let rpcId = 0;
    async function rpc(method, params) {
      const response = await fetch(origin + "/mcp", {
        method: "POST", signal: AbortSignal.timeout(10_000),
        headers: { authorization: "Bearer " + token, accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
      });
      assert.equal(response.status, 200);
      const body = await response.text();
      const payload = response.headers.get("content-type")?.includes("text/event-stream")
        ? body.split("\n").find((line) => line.startsWith("data:"))?.slice(5) : body;
      assert.ok(payload);
      const value = JSON.parse(payload);
      assert.ok(value.result);
      return value.result;
    }
    const catalog = await rpc("tools/list", {});
    assert.deepEqual(catalog.tools.map((tool) => tool.name).sort(),
      [...(betaEdit ? ["append_z5_chunk", "cancel_z5_upload"] : []), "commit_turn",
        ...(betaEdit ? ["finish_z5_upload"] : []), "get_turn_context",
        ...(betaEdit ? ["get_z5_upload_status"] : []), "inspect_session", "open_story_session",
        ...(betaEdit ? ["open_z5_picker"] : []), ...(betaStory || betaEdit ? ["play_adventure_turn"] : []),
        "prepare_turn", "restore_session", "save_session", "set_input_mode"]);
    const call = async (name, args) => (await rpc("tools/call", { name, arguments: args })).structuredContent.result;
    if (betaEdit) {
      const bytes = betaEdit.story;
      const digest = createHash("sha256").update(bytes).digest("hex");
      assert.notEqual(digest, expectedStory);
      assert.equal(digest, betaEdit.expectedSha256);
      const picker = await rpc("tools/call", { name: "open_z5_picker", arguments: { version } });
      assert.equal(picker.structuredContent.result.status, "PICKER_OPEN");
      const capability = picker._meta?.upload_capability;
      assert.equal(typeof capability, "string");
      const uploadId = randomUUID();
      for (let offset = 0; offset < bytes.length; offset += 48 * 1024) {
        const chunk = bytes.subarray(offset, offset + 48 * 1024);
        const step = await call("append_z5_chunk", {
          version, upload_id: uploadId, choice: "original", sha256: digest, capability,
          size: bytes.length, offset, data: chunk.toString("base64"),
        });
        assert.equal(step.status, "UPLOAD_PROGRESS");
      }
      const openedUpload = await call("finish_z5_upload", { version, upload_id: uploadId, choice: "original", sha256: digest, capability });
      assert.equal(openedUpload.status, "ADVENTURE_OPEN");
      const originalRef = { version, ...openedUpload.adventure };
      const read = async (ref) => {
        const state = await call("get_turn_context", ref);
        assert.equal(state.status, "CONTEXT");
        return state.context;
      };
      const originalBefore = await read(originalRef);
      const editPage = await post("/beta-version", { csrf, ...openedUpload.adventure, version: "edit" }, sessionCookie);
      assert.equal(editPage.status, 303, await editPage.text());
      const modifiedPath = editPage.headers.get("location");
      assert.ok(modifiedPath);
      const modifiedParams = new URL("http://localhost" + modifiedPath).searchParams;
      const modifiedAdventure = { session_id: modifiedParams.get("session_id"), branch_id: modifiedParams.get("branch_id") };
      const modifiedRef = { version, ...modifiedAdventure };
      const draftPage = await (await get(modifiedPath, { cookie: sessionCookie })).text();
      assert.ok(!draftPage.includes('value="modified"'));
      const draftCtx = await read(modifiedRef);
      assert.equal(draftCtx.state, "draft");
      assert.equal(draftCtx.mode, "EDITOR");
      assert.deepEqual(draftCtx.operations, ["presentation.opening", "presentation.scene", "remix.entity", "remix.fact"]);
      const readBranchImage = (adventure) => {
        const db = new DatabaseSync(database, { readOnly: true });
        try {
          const row = db.prepare(
            "SELECT c.body FROM heads h JOIN checkpoints c ON h.checkpoint=c.id " +
            "WHERE json_extract(h.branch, '$[1]')=? AND json_extract(h.branch, '$[2]')=?",
          ).get(adventure.session_id, adventure.branch_id);
          assert.equal(typeof row?.body, "string");
          return JSON.parse(row.body);
        } finally {
          db.close();
        }
      };
      const origImg = readBranchImage(openedUpload.adventure);
      const request = { version, target: { ...draftCtx.head, request_id: "request:" + randomUUID() },
        action: { kind: "presentation.opening", name: "Twilight Courtyard", description: "Lanterns glow softly over damp flagstones." } };
      const staged = await call("prepare_turn", request);
      assert.equal(staged.status, "PREPARED");
      const commitArgs = { ...request, candidate_id: staged.candidate_id, diff_digest: staged.diff_digest };
      assert.equal((await call("commit_turn", commitArgs)).status, "NEEDS_APPROVAL");
      assert.equal((await read(modifiedRef)).state, "draft");
      const review = await (await get("/candidate?id=" + encodeURIComponent(staged.candidate_id), { cookie: sessionCookie })).text();
      assert.ok(review.includes("Twilight Courtyard") && review.includes("Lanterns glow softly over damp flagstones."));
      assert.equal((await (await post("/approve", { csrf, candidate: staged.candidate_id, digest: staged.diff_digest }, sessionCookie)).json()).approved, true);
      const committed = await call("commit_turn", commitArgs);
      assert.equal(committed.status, "COMMITTED");
      assert.equal(committed.receipt.time_cost, 0);
      assert.equal((await post("/beta-version", { csrf, ...modifiedAdventure, version: "modified" }, sessionCookie)).status, 303);
      const playModified = await read(modifiedRef);
      assert.equal(playModified.mode, "PLAY");
      assert.deepEqual(playModified.opening_presentation, { owner: "remix", active: true, name: "Twilight Courtyard", description: "Lanterns glow softly over damp flagstones." });
      assert.equal(playModified.clocks, null);
      const modifiedHtml = await (await get(modifiedPath, { cookie: sessionCookie })).text();
      assert.ok(modifiedHtml.includes("Twilight Courtyard") && modifiedHtml.includes("Lanterns glow softly over damp flagstones."));
      const modImg = readBranchImage(modifiedAdventure);
      assert.deepEqual(modImg.native, origImg.native);
      assert.deepEqual(modImg.checkpoint.clocks, origImg.checkpoint.clocks);
      assert.deepEqual(await read(originalRef), originalBefore);
      const openingSave = await call("save_session", { version, target: { ...playModified.head, request_id: "request:" + randomUUID() } });
      assert.equal(openingSave.status, "SAVED");
      const moved = await call("play_adventure_turn", { version, target: { ...playModified.head, request_id: "request:" + randomUUID() },
        action: { kind: "play", input: { kind: "line", text: betaEdit.moveCommand } } });
      assert.equal(moved.status, "COMMITTED");
      const afterMove = await read(modifiedRef);
      assert.equal(afterMove.opening_presentation, undefined);
      assert.ok(!(await (await get(modifiedPath, { cookie: sessionCookie })).text()).includes("Twilight Courtyard"));
      child.kill();
      assert.deepEqual(await bounded(childClosed, "Stop beta edit service before resume"), { code: 0, signal: null });
      await closedPort(servicePort);
      await startService();
      rpcId = 0;
      const loaded = await post("/beta-load", { csrf, ...afterMove.head, request_id: "request:" + randomUUID(), save_id: openingSave.save_id }, sessionCookie);
      assert.equal(loaded.status, 303, await loaded.text());
      const restored = await read(modifiedRef);
      assert.deepEqual(restored.opening_presentation, { owner: "remix", active: true, name: "Twilight Courtyard", description: "Lanterns glow softly over damp flagstones." });
      const restImg = readBranchImage(modifiedAdventure);
      assert.deepEqual(restImg.native, origImg.native);
      let midGameRevisit = "skipped";
      let checkpointEdit = "skipped";
      if (betaEdit.returnCommand) {
        assert.equal((await call("play_adventure_turn", {
          version, target: { ...restored.head, request_id: "request:" + randomUUID() },
          action: { kind: "play", input: { kind: "line", text: betaEdit.moveCommand } },
        })).status, "COMMITTED");
        const movedCtx = await read(modifiedRef);
        const roomQualified = movedCtx.native_inspection?.room.status === "verified";
        if (!roomQualified) assert.equal(movedCtx.native_inspection?.room.status, "unverified");
        assert.equal((await post("/beta-version", { csrf, ...modifiedAdventure, version: "edit" }, sessionCookie)).status, 303);
        const editAnywhereCtx = await read(modifiedRef);
        assert.ok(editAnywhereCtx.operations.includes("presentation.scene") && editAnywhereCtx.operations.includes("remix.entity"));
        const sceneReq = {
          version, target: { ...editAnywhereCtx.head, request_id: "request:" + randomUUID() },
          action: { kind: "presentation.scene", name: "Rehearsal Annex", description: "Quiet stone alcove with fresh parchment." },
        };
        const sceneStage = await call("prepare_turn", sceneReq);
        assert.equal(sceneStage.status, "PREPARED");
        assert.equal((await (await post("/approve", { csrf, candidate: sceneStage.candidate_id, digest: sceneStage.diff_digest }, sessionCookie)).json()).approved, true);
        assert.equal((await call("commit_turn", { ...sceneReq, candidate_id: sceneStage.candidate_id, diff_digest: sceneStage.diff_digest })).status, "COMMITTED");
        assert.equal((await post("/beta-version", { csrf, ...modifiedAdventure, version: "modified" }, sessionCookie)).status, 303);
        assert.equal((await call("play_adventure_turn", {
          version, target: { ...(await read(modifiedRef)).head, request_id: "request:" + randomUUID() },
          action: { kind: "play", input: { kind: "line", text: betaEdit.returnCommand } },
        })).status, "COMMITTED");
        const returned = await read(modifiedRef);
        if (roomQualified) assert.equal(returned.generic_remix?.scene_presentation, undefined);
        else {
          assert.equal(returned.generic_remix?.scene_presentation?.name, "Rehearsal Annex");
          assert.ok(returned.generic_remix?.limitation?.includes("undetected move"));
        }
        const revisitMove = await call("play_adventure_turn", {
          version, target: { ...(await read(modifiedRef)).head, request_id: "request:" + randomUUID() },
          action: { kind: "play", input: { kind: "line", text: betaEdit.moveCommand } },
        });
        assert.equal(revisitMove.status, "COMMITTED");
        if (roomQualified) assert.equal(revisitMove.receipt.generic_remix?.scene_presentation?.name, "Rehearsal Annex");
        else {
          assert.equal(revisitMove.receipt.generic_remix?.scene_presentation?.name, "Rehearsal Annex");
          assert.ok(revisitMove.receipt.generic_remix?.limitation?.includes("undetected move"));
        }
        const lookModified = await call("play_adventure_turn", {
          version, target: { ...(await read(modifiedRef)).head, request_id: "request:" + randomUUID() },
          action: { kind: "play", input: { kind: "line", text: "look" } },
        });
        assert.equal(lookModified.status, "COMMITTED");
        assert.ok(lookModified.receipt.native_output.length > 0);
        const revisited = await read(modifiedRef);
        if (roomQualified) {
          assert.equal(lookModified.receipt.generic_remix?.scene_presentation?.name, "Rehearsal Annex");
          assert.equal(lookModified.receipt.generic_remix?.scene_presentation?.description, "Quiet stone alcove with fresh parchment.");
          assert.equal(revisited.generic_remix?.scene_presentation?.name, "Rehearsal Annex");
          assert.equal(revisited.generic_remix?.persists_on_revisit, true);
          midGameRevisit = "passed";
          checkpointEdit = "not_applicable_qualified_room";
        } else {
          assert.equal(lookModified.receipt.generic_remix?.scene_presentation?.name, "Rehearsal Annex");
          assert.equal(revisited.generic_remix?.persists_on_revisit, false);
          const preserved = readBranchImage(modifiedAdventure).generic_remix;
          assert.equal(preserved?.checkpoint_presentation?.name, "Rehearsal Annex");
          assert.equal(preserved?.checkpoint_suspended, undefined);
          midGameRevisit = "unsupported_unqualified_room";
          checkpointEdit = "passed";
        }
      }
      assert.equal(stderr.trim(), "");
      return { story_sha256: digest, picker_upload: "passed", generic_edit_opening: "passed",
        play_modified: "passed", native_turn_clears_opening: "passed", restart_and_restore_opening: "passed",
        mid_game_edit_and_revisit: midGameRevisit, checkpoint_scoped_edit: checkpointEdit,
        supervision: readSupervisionEvidence(database) };
    }
    if (betaStory) {
      const digest = createHash("sha256").update(betaStory).digest("hex");
      assert.notEqual(digest, expectedStory);
      assert.equal(digest, "1d32693f54557e40c2a196157f19565bf8cce0a8145b0666d15c2a4ed9130a96");
      const upload = await fetch(origin + "/private-story", { method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000),
        headers: { origin, cookie: sessionCookie, "content-type": "application/octet-stream", "x-csrf-token": csrf,
          "x-upload-consent": "yes", "x-upload-purpose": "beta-original", "x-import-request": randomUUID() }, body: betaStory });
      const uploaded = await upload.json();
      assert.equal(upload.status, 200, JSON.stringify(uploaded));
      const ref = { version, ...uploaded.value.original };
      const read = async () => {
        const state = await call("get_turn_context", ref);
        assert.equal(state.status, "CONTEXT");
        return state.context;
      };
      const play = async (head, text) => {
        const args = { version, target: { ...head, request_id: "request:" + randomUUID() },
          action: { kind: "play", input: { kind: "line", text } } };
        const result = await call("play_adventure_turn", args);
        assert.equal(result.status, "COMMITTED", JSON.stringify(result));
        assert.deepEqual(await call("play_adventure_turn", args), result);
        return result.receipt;
      };
      const opened = await read();
      assert.equal(opened.story_sha256, digest);
      assert.equal(opened.native.opening.command, null);
      assert.equal(opened.pending_input, "line");
      const refused = await play(opened.head, "xyzzy");
      assert.match(refused.native_output[0], /not a verb/iu);
      const saved = await read();
      const save = await call("save_session", { version, target: { ...saved.head, request_id: "request:beta-save" } });
      assert.equal(save.status, "SAVED");
      const advanced = await play(saved.head, "south");
      assert.equal(stderr.trim(), "");
      child.kill();
      const stopped = await bounded(childClosed, "Stop beta service before resume");
      assert.deepEqual(stopped, { code: 0, signal: null });
      await closedPort(servicePort);
      await startService();
      rpcId = 0;
      const resumed = await read();
      assert.deepEqual(resumed.native_latest, advanced.native_output);
      const path = "/private-session?" + new URLSearchParams(uploaded.value.original).toString();
      const listing = await get(path, { cookie: sessionCookie });
      assert.equal(listing.status, 200);
      assert.match(await listing.text(), /Load save at revision 1/u);
      const restored = await post("/beta-load", { csrf, ...resumed.head, request_id: "request:beta-load", save_id: save.save_id }, sessionCookie);
      assert.equal(restored.status, 303, await restored.text());
      const restoredState = await read();
      assert.notEqual(restoredState.head.generation_id, resumed.head.generation_id);
      assert.deepEqual(restoredState.restored_from, saved.head);
      assert.deepEqual(restoredState.native_latest, refused.native_output);
      const replay = await play(restoredState.head, "south");
      assert.deepEqual(replay.native_output, advanced.native_output);
      assert.equal(stderr.trim(), "");
      return { story_sha256: digest, raw_upload: "passed", parser_refusal: "passed", continue_after_restart: "passed",
        earlier_save_load: "passed", same_browser_and_mcp_credentials: true, persisted_progress_matches: true,
        supervision: readSupervisionEvidence(database) };
    }
    const launchResponse = await post("/fixture-launch", { csrf }, sessionCookie);
    assert.equal(launchResponse.status, 200);
    const launch = /launch:[0-9a-f-]{36}/u.exec(await launchResponse.text())?.[0];
    assert.ok(launch);
    const draft = await call("open_story_session", { version, launch_handle: launch });
    if (draft.status !== "CONTEXT" && options.supervisedNative !== true) {
      const evidence = await seededWorkerDiagnostic(stage);
      assert.fail(`Compiled seeded import returned ${draft.status}. Worker diagnostic ${JSON.stringify(evidence)}`);
    }
    assert.equal(draft.status, "CONTEXT");
    assert.equal(draft.context.state, "draft");
    assert.equal(draft.context.story_sha256, expectedStory);
    const head = draft.context.head;
    const ref = { version, session_id: head.session_id, branch_id: head.branch_id };
    const requestId = "request:compiled-initial";
    const text = "Set the room label to Lantern Room.";
    const recorded = await post("/fixture-source", { ...head, request_id: requestId, purpose: "initial", text, csrf }, sessionCookie);
    assert.equal(recorded.status, 200);
    const sourceRef = /source:[0-9a-f-]{36}/u.exec(await recorded.text())?.[0];
    assert.ok(sourceRef);
    const context = await call("get_turn_context", { ...ref, request_id: requestId, source_ref: sourceRef });
    assert.equal(context.compiler.text, text);
    const interpretation = { version, context_digest: context.compiler.context_digest, clauses: [{
      id: "label", quote: text, source: { source_id: context.compiler.source_id, start: 0, end: [...text].length },
      entries: [{ kind: "assignment", entity_id: "remix:room", field: "presentation:label", value: "Lantern Room" }],
    }] };
    const target = { ...head, request_id: requestId };
    const action = { kind: "directive", source_ref: sourceRef };
    const preparation = { version, target, action: { ...action, interpretation } };
    const inactive = await call("prepare_turn", preparation);
    assert.equal(inactive.status, "INACTIVE");
    const subset = await post("/fixture-subset", { csrf, source_ref: sourceRef,
      proposal_digest: inactive.proposal_digest, clause_ids: ["label"] }, sessionCookie);
    assert.equal(subset.status, 303);
    const staged = await call("prepare_turn", preparation);
    assert.equal(staged.status, "PREPARED");
    const initialCommit = { version, target, action, candidate_id: staged.candidate_id, diff_digest: staged.diff_digest };
    assert.equal((await call("commit_turn", initialCommit)).status, "NEEDS_APPROVAL");
    assert.equal((await call("get_turn_context", ref)).context.state, "draft");
    const candidate = await get("/candidate?id=" + encodeURIComponent(staged.candidate_id), { cookie: sessionCookie });
    assert.equal(candidate.status, 200);
    const candidateHtml = await candidate.text();
    assert.ok(candidateHtml.includes(staged.diff_digest));
    assert.ok(candidateHtml.includes("Lantern Room"));
    const approved = await post("/approve", { csrf, candidate: staged.candidate_id, digest: staged.diff_digest }, sessionCookie);
    assert.equal(approved.status, 200);
    assert.equal((await approved.json()).approved, true);
    const committed = await call("commit_turn", initialCommit);
    assert.equal(committed.status, "COMMITTED");
    assert.equal(committed.receipt.time_cost, 0);
    assert.deepEqual(await call("commit_turn", initialCommit), committed);
    const read = async () => (await call("get_turn_context", ref)).context;
    async function play(current, id, input) {
      const request = { version, target: { ...current.head, request_id: id }, action: { kind: "play", input } };
      const prepared = await call("prepare_turn", request);
      assert.equal(prepared.status, "PREPARED");
      const commit = { ...request, candidate_id: prepared.candidate_id, diff_digest: prepared.diff_digest };
      const result = await call("commit_turn", commit);
      assert.equal(result.status, "COMMITTED");
      return { request, commit, receipt: result.receipt };
    }
    async function restoreCombined(restoreArgs, saved, later, priorImage) {
      const review = await call("restore_session", restoreArgs);
      assert.equal(review.status, "NEEDS_BROWSER_CONTROL");
      const reviewUrl = new URL(review.control_url);
      assert.equal(reviewUrl.origin, origin);
      assert.equal((await get(reviewUrl.pathname + reviewUrl.search, { authorization: "Bearer " + token })).status, 401);
      const page = await get(reviewUrl.pathname + reviewUrl.search, { cookie: sessionCookie });
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.ok(html.includes(saved.pending_input));
      assert.ok(html.includes(`from world revision ${saved.head.expected_revision} and policy revision ${saved.head.expected_policy_revision}`));
      assert.ok(html.includes(`Current world revision ${later.head.expected_revision}, policy revision ${later.head.expected_policy_revision}`));
      const digest = /name="digest" value="([0-9a-f]{64})"/u.exec(html)?.[1];
      const restoreId = reviewUrl.searchParams.get("id");
      assert.ok(digest && restoreId);
      assert.equal((await post("/fixture-restore", { csrf: "invalid", id: restoreId, digest }, sessionCookie)).status, 403);
      assert.deepEqual(publishedImage(database), priorImage);
      const confirm = await post("/fixture-restore", { csrf, id: restoreId, digest }, sessionCookie);
      assert.equal(confirm.status, 200);
      assert.equal((await confirm.json()).approved, true);
      const restored = await call("restore_session", restoreArgs);
      assert.equal(restored.status, "RESTORED");
      assert.deepEqual(await call("restore_session", restoreArgs), restored);
      assert.notEqual(restored.head.generation_id, later.head.generation_id);
      assert.deepEqual(restored.restored_from, saved.head);
      return restored;
    }
    let activated = await read();
    assert.equal(activated.state, "active");
    assert.ok(activated.facts.some((fact) => fact.field === "presentation:label" && fact.value === "Lantern Room"));
    if (options.nativeRelocation) {
      const taken = await play(activated, "request:compiled-take-key", { kind: "line", text: "take brass key" });
      assert.equal(taken.receipt.in_fiction_result, "success");
      const holding = await read();
      assert.ok(holding.native.projection.inventory.some(({ name }) => name === "brass key"));
      const before = publishedImage(database);
      const saveArgs = { version, target: { ...holding.head, request_id: "request:compiled-key-save" } };
      const keySave = await call("save_session", saveArgs);
      assert.equal(keySave.status, "SAVED");
      const action = { kind: "native.relocate", item_id: `native:${expectedStory}:30`,
        destination_id: `native:${expectedStory}:27` };
      const request = { version, target: { ...holding.head, request_id: "request:compiled-relocation" }, action };
      assert.equal((await call("prepare_turn", request)).status, "NEEDS_APPROVAL");
      const mode = await post("/fixture-mode", { ...holding.head, request_id: "request:compiled-editor",
        command: "/edit", csrf }, sessionCookie);
      assert.equal(mode.status, 200);
      const editor = await read();
      assert.equal(editor.mode, "EDITOR");
      assert.ok(editor.operations.includes("native.relocate"));
      const prepared = await call("prepare_turn", request);
      assert.equal(prepared.status, "PREPARED");
      const commit = { ...request, candidate_id: prepared.candidate_id, diff_digest: prepared.diff_digest };
      assert.equal((await call("commit_turn", commit)).status, "NEEDS_APPROVAL");
      assert.deepEqual(publishedImage(database), before);
      const preview = await get("/candidate?id=" + encodeURIComponent(prepared.candidate_id), { cookie: sessionCookie });
      assert.equal(preview.status, 200);
      const previewHtml = await preview.text();
      assert.ok(previewHtml.includes(prepared.diff_digest) && previewHtml.includes(action.item_id) &&
        previewHtml.includes(action.destination_id));
      const approval = await post("/approve", { csrf, candidate: prepared.candidate_id, digest: prepared.diff_digest }, sessionCookie);
      assert.equal(approval.status, 200);
      assert.equal((await approval.json()).approved, true);
      const moved = await call("commit_turn", commit);
      assert.equal(moved.status, "COMMITTED");
      assert.equal(moved.receipt.in_fiction_result, "success");
      assert.equal(moved.receipt.time_cost, 0);
      assert.deepEqual(moved.receipt.native_output, []);
      assert.equal(moved.receipt.native_relocation.item_id, action.item_id);
      assert.equal(moved.receipt.native_relocation.from_id, `native:${expectedStory}:21`);
      assert.equal(moved.receipt.native_relocation.to_id, action.destination_id);
      const after = publishedImage(database);
      assert.equal(moved.receipt.native_relocation.pre_checkpoint, before.checkpoint.checkpoint_id);
      assert.equal(moved.receipt.native_relocation.post_checkpoint, after.checkpoint.checkpoint_id);
      assert.deepEqual(after.checkpoint.clocks, before.checkpoint.clocks);
      assert.deepEqual(after.snapshot.policy, before.snapshot.policy);
      assert.deepEqual(after.snapshot.world, before.snapshot.world);
      assert.deepEqual(await call("commit_turn", commit), moved);
      const movedContext = await read();
      assert.equal(movedContext.native.projection.inventory.some(({ name }) => name === "brass key"), false);
      const playMode = await post("/fixture-mode", { ...movedContext.head, request_id: "request:compiled-play",
        command: "/play", csrf }, sessionCookie);
      assert.equal(playMode.status, 200);
      const floorInventory = await play(await read(), "request:compiled-floor-inventory", { kind: "line", text: "inventory" });
      assert.doesNotMatch(floorInventory.receipt.native_output.join(""), /brass key/iu);
      const later = await read();
      const priorImage = publishedImage(database);
      const restoreArgs = { version, target: { ...later.head, request_id: "request:compiled-key-restore" }, save_id: keySave.save_id };
      await restoreCombined(restoreArgs, holding, later, priorImage);
      const restored = publishedImage(database);
      assert.deepEqual(restored.native, before.native);
      assert.deepEqual(restored.checkpoint.clocks, before.checkpoint.clocks);
      assert.deepEqual(restored.snapshot.policy, before.snapshot.policy);
      const restoredInventory = await play(await read(), "request:compiled-restored-inventory", { kind: "line", text: "inventory" });
      assert.match(restoredInventory.receipt.native_output.join(""), /brass key/iu);
      activated = await read();
    }
    await play(activated, "request:compiled-menu", { kind: "line", text: "menu" });
    const saved = await read();
    assert.equal(saved.pending_input, "character");
    const savedImage = publishedImage(database);
    const saveArgs = { version, target: { ...saved.head, request_id: "request:compiled-save" } };
    const save = await call("save_session", saveArgs);
    assert.equal(save.status, "SAVED");
    assert.deepEqual(await call("save_session", saveArgs), save);
    assert.deepEqual(publishedImage(database), savedImage);
    const choice = await play(saved, "request:compiled-choice", { kind: "character", value: "a" });
    const chosenImage = publishedImage(database);
    const later = await read();
    const restoreArgs = { version, target: { ...later.head, request_id: "request:compiled-restore" }, save_id: save.save_id };
    await restoreCombined(restoreArgs, saved, later, chosenImage);
    const restoredContext = await read();
    assert.equal(restoredContext.mode, "PLAY");
    assert.equal(restoredContext.pending_input, "character");
    assert.deepEqual(restoredContext.clocks, saved.clocks);
    assert.deepEqual(restoredContext.facts, saved.facts);
    const restoredImage = publishedImage(database);
    assert.deepEqual(restoredImage.native, savedImage.native);
    assert.deepEqual(restoredImage.snapshot.policy, savedImage.snapshot.policy);
    assert.deepEqual(restoredImage.snapshot.world, savedImage.snapshot.world);
    const stale = { ...choice.request, target: { ...choice.request.target, request_id: "request:compiled-stale" } };
    assert.equal((await call("prepare_turn", stale)).status, "STALE_REVISION");
    assert.deepEqual(publishedImage(database), restoredImage);
    const replayed = await play(restoredContext, "request:compiled-choice-again", { kind: "character", value: "a" });
    assert.deepEqual(replayed.receipt.native_output, choice.receipt.native_output);
    assert.deepEqual(publishedImage(database).native, chosenImage.native);
    if (stderr.trim()) throw new Error("Compiled fixture wrote to stderr.");
    const supervision = options.supervisedNative === true ? readSupervisionEvidence(database) : undefined;
    return { story_sha256: expectedStory, adapter_build: savedImage.checkpoint.adapter_build,
      save_and_restore: "passed", browser_approval: "passed", character_replay: "passed", stale_head_denied: true,
      ...(options.nativeRelocation ? { native_relocation: "passed" } : {}),
      ...(supervision ? { supervision } : {}) };
  } finally {
    const cleanupFailures = [];
    if (child && childClosed) {
      try {
        child.kill();
        try { await bounded(childClosed, "Compiled fixture shutdown"); }
        catch { child.kill("SIGKILL"); await bounded(childClosed, "Compiled fixture shutdown"); }
        if (serviceReady) await closedPort(servicePort);
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
    if (identityPort !== undefined) {
      try {
        const stopped = new Promise((done, reject) => identity.close((error) => error ? reject(error) : done()));
        identity.closeAllConnections();
        await bounded(stopped, "Test identity shutdown");
        await closedPort(identityPort);
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
    if (cleanupFailures.length) throw new AggregateError(cleanupFailures, "Disposable listener cleanup failed.");
  }
}
