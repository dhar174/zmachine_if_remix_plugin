import assert from "node:assert/strict";
import childProcess, { spawn, spawnSync } from "node:child_process";
import type { SpawnOptions } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { connect, createServer } from "node:net";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getActiveResourcesInfo } from "node:process";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import { OwnerId } from "../src/contracts.ts";
import { checkpointView, nativePayload, objects } from "../src/native/checkpoint.ts";
import { createNativeFixtureExecutor, nativeWorkerOptions, openNativeFixture } from "../src/native/executor.ts";
import { coveredInput } from "../src/native/profiles.ts";
import { TurnService } from "../src/turn/service.ts";
import { take } from "./turn-fixture.ts";

void test("native worker launch grants fixture reads and omits broader process permissions", () => {
  const worker = fileURLToPath(new URL("../src/native/worker.ts", import.meta.url));
  const fixture = fileURLToPath(new URL("../../tests/fixtures/zmachine/fixture.z5", import.meta.url));
  const other = join(tmpdir(), "zirp-unlisted-worker-path");
  const script = `const has = (scope, ref) => process.permission.has(scope, ref);
    console.log(JSON.stringify({ worker: has("fs.read", ${JSON.stringify(worker)}),
      fixture: has("fs.read", ${JSON.stringify(fixture)}), unlisted: has("fs.read", ${JSON.stringify(other)}),
      write: has("fs.write", ${JSON.stringify(other)}), child: has("child") }));`;
  const probe = spawnSync(process.execPath, [...nativeWorkerOptions, "--eval", script], { encoding: "utf8", env: {} });
  assert.ifError(probe.error);
  assert.equal(probe.status, 0, probe.stderr);
  assert.equal(probe.stderr, "");
  assert.deepEqual(JSON.parse(probe.stdout), { worker: true, fixture: true, unlisted: false, write: false, child: false });
});

