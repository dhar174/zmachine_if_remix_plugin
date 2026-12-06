import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { LaunchBinding, decodeCanonicalBase64, parseSupervisorRequest, payloadDigest, supervisorLimits } from "../src/native/supervisor-protocol.ts";

const first = "a".repeat(32);
const second = "b".repeat(32);
const payload = Buffer.from('{"request":{"kind":"bootstrap"}}');
const digest = payloadDigest(payload);
const claimDigest = "c".repeat(64);
const proof = {
  platform: "linux", arch: "x64", node: "24.23.0", v8: "test-v8",
  uid: 1000, gid: 1000, environment: 0, noNewPrivileges: true, capabilities: "0000000000000000",
  rootReadOnly: true, interfaces: ["lo"], cpuMax: "100000 100000", memoryMax: 201_326_592,
  swapMax: 0, pidsMax: 64, cpuSoft: 2, cpuHard: 2, coreSoft: 0, coreHard: 0,
};
const encoded = (value: unknown) => Buffer.from(JSON.stringify(value));
const frame = (lease = first) => ({ version: 1, lease, digest, claim_digest: claimDigest, attestation: proof,
  outcome: { kind: "exit", code: 0, signal: null, stdout: "e30=", stderr: "", oomKills: 0, cpuMicros: 123 } });

void test("supervisor input is bounded, canonical, and bound to its payload digest", () => {
  const request = { version: 1, lease: first, digest, claim_digest: claimDigest, payload: payload.toString("base64") };
  assert.deepEqual(parseSupervisorRequest(encoded(request))?.payload, payload);
  assert.equal(parseSupervisorRequest(encoded({ ...request, digest: "0".repeat(64) })), undefined);
  assert.equal(parseSupervisorRequest(encoded({ ...request, payload: "e30" })), undefined);
  assert.equal(parseSupervisorRequest(encoded({ ...request, payload: Buffer.alloc(supervisorLimits.payload + 1).toString("base64") })), undefined);
  assert.equal(parseSupervisorRequest(Buffer.alloc(supervisorLimits.frame + 1)), undefined);
  assert.equal(decodeCanonicalBase64("YR==", 4), undefined);
  assert.deepEqual(decodeCanonicalBase64("", 4), Buffer.alloc(0));
});

void test("only the first complete frame for the exact live launch is accepted", () => {
  const current = new LaunchBinding(first, digest, claimDigest, "test-v8");
  assert.deepEqual(current.consume(encoded(frame())), frame());
  assert.equal(current.consume(encoded(frame())), undefined);
  const swapped = new LaunchBinding(first, digest, claimDigest, "test-v8");
  assert.equal(swapped.consume(encoded(frame(second))), undefined);
  assert.equal(swapped.consume(encoded(frame())), undefined);
  assert.equal(new LaunchBinding(first, digest, claimDigest, "different-v8").consume(encoded(frame())), undefined);
  assert.equal(new LaunchBinding(first, "0".repeat(64), claimDigest, "test-v8").consume(encoded(frame())), undefined);
  assert.equal(new LaunchBinding(first, digest, "0".repeat(64), "test-v8").consume(encoded(frame())), undefined);
  assert.equal(new LaunchBinding(first, digest, claimDigest, "test-v8").consume(Buffer.from("{")), undefined);
  assert.equal(new LaunchBinding(first, digest, claimDigest, "test-v8").consume(Buffer.alloc(supervisorLimits.frame + 1)), undefined);
});

void test("exit value, signal, timeout, and measured OOM remain distinct", () => {
  const observe = (outcome: unknown) => new LaunchBinding(first, digest, claimDigest, "test-v8").consume(encoded({ ...frame(), outcome }))?.outcome;
  const exit = frame().outcome;
  assert.deepEqual(observe({ ...exit, code: 137 }), { ...exit, code: 137 });
  assert.deepEqual(observe({ ...exit, code: null, signal: "SIGKILL", oomKills: 1 }),
    { ...exit, code: null, signal: "SIGKILL", oomKills: 1 });
  assert.deepEqual(observe({ kind: "timeout" }), { kind: "timeout" });
  assert.equal(observe({ ...exit, code: 137, signal: "SIGKILL" }), undefined);
  assert.equal(observe({ ...exit, code: null, signal: null }), undefined);
  assert.equal(observe({ ...exit, stdout: "not base64" }), undefined);
  assert.equal(observe({ ...exit, oomKills: -1 }), undefined);
  assert.equal(observe({ ...exit, cpuMicros: -1 }), undefined);
});

void test("prior-format frames without resource accounting fail closed", () => {
  const complete = frame();
  const withoutCpu = Object.fromEntries(Object.entries(complete.outcome).filter(([key]) => key !== "cpuMicros"));
  const withoutBoth = Object.fromEntries(Object.entries(withoutCpu).filter(([key]) => key !== "oomKills"));
  assert.deepEqual(new LaunchBinding(first, digest, claimDigest, "test-v8").consume(encoded(complete)), complete);
  for (const outcome of [withoutCpu, withoutBoth]) {
    const binding = new LaunchBinding(first, digest, claimDigest, "test-v8");
    assert.equal(binding.consume(encoded({ ...complete, outcome })), undefined);
    assert.equal(binding.consume(encoded(complete)), undefined);
  }
});

void test("unattested confinement cannot produce an accepted frame", () => {
  for (const difference of [
    { rootReadOnly: false }, { interfaces: ["lo", "eth0"] }, { swapMax: 1 }, { pidsMax: 65 },
    { cpuMax: "max 100000" }, { cpuHard: 3 }, { memoryMax: 0 }, { uid: 0 },
    { noNewPrivileges: false }, { capabilities: "0000000000000001" }, { environment: 1 },
  ]) {
    const unconfined = { ...frame(), attestation: { ...proof, ...difference } };
    assert.equal(new LaunchBinding(first, digest, claimDigest, "test-v8").consume(encoded(unconfined)), undefined);
  }
});

void test("reporter refuses an ordinary unconfined local process", () => {
  const reporter = fileURLToPath(new URL("../src/native/supervisor-reporter.ts", import.meta.url));
  const request = { version: 1, lease: first, digest, claim_digest: claimDigest, payload: payload.toString("base64") };
  const result = spawnSync(process.execPath, [reporter], { input: encoded(request), env: {}, encoding: "utf8", timeout: 6_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});
