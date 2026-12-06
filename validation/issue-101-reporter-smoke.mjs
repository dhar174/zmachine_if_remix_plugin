// Run only with an explicitly staged, disposable image containing this checkout's compiled runtime.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { LaunchBinding, payloadDigest, supervisorLimits } from "../engine/dist/native/supervisor-protocol.js";

const image = process.argv[2];
assert.match(image ?? "", /^sha256:[a-f0-9]{64}$/u);
const lease = randomBytes(16).toString("hex");
const payload = Buffer.from(JSON.stringify({ request: { kind: "bootstrap" } }));
const digest = payloadDigest(payload);
const claimDigest = payloadDigest(Buffer.from("reporter-smoke"));
const request = JSON.stringify({ version: 1, lease, digest, claim_digest: claimDigest, payload: payload.toString("base64") });
const args = ["run", "--rm", "-i", "--pull", "never", "--network", "none", "--ipc", "none",
  "--cgroupns", "private", "--cpus", "1", "--memory", "192m", "--memory-swap", "192m",
  "--pids-limit", "64", "--read-only", "--user", "1000:1000", "--cap-drop", "ALL",
  "--security-opt", "no-new-privileges", "--ulimit", "cpu=2:2", "--ulimit", "core=0:0",
  "--log-driver", "none", "--entrypoint", "/usr/bin/env", image,
  "-i", "/usr/local/bin/node", "/fixture/engine/dist/native/supervisor-reporter.js"];
const started = performance.now();
const result = spawnSync("docker", args, { input: Buffer.from(request), maxBuffer: supervisorLimits.frame + 65_536,
  timeout: 12_000, windowsHide: true });
assert.ifError(result.error);
assert.equal(result.status, 0, result.stderr?.toString());
assert.equal(result.stderr.toString(), "");
const untrusted = JSON.parse(result.stdout.toString());
const frame = new LaunchBinding(lease, digest, claimDigest, untrusted.attestation?.v8).consume(result.stdout);
assert.ok(frame);
assert.equal(frame.outcome.kind, "exit");
assert.equal(frame.outcome.code, 0);
assert.equal(frame.outcome.signal, null);
assert.equal(frame.outcome.oomKills, 0);
assert.equal(frame.outcome.stderr, "");
const response = JSON.parse(Buffer.from(frame.outcome.stdout, "base64").toString());
assert.equal(response.identity.story_sha256, "96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b");
assert.equal(response.opening.command, "SEED 42");
assert.match(response.fingerprint, /^[a-f0-9]{64}$/u);
process.stdout.write(JSON.stringify({ image, elapsed_ms: Math.round(performance.now() - started),
  node: frame.attestation.node, v8: frame.attestation.v8, cpu: frame.attestation.cpuMax,
  memory: frame.attestation.memoryMax, outcome: frame.outcome.kind,
  story_sha256: response.identity.story_sha256, adapter_build: response.identity.adapter_build }) + "\n");
