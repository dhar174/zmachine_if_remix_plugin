import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const revision = process.argv[2];
const paths = [
  "engine/package.json", "engine/package-lock.json", "engine/tsconfig.json", "engine/tsconfig.build.json",
  "engine/src", "engine/tests/fixture-mcp.test.ts", "engine/tests/turn-fixture.ts", "engine/tests/fixture.ts",
  "docs/examples/initial-directive-bundle.v1.json",
  "experiments/vm-checkpoint/lib", "experiments/vm-io/glksim.js",
  "experiments/vm-io/adapters/ifvms-adapter.js", "experiments/vm-io/vendor/ifvms/src",
  "experiments/vm-io/vendor/ifvms/package.json", "experiments/vm-io/vendor/ifvms/LICENSE",
  "tests/fixtures/zmachine/fixture.z5", "tests/fixtures/zmachine/README.md",
];

function command(program, args, cwd = root, foreground = false) {
  const result = spawnSync(program, args, { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (foreground) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
  }
  if (result.error || result.status !== 0) {
    throw new Error(`${program} failed: ${result.error?.message || result.stderr?.trim() || result.status}`);
  }
  if (!foreground && result.stderr?.trim()) {
    throw new Error(`${program} wrote to stderr: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

async function freePort() {
  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", resolve);
  });
  const address = socket.address();
  assert.ok(address && typeof address === "object");
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  return address.port;
}

async function waitForClose(closed) {
  let timer;
  try {
    return await Promise.race([
      closed,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Fixture shutdown timed out.")), 5000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function checkServer(stage, scratch) {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const issuer = "https://identity.invalid/";
  const audience = "https://identity.invalid/resource";
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "local-test", alg: "RS256", use: "sig" };
  const config = {
    listen_port: port, database_file: join(scratch, "fixture.sqlite"), profile: "native-z5",
    auth: {
      issuer, audience, public_origin: origin, authorization_endpoint: issuer + "authorize",
      token_endpoint: issuer + "token", browser_client_id: "local-test",
      subjects: ["local-test-owner"], jwks: { keys: [jwk] },
    },
  };
  const configPath = join(scratch, "config.json");
  writeFileSync(configPath, JSON.stringify(config));
  const child = spawn(process.execPath, ["--no-warnings", join(stage, "engine/dist/mcp/start.js"), configPath], {
    cwd: stage, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const closed = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })));
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Fixture startup timed out.")), 15_000);
      let output = "";
      child.once("error", (error) => { clearTimeout(timer); reject(error); });
      child.once("exit", () => { clearTimeout(timer); reject(new Error("Fixture exited before readiness.")); });
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        output += chunk;
        if (output.includes("Fixture native-z5 listening on loopback port")) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    const metadata = await fetch(origin + "/.well-known/oauth-protected-resource", { signal: AbortSignal.timeout(5000) });
    assert.equal(metadata.status, 200);
    assert.equal((await metadata.json()).resource, audience);
    const denied = await fetch(origin + "/mcp", { signal: AbortSignal.timeout(5000) });
    assert.equal(denied.status, 401);

    const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const payload = encode({ iss: issuer, aud: audience, sub: "local-test-owner", iat: now, exp: now + 300,
      scope: "probe:read probe:import probe:stage probe:commit" });
    const signed = encode({ alg: "RS256", kid: "local-test", typ: "JWT" }) + "." + payload;
    const bearer = signed + "." + sign("RSA-SHA256", Buffer.from(signed), privateKey).toString("base64url");
    const response = await fetch(origin + "/mcp", {
      method: "POST", signal: AbortSignal.timeout(5000),
      headers: { authorization: "Bearer " + bearer, accept: "application/json, text/event-stream", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    assert.equal(response.status, 200);
    const body = await response.text();
    const json = response.headers.get("content-type")?.includes("text/event-stream")
      ? body.split("\n").find((line) => line.startsWith("data:"))?.slice(5) : body;
    assert.ok(json);
    const names = JSON.parse(json).result.tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, ["commit_turn", "get_turn_context", "inspect_session", "open_story_session",
      "prepare_turn", "restore_session", "save_session", "set_input_mode"]);
    if (stderr.trim()) throw new Error("Fixture wrote to stderr: " + stderr.trim());
  } finally {
    child.kill();
    try {
      await waitForClose(closed);
    } catch {
      child.kill("SIGKILL");
      await waitForClose(closed);
    }
  }
  await new Promise((resolve, reject) => {
    const probe = createConnection({ host: "127.0.0.1", port });
    probe.setTimeout(1000, () => { probe.destroy(); reject(new Error("Listener shutdown check timed out.")); });
    probe.once("connect", () => { probe.destroy(); reject(new Error("The test listener is still open.")); });
    probe.once("error", (error) => error.code === "ECONNREFUSED" ? resolve() : reject(error));
  });
}

async function main() {
  if (process.argv.length !== 3 || !/^[a-f0-9]{40}$/u.test(revision ?? "")) {
    throw new Error("Provide one full, lowercase Git commit ID.");
  }
  assert.equal(command("git", ["rev-parse", "--verify", `${revision}^{commit}`]).trim(), revision);
  const expected = command("git", ["ls-tree", "-r", "-z", "--full-tree", revision, "--", ...paths])
    .split("\0").filter(Boolean).map((entry) => {
      const match = /^(100644|100755) blob [a-f0-9]{40}\t([^\r\n]+)$/u.exec(entry);
      if (!match) throw new Error("A staged tree entry is not a regular file.");
      return match[2];
    }).sort();
  for (const path of paths) {
    if (!expected.some((file) => file === path || file.startsWith(path + "/"))) {
      throw new Error("Required stage path is missing: " + path);
    }
  }
  const scratch = mkdtempSync(join(tmpdir(), "zirp-32-service-stage-"));
  const checkedScratch = realpathSync(scratch);
  if (dirname(checkedScratch) !== realpathSync(tmpdir()) || !basename(checkedScratch).startsWith("zirp-32-service-stage-")) {
    throw new Error("Unexpected temporary stage path.");
  }
  let result;
  try {
    const archives = [join(scratch, "first.tar"), join(scratch, "second.tar")];
    for (const archive of archives) {
      command("git", ["archive", "--format=tar", "--prefix=service-stage/", `--output=${archive}`, revision, ...paths]);
    }
    const bytes = readFileSync(archives[0]);
    assert.ok(bytes.equals(readFileSync(archives[1])));
    const files = command("tar", ["-tf", archives[0]]).split(/\r?\n/u).filter((entry) => entry && !entry.endsWith("/")).sort();
    assert.deepEqual(files, expected.map((file) => "service-stage/" + file).sort());
    command("tar", ["-xf", archives[0], "-C", scratch]);
    const stage = join(scratch, "service-stage");
    const engine = join(stage, "engine");
    const npm = process.platform === "win32" ? "cmd.exe" : "npm";
    const npmArgs = (args) => process.platform === "win32" ? ["/d", "/c", "npm.cmd", ...args] : args;
    command(npm, npmArgs(["ci", "--no-audit", "--no-fund"]), engine, true);
    command(npm, npmArgs(["run", "build"]), engine, true);
    await checkServer(stage, scratch);
    const nativeCheck = `
      import assert from "node:assert/strict";
      import { createNativeFixtureExecutor, openNativeFixture } from "./dist/native/executor.js";
      const opened = await openNativeFixture("owner:package-stage");
      assert.equal(opened.ok, true, JSON.stringify(opened));
      const recovered = await createNativeFixtureExecutor().recreateNative(opened.value, AbortSignal.timeout(10_000));
      assert.equal(recovered.ok, true, JSON.stringify(recovered));
      console.log(JSON.stringify({ story_sha256: opened.value.checkpoint.story_sha256,
        adapter_build: opened.value.checkpoint.adapter_build, native_clock: opened.value.checkpoint.clocks.native }));
    `;
    command(process.execPath, ["--no-warnings", "--input-type=module", "--eval", nativeCheck], engine, true);
    const restoreTest = command(process.execPath, [
      "--test", "--test-reporter=tap",
      "--test-name-pattern=^native combined line and character saves restore exact state and continue the pinned VM$",
      "tests/fixture-mcp.test.ts",
    ], engine, true);
    assert.match(restoreTest, /^ok \d+ - native combined line and character saves restore exact state and continue the pinned VM$/mu);
    assert.match(restoreTest, /^# pass 1$/mu);
    assert.match(restoreTest, /^# fail 0$/mu);
    result = { source_revision: revision, archive_sha256: createHash("sha256").update(bytes).digest("hex"),
      archive_files: files.length, archives_identical: true, compiled_startup_and_authenticated_catalog: "passed",
      listener_closed: true, compiled_native_checkpoint_recapture: "passed", source_test_native_combined_restore: "passed" };
  } finally {
    rmSync(checkedScratch, { recursive: true, force: true });
  }
  if (existsSync(checkedScratch)) throw new Error("The disposable service stage was not removed.");
  result.temporary_stage_removed = true;
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