void test("native worker network permissions on an owned loopback listener", { timeout: 20_000 }, async () => {
  let accepted = 0;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    accepted++;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.resume();
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening", { signal: AbortSignal.timeout(5_000) });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const port = address.port;
    const major = Number(process.versions.node.split(".")[0]);
    assert.ok(major === 24 || major === 26);

    const script = `const net = require("node:net");
      const report = (result) => console.log(JSON.stringify(result));
      const timeout = setTimeout(() => { report({ outcome: "timeout" }); process.exit(1); }, 5000);
      const failed = (error) => { clearTimeout(timeout); report({ outcome: "error", code: error.code }); };
      try {
        const socket = net.connect({ host: "127.0.0.1", port: Number(process.argv[1]) });
        socket.once("connect", () => { clearTimeout(timeout); report({ outcome: "connected" }); socket.end(); });
        socket.once("error", failed);
      } catch (error) { failed(error); }`;
    async function attempt(options: readonly string[]) {
      const child = spawn(process.execPath, [...options, "--eval", script, String(port)], {
        stdio: ["ignore", "pipe", "pipe"], env: {}, windowsHide: true,
      });
      let output = "";
      let errors = "";
      child.stdout.setEncoding("utf8").on("data", (part: string) => { output += part; });
      child.stderr.setEncoding("utf8").on("data", (part: string) => { errors += part; });
      const timeout = setTimeout(() => child.kill(), 7_000);
      try {
        const [status, signal] = await once(child, "close") as [number | null, NodeJS.Signals | null];
        assert.equal(signal, null);
        assert.equal(status, 0, errors);
        assert.equal(errors, "");
        return JSON.parse(output) as { outcome: string; code?: string };
      } finally { clearTimeout(timeout); }
    }

    const [control] = await Promise.all([attempt([]), once(server, "connection", { signal: AbortSignal.timeout(5_000) })]);
    assert.deepEqual(control, { outcome: "connected" });
    assert.equal(accepted, 1);

    const guarded = major === 24
      ? (await Promise.all([attempt(nativeWorkerOptions), once(server, "connection", { signal: AbortSignal.timeout(5_000) })]))[0]
      : await attempt(nativeWorkerOptions);
    if (major === 24) {
      assert.deepEqual(guarded, { outcome: "connected" });
      assert.equal(accepted, 2);
    } else {
      assert.deepEqual(guarded, { outcome: "error", code: "ERR_ACCESS_DENIED" });
      assert.equal(accepted, 1);
      // An ordinary later connection lets the listener drain any earlier pending connection.
      const sentinelAccepted = once(server, "connection", { signal: AbortSignal.timeout(5_000) });
      const sentinel = connect({ host: "127.0.0.1", port });
      await Promise.all([once(sentinel, "connect", { signal: AbortSignal.timeout(5_000) }), sentinelAccepted]);
      sentinel.end();
      assert.equal(accepted, 2);
    }
  } finally {
    for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

void test("aborted native recreation leaves its image unchanged and a fresh recreation succeeds", async () => {
  const image = take(await openNativeFixture(OwnerId.parse("owner:fixture")));
  const before = structuredClone(image);
  const executor = createNativeFixtureExecutor();
  if (!executor.recreateNative) assert.fail("Native recreation is unavailable.");
  await nextTurn();
  const activeProcesses = () => getActiveResourcesInfo().filter((type) => type === "ProcessWrap").length;
  const beforeProcesses = activeProcesses();
  const assertProcessesReaped = async () => {
    // The child close event can precede libuv's ProcessWrap release by more than one event-loop turn.
    for (let attempt = 0; attempt < 100 && activeProcesses() > beforeProcesses; attempt++) await delay(20);
    assert.ok(activeProcesses() <= beforeProcesses, "Native worker process resources were not released within two seconds.");
  };

  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  const rejected = await executor.recreateNative(image, alreadyAborted.signal);
  assert.ok(!rejected.ok);
  assert.equal(rejected.error.status, "ABORTED");
  assert.equal(rejected.error.retry, "same_request");
  assert.deepEqual(image, before);
  assert.equal(activeProcesses(), beforeProcesses);

  const cancelling = new AbortController();
  const pending = executor.recreateNative(image, cancelling.signal);
  assert.equal(activeProcesses(), beforeProcesses + 1);
  cancelling.abort();
  const interrupted = await pending;
  assert.ok(!interrupted.ok);
  assert.equal(interrupted.error.status, "ABORTED");
  assert.equal(interrupted.error.retry, "same_request");
  assert.deepEqual(image, before);
  await assertProcessesReaped();

  take(await executor.recreateNative(image, AbortSignal.timeout(5_000)));
  assert.deepEqual(image, before);
  await assertProcessesReaped();
});

void test("native worker bounds diagnostics across chunks without exposing them", async (context) => {
  const realSpawn = childProcess.spawn;
  const worker = fileURLToPath(new URL("../src/native/worker.ts", import.meta.url));
  const exitSignals: (NodeJS.Signals | null)[] = [];
  let secondWrite = 8_193;
  const substitute = (_command: string, args: readonly string[], options: SpawnOptions) => {
    assert.equal(args.at(-1), worker);
    const script = `process.stderr.write(Buffer.alloc(8192, 'x'));
      setTimeout(() => process.stderr.write(Buffer.alloc(${secondWrite}, 'x')), 25);
      setTimeout(() => process.exit(0), 500);`;
    const child = realSpawn(process.execPath, ["--eval", script], options);
    child.once("close", (_code, signal) => { exitSignals.push(signal); });
    return child;
  };
  const mock = context.mock.method(childProcess, "spawn", substitute as typeof childProcess.spawn);
  syncBuiltinESMExports();
  try {
    const owner = OwnerId.parse("owner:diagnostic-bound");
    const overflow = await openNativeFixture(owner);
    assert.ok(!overflow.ok);
    assert.equal(overflow.error.status, "ABORTED");
    assert.equal(overflow.error.retry, "same_request");
    assert.doesNotMatch(overflow.error.message, /x{8}/u);
    assert.equal(exitSignals[0], "SIGTERM");

    secondWrite = 8_192;
    const atLimit = await openNativeFixture(owner);
    assert.ok(!atLimit.ok);
    assert.equal(atLimit.error.status, "CAPABILITY_MISSING");
    assert.equal(atLimit.error.retry, "none");
    assert.doesNotMatch(atLimit.error.message, /x{8}/u);
    assert.equal(exitSignals[1], null);
    assert.equal(mock.mock.callCount(), 2);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

void test("diagnostic overflow during a native commit preserves the store and allows one durable retry", async (context) => {
  const parent = realpathSync.native(tmpdir());
  const directory = realpathSync.native(mkdtempSync(join(parent, "zirp-worker-publication-")));
  assert.equal(dirname(directory), parent);
  const database = join(directory, "turns.sqlite");
  const readStore = () => {
    const reader = new DatabaseSync(database, { readOnly: true });
    try {
      return {
        heads: reader.prepare(`
          SELECT heads.checkpoint,
                 json_extract(checkpoints.body, '$.checkpoint.clocks.native') AS native_tick,
                 json_extract(checkpoints.body, '$.native') AS payload
          FROM heads JOIN checkpoints ON checkpoints.id = heads.checkpoint
        `).all().map(({ checkpoint, native_tick, payload }) => ({
          checkpoint, native_tick,
          holder: checkpointView(nativePayload.parse(JSON.parse(String(payload)) as unknown).checkpoint).holder,
        })),
        images: reader.prepare("SELECT id, digest, body, published, claim FROM checkpoints ORDER BY id").all(),
        links: reader.prepare("SELECT * FROM checkpoint_links ORDER BY id").all(),
        requests: reader.prepare("SELECT id, envelope, proposal, stage, receipt, claim, cancelled, checkpoint FROM requests ORDER BY id").all(),
        events: reader.prepare("SELECT COUNT(*) AS count FROM events").get(),
      };
    } finally {
      reader.close();
    }
  };
  let service: TurnService | undefined;
  try {
    const initial = take(await openNativeFixture(OwnerId.parse("owner:diagnostic-publication")));
    const head = initial.snapshot.head;
    const input = { kind: "line" as const, text: "take brass key" };
    const envelope = { ...head, version: "1.0.0", request_id: "request:diagnostic-publication", intent: "play", input };
    const proposal = {
      ...head, version: envelope.version, request_id: envelope.request_id, mode: "PLAY",
      operations: [{ kind: "native.line", text: input.text }],
      declared_effects: take(coveredInput(initial.checkpoint.story_sha256, nativePayload.parse(initial.native).checkpoint, input)),
      amendment: null,
    };
    service = new TurnService(database, createNativeFixtureExecutor());
    take(service.initialize(initial));
    const prepared = take(service.prepareTurn(head, envelope, proposal));
    assert.equal(prepared.kind, "prepared");
    const candidate = prepared.handle.candidate_id;
    const before = readStore();
    assert.deepEqual(before.requests.map(({ claim, receipt }) => [claim, receipt]), [[null, null]]);
    assert.equal(before.heads[0]?.holder, objects.chamber);

    const realSpawn = childProcess.spawn;
    const worker = fileURLToPath(new URL("../src/native/worker.ts", import.meta.url));
    let diagnosticBytes = 0;
    let exitSignal: NodeJS.Signals | null | undefined;
    const substitute = (_command: string, args: readonly string[], options: SpawnOptions) => {
      assert.equal(args.at(-1), worker);
      const script = `process.stdin.resume();
        process.stdin.once('end', () => {
          process.stderr.write(Buffer.alloc(16385, 'x'));
          setTimeout(() => process.exit(0), 500);
        });`;
      const child = realSpawn(process.execPath, ["--eval", script], options);
      child.stderr?.on("data", (chunk: Buffer) => { diagnosticBytes += chunk.length; });
      child.once("close", (_code, signal) => { exitSignal = signal; });
      return child;
    };
    const mock = context.mock.method(childProcess, "spawn", substitute as typeof childProcess.spawn);
    syncBuiltinESMExports();
    try {
      const rejected = await service.commitTurn(head, envelope, candidate);
      assert.ok(!rejected.ok);
      assert.equal(rejected.error.status, "ABORTED");
      assert.equal(rejected.error.retry, "same_request");
      assert.equal(rejected.error.message, "The native candidate did not complete within its worker bounds.");
      assert.equal(diagnosticBytes, 16_385);
      assert.equal(exitSignal, "SIGTERM");
      assert.equal(mock.mock.callCount(), 1);
      assert.deepEqual(readStore(), before);
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
    }

    service.close();
    service = undefined;
    service = new TurnService(database, createNativeFixtureExecutor());
    assert.deepEqual(readStore(), before);
    const committed = take(await service.commitTurn(head, envelope, candidate));
    assert.equal(committed.receipt.in_fiction_result, "success");
    assert.equal(committed.receipt.time_cost, 1);
    assert.equal(committed.receipt.revision, initial.checkpoint.revision + 1);
    const after = readStore();
    assert.equal(after.images.length, before.images.length + 1);
    assert.ok(after.images.every(({ published, claim }) => published === 1 && claim === null));
    assert.equal(after.links.length, before.links.length + 1);
    assert.equal(after.links.find(({ id }) => id === committed.receipt.post_checkpoint)?.parent, initial.checkpoint.checkpoint_id);
    assert.deepEqual(after.heads, [{ checkpoint: committed.receipt.post_checkpoint,
      native_tick: initial.checkpoint.clocks.native + 1, holder: objects.player }]);
    assert.equal(after.requests.filter(({ claim, receipt }) => claim === null && typeof receipt === "string").length, 1);
    assert.equal(after.requests.length, 1);
    assert.equal(after.events?.count, Number(before.events?.count) + committed.receipt.event_ids.length);

    service.close();
    service = undefined;
    service = new TurnService(database, createNativeFixtureExecutor());
    assert.deepEqual(take(await service.commitTurn(head, envelope, candidate)), committed);
    assert.deepEqual(readStore(), after);
  } finally {
    service?.close();
    rmSync(directory, { recursive: true });
  }
});
