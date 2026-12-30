import assert from "node:assert/strict";
import { test } from "node:test";
import { OwnerId } from "../src/contracts.ts";
import { confinedContainer, DockerWorkerSupervisor, workerInspection } from "../src/native/supervisor-docker.ts";
import { enableNativeWorkerSupervision, openNativeFixture } from "../src/native/executor.ts";

const lease = "a".repeat(32);
const image = "sha256:" + "b".repeat(64);
const claim_digest = "c".repeat(64);
const item = { lease, image, claim_digest };

function container() {
  return {
    Id: "d".repeat(64), Image: image, Name: "/zirp-native-" + lease, Mounts: [],
    Config: { User: "1000:1000", Image: image, Entrypoint: ["/usr/bin/env"],
      Cmd: ["-i", "/usr/local/bin/node", "/fixture/engine/dist/native/supervisor-reporter.js"],
      Tty: false, OpenStdin: true, Volumes: null,
      Labels: { "org.zirp.role": "native-worker-v1", "org.zirp.lease": lease, "org.zirp.claim": claim_digest } },
    HostConfig: { NetworkMode: "none", IpcMode: "none", CgroupnsMode: "private", NanoCpus: 1_000_000_000,
      Memory: 201_326_592, MemorySwap: 201_326_592, PidsLimit: 64, ReadonlyRootfs: true, Privileged: false,
      CapAdd: null, CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges"], Runtime: "runc", Binds: null,
      VolumesFrom: null, Devices: [], DeviceRequests: null, DeviceCgroupRules: null, PidMode: "",
      RestartPolicy: { Name: "no" }, LogConfig: { Type: "none" },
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
    (value: ReturnType<typeof container>) => { (value.Mounts as unknown[]).push({ Destination: "/var/run/docker.sock" }); },
  ];
  for (const change of altered) {
    const candidate = container();
    change(candidate);
    assert.equal(confinedContainer(candidate, item), false);
  }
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
