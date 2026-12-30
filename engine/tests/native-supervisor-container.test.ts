import assert from "node:assert/strict";
import { EventEmitter, getEventListeners } from "node:events";
import { mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import type { RequestOptions } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { OwnerId } from "../src/contracts.ts";
import { approvedDockerRuntime, confinedContainer, DockerWorkerSupervisor, workerCreation, workerInspection } from "../src/native/supervisor-docker.ts";
import { enableNativeWorkerSupervision, openNativeFixture } from "../src/native/executor.ts";
import { SupervisorJournal } from "../src/native/supervisor-journal.ts";

const lease = "a".repeat(32);
const image = "sha256:" + "b".repeat(64);
const claim_digest = "c".repeat(64);
const item = { lease, image, claim_digest };

function container() {
  return {
    Id: "d".repeat(64), Image: image, Name: "/zirp-native-" + lease, Mounts: [],
    Config: { User: "1000:1000", Image: image, Entrypoint: ["/usr/bin/env"],
      Cmd: ["-i", "/usr/local/bin/node", "/fixture/engine/dist/native/supervisor-reporter.js"],
      Tty: false, OpenStdin: true, StdinOnce: true, AttachStdin: true, AttachStdout: true, AttachStderr: true, Volumes: null,
      Labels: { "org.zirp.role": "native-worker-v1", "org.zirp.lease": lease, "org.zirp.claim": claim_digest } },
    HostConfig: { NetworkMode: "none", IpcMode: "none", CgroupnsMode: "private", NanoCpus: 1_000_000_000,
      Memory: 201_326_592, MemorySwap: 201_326_592, PidsLimit: 64, ReadonlyRootfs: true, Privileged: false,
      CapAdd: null, CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges"], Runtime: "runc", Binds: null,
      VolumesFrom: null, Devices: [], DeviceRequests: null, DeviceCgroupRules: null, PidMode: "",
      AutoRemove: false, PublishAllPorts: false,
      RestartPolicy: { Name: "no", MaximumRetryCount: 0 }, LogConfig: { Type: "none", Config: {} },
      Ulimits: [{ Name: "core", Soft: 0, Hard: 0 }, { Name: "cpu", Soft: 2, Hard: 2 }] },
  };
}

void test("worker inspection rejects altered identity, mounts, execution, and confinement", () => {
  assert.equal(confinedContainer(container(), item), true);
  assert.equal(confinedContainer(container(), item, "e".repeat(64)), false);
  const altered = [
    (value: ReturnType<typeof container>) => { value.Image = "sha256:" + "e".repeat(64); },
    (value: ReturnType<typeof container>) => { value.Config.Labels["org.zirp.claim"] = "e".repeat(64); },
    (value: ReturnType<typeof container>) => { value.Config.Cmd[2] = "/tmp/worker.js"; },
    (value: ReturnType<typeof container>) => { value.HostConfig.NetworkMode = "host"; },
    (value: ReturnType<typeof container>) => { value.HostConfig.ReadonlyRootfs = false; },
    (value: ReturnType<typeof container>) => { value.HostConfig.Privileged = true; },
    (value: ReturnType<typeof container>) => { value.HostConfig.MemorySwap = 0; },
    (value: ReturnType<typeof container>) => { value.HostConfig.NanoCpus = 0; },
    (value: ReturnType<typeof container>) => { value.HostConfig.PidsLimit = 65; },
    (value: ReturnType<typeof container>) => { value.HostConfig.Ulimits[1]!.Hard = 3; },
    (value: ReturnType<typeof container>) => { value.HostConfig.LogConfig.Type = "json-file"; },
    (value: ReturnType<typeof container>) => { value.Config.StdinOnce = false; },
    (value: ReturnType<typeof container>) => { value.HostConfig.AutoRemove = true; },
    (value: ReturnType<typeof container>) => { value.HostConfig.PublishAllPorts = true; },
    (value: ReturnType<typeof container>) => { (value.Mounts as unknown[]).push({ Destination: "/var/run/docker.sock" }); },
  ];
  for (const change of altered) {
    const candidate = container();
    change(candidate);
    assert.equal(confinedContainer(candidate, item), false);
  }
});

void test("runtime preflight requires an approved server and a numeric API range that includes 1.52", () => {
  for (const [version, min, max] of [["29.8.0", "1.44", "1.52"], ["29.10.2", "1.52", "1.57"], ["29.10.2", "1.9", "1.100"]]) {
    assert.equal(approvedDockerRuntime(`${version} linux amd64 ${max} ${min}\n`), true);
  }
  for (const report of ["29.8.1 linux amd64 1.57 1.44", "29.8.0 linux arm64 1.57 1.44", "29.8.0 linux amd64 1.51 1.44",
    "29.10.2 linux amd64 1.57 1.53", "29.10.2 linux amd64 1.50 1.53", "29.10.2 linux amd64 1.57",
    "29.10.2 linux amd64 v1.57 1.44", "29.10.2 linux amd64 1.057 1.44", "29.10.2 linux amd64 1.57 1.4e1",
    "29.10.2 linux amd64 1.57 1.44 other"]) assert.equal(approvedDockerRuntime(report), false, report);
});

type Stage = "create" | "inspect" | "before-remove" | "after-remove";
type Fault = "oversize" | "request-error" | "request-close" | "response-error" | "response-close" | "aborted" |
  "incomplete" | "timeout" | "cancel" | "cancel-before-write" | "warning" | "wrong-id";

function mockWorker(t: TestContext, stage?: Stage, fault?: Fault) {
  const directory = mkdtempSync(join(tmpdir(), "zirp-docker-mock-"));
  const path = join(directory, "journal.sqlite");
  const journal = new SupervisorJournal(path, { pid: 1, start: "1", boot: "fixture", namespace: "pid:[1]" });
  t.after(() => { journal.close(); unlinkSync(path); rmdirSync(directory); });
  const abort = new AbortController();
  const timers = new Set<() => void>();
  const timeoutMs: number[] = [];
  const wire: { options: RequestOptions; body: string | undefined; stage: Stage; state?: string }[] = [];
  const commands: string[][] = [];
  const destroyed: Stage[] = [];
  let removed = false;
  let created = false;
  const expected = container();
  const id = expected.Id;
  const transport = {
    setTimer(callback: () => void, ms: number) { timeoutMs.push(ms); timers.add(callback); return callback; },
    clearTimer(callback: () => void) { timers.delete(callback); },
    request(options: RequestOptions) {
      const current = options.method === "POST" ? "create" : options.path === `/v1.52/containers/${id}/json` ? "inspect" :
        removed ? "after-remove" : "before-remove";
      const inject = current === stage ? fault : undefined;
      const request = new EventEmitter();
      const response = Object.assign(new EventEmitter(), { complete: true, statusCode: 200, destroy: () => undefined });
      let headersDelivered = false;
      const client = Object.assign(request, {
        destroy() {
          destroyed.push(current);
          // Fail before tearing down: the buffered prefix already parses as valid JSON.
          if (!headersDelivered) request.emit("response", response);
          response.emit("end");
          response.emit("error", new Error("late response error"));
          request.emit("error", new Error("late request error"));
          request.emit("close");
        },
        end(body?: string) {
          const [row] = journal.rows();
          wire.push({ options, body, stage: current, ...(row && { state: row.state }) });
          if (current === "create") created = true;
          if (inject === "request-error") { request.emit("error", new Error("request test fault")); return; }
          if (inject === "request-close") { request.emit("close"); return; }
          if (inject === "timeout") { for (const fire of [...timers]) fire(); return; }
          if (inject === "cancel") { abort.abort(); return; }
          const name = "zirp-native-" + row?.lease;
          const absent = !created || current === "after-remove";
          response.statusCode = current === "create" ? 201 : absent ? 404 : 200;
          const value = current === "create" ? { Id: id, Warnings: inject === "warning" ? ["unexpected"] : [] } : absent ?
            { message: `No such container: ${name}` } : {
              ...expected, Id: inject === "wrong-id" ? "e".repeat(64) : id, Name: "/" + name,
              Config: { ...expected.Config, Labels: { ...expected.Config.Labels, "org.zirp.lease": row?.lease } },
            };
          headersDelivered = true;
          request.emit("response", response);
          response.emit("data", Buffer.from(JSON.stringify(value)));
          if (inject === "oversize") response.emit("data", Buffer.alloc(current === "create" ? 4096 : 131_072, 0x20));
          if (inject === "response-error") response.emit("error", new Error("response test fault"));
          if (inject === "response-close") response.emit("close");
          if (inject === "aborted") response.emit("aborted");
          if (inject === "incomplete") response.complete = false;
          response.emit("end");
          response.emit("close");
          request.emit("close");
        },
      });
      if (inject === "cancel-before-write") abort.abort();
      return client;
    },
  };
  function command(args: string[], input?: Buffer) {
    commands.push(args);
    if (args[0] !== "start") {
      removed = true;
      return Promise.resolve({ code: 0, output: Buffer.from(id), errors: Buffer.alloc(0), interrupted: false });
    }
    const { lease, digest, claim_digest } = JSON.parse(input!.toString("utf8")) as Record<string, string>;
    const frame = { version: 1, lease, digest, claim_digest, attestation: {
      platform: "linux", arch: "x64", node: "24.23.0", v8: process.versions.v8, uid: 1000, gid: 1000, environment: 0,
      noNewPrivileges: true, capabilities: "0000000000000000", rootReadOnly: true, interfaces: ["lo"],
      cpuMax: "100000 100000", memoryMax: 201_326_592, swapMax: 0, pidsMax: 64, cpuSoft: 2, cpuHard: 2, coreSoft: 0, coreHard: 0,
    }, outcome: { kind: "exit", code: 0, signal: null, stdout: "e30=", stderr: "", oomKills: 0, cpuMicros: 123 } };
    return Promise.resolve({ code: 0, output: Buffer.from(JSON.stringify(frame)), errors: Buffer.alloc(0), interrupted: false });
  }
  const supervisor = Reflect.construct(DockerWorkerSupervisor, [image, journal, false, transport, command]) as DockerWorkerSupervisor;
  return { journal, abort, timers, timeoutMs, commands, wire, destroyed, expected,
    execute: () => supervisor.execute(Buffer.from('{"request":{"kind":"bootstrap"}}'), claim_digest, abort.signal) };
}

void test("direct create sends the pinned recipe and starts only after attestation and journal attachment", async (t) => {
  const trial = mockWorker(t);
  assert.deepEqual(await trial.execute(), { kind: "complete", code: 0, output: Buffer.from("{}"), diagnostics: Buffer.alloc(0) });
  const [row] = trial.journal.rows();
  assert(row);
  assert.equal(row.state, "reaped");
  assert.equal(row.confirmed, 1);
  assert.equal(row.container, trial.expected.Id);
  const [create] = trial.wire;
  assert(create?.body);
  assert.deepEqual(create.options, { socketPath: "/var/run/docker.sock", method: "POST",
    path: `/v1.52/containers/create?name=zirp-native-${row.lease}`, headers: {
      "Content-Type": "application/json", "Content-Length": Buffer.byteLength(create.body),
    } });
  assert.deepEqual(JSON.parse(create.body) as unknown, {
    Image: image, User: "1000:1000", Entrypoint: ["/usr/bin/env"],
    Cmd: ["-i", "/usr/local/bin/node", "/fixture/engine/dist/native/supervisor-reporter.js"],
    AttachStdin: true, AttachStdout: true, AttachStderr: true, OpenStdin: true, StdinOnce: true, Tty: false,
    Labels: { "org.zirp.role": "native-worker-v1", "org.zirp.lease": row.lease, "org.zirp.claim": claim_digest },
    HostConfig: { NetworkMode: "none", IpcMode: "none", CgroupnsMode: "private", NanoCpus: 1_000_000_000,
      Memory: 201_326_592, MemorySwap: 201_326_592, PidsLimit: 64, ReadonlyRootfs: true, Privileged: false,
      CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges"], Devices: [], Runtime: "runc", AutoRemove: false, PublishAllPorts: false,
      RestartPolicy: { Name: "no", MaximumRetryCount: 0 }, LogConfig: { Type: "none", Config: {} },
      Ulimits: [{ Name: "cpu", Soft: 2, Hard: 2 }, { Name: "core", Soft: 0, Hard: 0 }] },
  });
  assert.deepEqual(trial.wire.map(({ stage, state }) => [stage, state]),
    [["create", "intent"], ["inspect", "running"], ["before-remove", "removing"], ["after-remove", "removing"]]);
  assert.deepEqual(trial.commands, [["start", "--attach", "--interactive", trial.expected.Id],
    ["container", "rm", "--force", trial.expected.Id]]);
  assert.deepEqual(trial.timeoutMs, [5000, 5000, 5000, 5000]);
  assert.equal(trial.timers.size, 0);
  assert.equal(getEventListeners(trial.abort.signal, "abort").length, 0);
});

for (const fault of ["oversize", "request-error", "request-close", "response-error", "response-close", "aborted",
  "incomplete", "timeout", "cancel", "cancel-before-write", "warning", "wrong-id"] as const) {
  const stage = fault === "warning" || fault === "cancel-before-write" ? "create" : "inspect";
  void test(`production ${stage} refuses ${fault} and never starts the worker`, async (t) => {
    const trial = mockWorker(t, stage, fault);
    const cancelled = fault === "cancel" || fault === "cancel-before-write";
    assert.deepEqual(await trial.execute(), { kind: cancelled ? "cancelled" : "unavailable" });
    const [row] = trial.journal.rows();
    assert(row);
    assert.equal(row.state, "reaped");
    if (fault === "cancel-before-write") {
      assert.equal(row.confirmed, 0);
      assert.equal(row.container, null);
      assert.equal(trial.wire[0]?.stage, "before-remove");
      assert.deepEqual(trial.commands, []);
    } else {
      assert.equal(row.confirmed, 1);
      assert.deepEqual(trial.commands, [["container", "rm", "--force", trial.expected.Id]]);
    }
    if (fault !== "warning" && fault !== "wrong-id") assert(trial.destroyed.includes(stage));
    assert.equal(trial.timers.size, 0);
    assert.equal(getEventListeners(trial.abort.signal, "abort").length, 0);
  });
}

void test("all bytes of the direct-create response count against its bound before journal attachment", async (t) => {
  const trial = mockWorker(t, "create", "oversize");
  assert.deepEqual(await trial.execute(), { kind: "unavailable" });
  assert.deepEqual(trial.wire.map(({ stage }) => stage), ["create", "before-remove", "after-remove"]);
  assert.deepEqual(trial.commands, [["container", "rm", "--force", trial.expected.Id]]);
  assert.deepEqual(trial.destroyed, ["create"]);
  assert.equal(trial.journal.rows()[0]?.confirmed, 1);
});

for (const stage of ["before-remove", "after-remove"] as const) {
  void test(`failed production ${stage} inspection cannot authorize removal or publish successful cleanup`, async (t) => {
    const trial = mockWorker(t, stage, "oversize");
    const stderr = t.mock.method(process.stderr, "write", () => true);
    assert.deepEqual(await trial.execute(), { kind: "unavailable" });
    assert.equal(trial.journal.rows()[0]?.state, "removing");
    assert.deepEqual(trial.commands.map(([command]) => command), stage === "before-remove" ? ["start"] : ["start", "container"]);
    assert.deepEqual(await trial.execute(), { kind: "unavailable" });
    assert.equal(trial.journal.rows().length, 1);
    assert.equal(trial.timers.size, 0);
    assert.equal(stderr.mock.callCount(), 1);
  });
}

void test("worker creation requires a successful response, a full ID, and no warnings", () => {
  const Id = container().Id;
  for (const Warnings of [null, []]) assert.equal(workerCreation(201, JSON.stringify({ Id, Warnings })), Id);
  assert.throws(() => workerCreation(409, JSON.stringify({ Id, Warnings: null })), /creation unavailable/u);
  assert.throws(() => workerCreation(201, JSON.stringify({ Id: Id.slice(0, 12), Warnings: null })));
  assert.throws(() => workerCreation(201, JSON.stringify({ Id: Id + "\n", Warnings: null })));
  assert.throws(() => workerCreation(201, JSON.stringify({ Id, Warnings: ["configuration changed"] })));
  assert.throws(() => workerCreation(201, "{"));
});

void test("exact API inspection distinguishes worker absence from daemon and identity errors", () => {
  const expected = container();
  const record = { ...item, container: expected.Id };
  const name = expected.Name.slice(1);
  assert.equal(workerInspection(200, name, JSON.stringify(expected), record), expected.Id);
  assert.equal(workerInspection(200, expected.Id, JSON.stringify(expected), record), expected.Id);
  assert.equal(workerInspection(200, name, JSON.stringify(expected), { ...record, container: null }), expected.Id);
  assert.equal(workerInspection(404, name, JSON.stringify({ message: "No such container: " + name }), record), null);
  assert.throws(() => workerInspection(404, name, '{"message":"page not found"}', record), /inspection unavailable/u);
  assert.throws(() => workerInspection(500, name, '{"message":"daemon unavailable"}', record), /inspection unavailable/u);
  assert.throws(() => workerInspection(200, name, JSON.stringify({ ...expected, Id: "e".repeat(64) }), record), /differs from its journal/u);
  assert.throws(() => workerInspection(200, name, JSON.stringify({ ...expected, Name: "/different" }), record), /differs from its journal/u);
});

void test("a terminal journal failure reports readiness once without exposing diagnostics", async (t) => {
  const stderr = t.mock.method(process.stderr, "write", () => true);
  let attempted = 0;
  const journal = {
    reserve() {
      attempted += 1;
      throw new Error("private diagnostic placeholder");
    },
  };
  const supervisor = Reflect.construct(DockerWorkerSupervisor, [image, journal]) as DockerWorkerSupervisor;
  const input = Buffer.from('{"request":{"kind":"bootstrap"}}');
  const signal = new AbortController().signal;
  assert.deepEqual(await supervisor.execute(input, "missing-claim", signal), { kind: "unavailable" });
  assert.equal(stderr.mock.callCount(), 0);
  assert.deepEqual(await supervisor.execute(input, claim_digest, signal), { kind: "unavailable" });
  assert.deepEqual(await supervisor.execute(input, claim_digest, signal), { kind: "unavailable" });
  assert.equal(attempted, 1);
  assert.deepEqual(stderr.mock.calls.map((call) => call.arguments[0]), [
    '{"native_worker_readiness":"unavailable","restart_required":true}\n',
  ]);
});

void test("a failed opt-in startup cannot fall back to an unconfined direct worker", async () => {
  await assert.rejects(enableNativeWorkerSupervision("unused.sqlite"), /Unsupported supervisor runtime/u);
  const result = await openNativeFixture(OwnerId.parse("owner:supervisor-fail-closed"));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.status, "ABORTED");
});
