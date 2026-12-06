import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeWorkerOptions } from "./executor.ts";
import { SupervisorAttestation, SupervisorFrame, parseSupervisorRequest, supervisorLimits } from "./supervisor-protocol.ts";

function attestation() {
  const status = readFileSync("/proc/self/status", "utf8");
  const statusValue = (name: string) => new RegExp("^" + name + ":\\s*(\\S+)", "mu").exec(status)?.[1];
  const limits = readFileSync("/proc/self/limits", "utf8");
  const limit = (name: string) => new RegExp("^" + name + "\\s+(\\d+)\\s+(\\d+)", "mu").exec(limits);
  const cpu = limit("Max cpu time");
  const core = limit("Max core file size");
  const root = readFileSync("/proc/self/mountinfo", "utf8").split("\n")
    .map((line) => line.split(" ")).find((parts) => parts[4] === "/");
  const read = (name: string) => readFileSync("/sys/fs/cgroup/" + name, "utf8").trim();
  return SupervisorAttestation.parse({
    platform: process.platform, arch: process.arch, node: process.versions.node, v8: process.versions.v8,
    uid: process.getuid?.(), gid: process.getgid?.(), environment: Object.keys(process.env).length,
    noNewPrivileges: statusValue("NoNewPrivs") === "1", capabilities: statusValue("CapEff"),
    rootReadOnly: root?.[5]?.split(",").includes("ro") === true,
    interfaces: readdirSync("/sys/class/net").sort(), cpuMax: read("cpu.max"),
    memoryMax: Number(read("memory.max")), swapMax: Number(read("memory.swap.max")),
    pidsMax: Number(read("pids.max")), cpuSoft: Number(cpu?.[1]), cpuHard: Number(cpu?.[2]),
    coreSoft: Number(core?.[1]), coreHard: Number(core?.[2]),
  });
}

function oomKills() {
  const events = readFileSync("/sys/fs/cgroup/memory.events.local", "utf8");
  const match = /^oom_kill (\d+)$/mu.exec(events);
  if (!match?.[1]) throw new Error("Memory accounting is unavailable.");
  return Number(match[1]);
}

function cpuMicros() {
  const stats = readFileSync("/sys/fs/cgroup/cpu.stat", "utf8");
  const match = /^usage_usec (\d+)$/mu.exec(stats);
  if (!match?.[1]) throw new Error("CPU accounting is unavailable.");
  return Number(match[1]);
}

async function run() {
  // PID 1 must also expire when its input producer or coordinator disappears.
  const worker: { kill?: () => void } = {};
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    if (worker.kill) worker.kill();
    else process.exit(124);
  }, 4_500);
  timeout.unref();
  const input: Buffer[] = [];
  let size = 0;
  for await (const part of process.stdin as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > supervisorLimits.frame) throw new Error("Oversized supervisor request.");
    input.push(part);
  }
  const parsed = parseSupervisorRequest(Buffer.concat(input));
  if (!parsed) throw new Error("Invalid supervisor request.");
  const proof = attestation();
  const beforeOom = oomKills();
  const beforeCpu = cpuMicros();
  const script = fileURLToPath(new URL("worker" + extname(fileURLToPath(import.meta.url)), import.meta.url));
  const child = spawn(process.execPath, [...nativeWorkerOptions, script], { env: {}, stdio: ["pipe", "pipe", "pipe"] });
  worker.kill = () => { child.kill("SIGKILL"); };
  const output: Buffer[] = [];
  const errors: Buffer[] = [];
  let outputBytes = 0;
  let errorBytes = 0;
  let overflow = false;
  let transportError = false;
  const stop = () => worker.kill?.();
  const collect = (parts: Buffer[], max: number, total: number, chunk: Buffer) => {
    const next = total + chunk.length;
    if (next > max) { overflow = true; stop(); }
    else parts.push(chunk);
    return next;
  };
  child.stdout?.on("data", (chunk: Buffer) => { outputBytes = collect(output, supervisorLimits.payload, outputBytes, chunk); });
  child.stderr?.on("data", (chunk: Buffer) => { errorBytes = collect(errors, supervisorLimits.diagnostic, errorBytes, chunk); });
  child.once("error", () => { transportError = true; stop(); });
  child.stdin?.once("error", () => { transportError = true; stop(); });
  child.stdout?.once("error", () => { transportError = true; stop(); });
  child.stderr?.once("error", () => { transportError = true; stop(); });
  process.once("SIGTERM", stop);
  child.stdin?.end(parsed.payload);
  const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) => {
    child.once("close", (result, termination) => resolve([result, termination]));
  });
  clearTimeout(timeout);
  const afterOom = oomKills();
  const afterCpu = cpuMicros();
  if (afterOom < beforeOom || afterCpu < beforeCpu) throw new Error("Resource accounting moved backwards.");
  const outcome = timedOut ? { kind: "timeout" as const } : overflow ? { kind: "overflow" as const } :
    transportError ? { kind: "transport_error" as const } : {
      kind: "exit" as const, code, signal, stdout: Buffer.concat(output).toString("base64"),
      stderr: Buffer.concat(errors).toString("base64"), oomKills: afterOom - beforeOom, cpuMicros: afterCpu - beforeCpu,
    };
  const frame = SupervisorFrame.parse({ version: 1, lease: parsed.request.lease, digest: parsed.request.digest,
    claim_digest: parsed.request.claim_digest,
    attestation: proof, outcome });
  const encoded = JSON.stringify(frame);
  if (Buffer.byteLength(encoded) > supervisorLimits.frame) throw new Error("Oversized supervisor frame.");
  process.stdout.write(encoded);
}

run().catch(() => { process.exitCode = 1; });
