import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { request as requestDocker } from "node:http";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { canonicalDigest } from "../contracts.ts";
import { nativeIdentity, nativeStory } from "./checkpoint.ts";
import { genericAdmission, genericProfile } from "./generic.ts";
import { SupervisorJournal } from "./supervisor-journal.ts";
import type { JournalRow } from "./supervisor-journal.ts";
import { LaunchBinding, decodeCanonicalBase64, payloadDigest, supervisorLimits } from "./supervisor-protocol.ts";

const executable = "/usr/bin/docker";
const dockerSocket = "/var/run/docker.sock";
const prefix = ["--config", "/nonexistent/zirp-docker-config", "--host", "unix://" + dockerSocket];
const dockerApiMajor = 1;
const dockerApiMinor = 52;
const dockerApiPath = `/v${dockerApiMajor}.${dockerApiMinor}/containers/`;
const role = "native-worker-v1";
const workerName = (lease: string) => "zirp-native-" + lease;
const randomLease = () => randomBytes(16).toString("hex");
const imagePin = z.strictObject({ version: z.literal(1), image: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  adapter_build: z.string().regex(/^[a-f0-9]{64}$/u) });

type CommandResult = { code: number | null; output: Buffer; errors: Buffer; interrupted: boolean };
type WorkerOutcome = { kind: "complete"; code: number; output: Buffer; diagnostics: Buffer } |
  { kind: "signal"; signal: string; cpuMicros: number } | { kind: "resource_oom"; kills: number; cpuMicros: number } |
  { kind: "timeout" | "cancelled" | "unavailable" };

type DockerTransport = { request: typeof requestDocker; setTimer: typeof setTimeout; clearTimer: typeof clearTimeout };
const dockerTransport: DockerTransport = { request: requestDocker, setTimer: setTimeout, clearTimer: clearTimeout };

async function docker(args: string[], input?: Buffer, signal?: AbortSignal, max: number = supervisorLimits.frame): Promise<CommandResult> {
  if (signal?.aborted) return { code: null, output: Buffer.alloc(0), errors: Buffer.alloc(0), interrupted: true };
  return new Promise((resolve) => {
    const child = spawn(executable, [...prefix, ...args], {
      env: { PATH: "/usr/bin:/bin" }, stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
    });
    const output: Buffer[] = [];
    const errors: Buffer[] = [];
    let outputBytes = 0;
    let errorBytes = 0;
    let failed = false;
    let interrupted = false;
    const stop = () => { interrupted = true; child.kill("SIGKILL"); };
    const limit = setTimeout(stop, 5_000);
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    child.once("error", () => { failed = true; stop(); });
    child.stdin?.once("error", () => { failed = true; stop(); });
    child.stdout?.on("data", (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > max) { failed = true; stop(); } else output.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      errorBytes += chunk.length;
      if (errorBytes > supervisorLimits.diagnostic) { failed = true; stop(); } else errors.push(chunk);
    });
    child.stdout?.once("error", () => { failed = true; stop(); });
    child.stderr?.once("error", () => { failed = true; stop(); });
    child.once("close", (code) => {
      clearTimeout(limit);
      signal?.removeEventListener("abort", stop);
      resolve({ code: failed ? null : code, output: Buffer.concat(output), errors: Buffer.concat(errors), interrupted });
    });
    child.stdin?.end(input);
  });
}

const nullableList = z.array(z.unknown()).nullable();
const inspected = z.object({
  Id: z.string().regex(/^[a-f0-9]{64}$/u), Image: z.string(), Name: z.string(), Mounts: z.array(z.unknown()).length(0),
  Config: z.object({ User: z.literal("1000:1000"), Image: z.string(), Entrypoint: z.tuple([z.literal("/usr/bin/env")]),
    Cmd: z.tuple([z.literal("-i"), z.literal("/usr/local/bin/node"), z.literal("/fixture/engine/dist/native/supervisor-reporter.js")]),
    Tty: z.literal(false), OpenStdin: z.literal(true), StdinOnce: z.literal(true), AttachStdin: z.literal(true),
    AttachStdout: z.literal(true), AttachStderr: z.literal(true), Volumes: z.null(), Labels: z.record(z.string(), z.string()) }),
  HostConfig: z.object({ NetworkMode: z.literal("none"), IpcMode: z.literal("none"), CgroupnsMode: z.literal("private"),
    NanoCpus: z.literal(1_000_000_000), Memory: z.literal(supervisorLimits.memory), MemorySwap: z.literal(supervisorLimits.memory),
    PidsLimit: z.literal(supervisorLimits.pids), ReadonlyRootfs: z.literal(true), Privileged: z.literal(false),
    CapAdd: z.null(), CapDrop: z.array(z.literal("ALL")).length(1), SecurityOpt: z.array(z.literal("no-new-privileges")).length(1),
    Runtime: z.literal("runc"), Binds: z.null(), VolumesFrom: z.null(), Devices: z.array(z.unknown()).length(0),
    DeviceRequests: nullableList, DeviceCgroupRules: nullableList, PidMode: z.literal(""),
    AutoRemove: z.literal(false), PublishAllPorts: z.literal(false),
    RestartPolicy: z.object({ Name: z.literal("no"), MaximumRetryCount: z.literal(0) }),
    LogConfig: z.object({ Type: z.literal("none"), Config: z.strictObject({}) }),
    Ulimits: z.array(z.object({ Name: z.string(), Soft: z.number(), Hard: z.number() })).length(2),
  }),
});

function confinedId(value: unknown, item: Pick<JournalRow, "lease" | "image" | "claim_digest">, expectedId?: string): string | null {
  const result = inspected.safeParse(value);
  if (!result.success) return null;
  const container = result.data;
  const labels = container.Config.Labels;
  const limits = container.HostConfig.Ulimits;
  return (expectedId === undefined || container.Id === expectedId) &&
    container.Name === "/" + workerName(item.lease) && container.Image === item.image && container.Config.Image === item.image &&
    labels["org.zirp.role"] === role && labels["org.zirp.lease"] === item.lease && labels["org.zirp.claim"] === item.claim_digest &&
    container.HostConfig.DeviceRequests === null && container.HostConfig.DeviceCgroupRules === null &&
    limits.some((limit) => limit.Name === "cpu" && limit.Soft === 2 && limit.Hard === 2) &&
    limits.some((limit) => limit.Name === "core" && limit.Soft === 0 && limit.Hard === 0) ? container.Id : null;
}

export function confinedContainer(value: unknown, item: Pick<JournalRow, "lease" | "image" | "claim_digest">, expectedId?: string): boolean {
  return confinedId(value, item, expectedId) !== null;
}

export function workerInspection(status: number | undefined, reference: string, body: string,
  item: Pick<JournalRow, "lease" | "image" | "claim_digest" | "container">): string | null {
  const payload: unknown = JSON.parse(body);
  if (status === 404) {
    const reply = z.object({ message: z.string() }).safeParse(payload);
    if (reply.success && reply.data.message === "No such container: " + reference) return null;
  }
  if (status !== 200) throw new Error("Worker inspection unavailable.");
  const id = confinedId(payload, item, item.container ?? undefined);
  if (!id) throw new Error("Worker identity or confinement differs from its journal.");
  return id;
}

function dockerApi(transport: DockerTransport, path: string, max: number, signal?: AbortSignal, body?: string):
  Promise<{ status: number | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) throw new Error("Worker Docker request unavailable.");
    const headers = body === undefined ? undefined : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) };
    const http = transport.request({ socketPath: dockerSocket, method: body === undefined ? "GET" : "POST",
      path: dockerApiPath + path, headers });
    // Own cancellation so no transport teardown can race a still-pending result.
    let settled = false;
    const settle = () => {
      if (settled) return false;
      settled = true;
      transport.clearTimer(timeout);
      signal?.removeEventListener("abort", fail);
      return true;
    };
    const fail = () => {
      if (!settle()) return;
      reject(new Error("Worker Docker request unavailable."));
      http.destroy();
    };
    http.on("error", fail);
    http.once("close", fail);
    http.once("response", (response) => {
      response.on("error", fail);
      if (settled) { response.destroy(); return; }
      response.once("aborted", fail);
      response.once("close", fail);
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on("data", (chunk: Buffer) => {
        if (settled) return;
        bytes += chunk.length;
        if (bytes > max) fail();
        else chunks.push(chunk);
      });
      response.once("end", () => {
        if (!response.complete) { fail(); return; }
        if (settle()) resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") });
      });
    });
    const timeout = transport.setTimer(fail, 5_000);
    signal?.addEventListener("abort", fail, { once: true });
    if (signal?.aborted) { fail(); return; }
    try { http.end(body); }
    catch { fail(); }
  });
}

async function inspectWorker(item: Pick<JournalRow, "lease" | "image" | "claim_digest" | "container">,
  reference: string, signal: AbortSignal | undefined, transport: DockerTransport): Promise<string | null> {
  if (!/^(?:zirp-native-[a-f0-9]{32}|[a-f0-9]{64})$/u.test(reference)) throw new Error("Invalid worker inspection reference.");
  const response = await dockerApi(transport, reference + "/json", 131_072, signal);
  return workerInspection(response.status, reference, response.body, item);
}

const createdWorker = z.strictObject({
  Id: z.string().length(64).regex(/^[a-f0-9]+$/u), Warnings: z.array(z.string()).length(0).nullable(),
});

export function workerCreation(status: number | undefined, body: string): string {
  if (status !== 201) throw new Error("Worker creation unavailable.");
  return createdWorker.parse(JSON.parse(body) as unknown).Id;
}

async function createWorker(image: string, lease: string, claimDigest: string, signal: AbortSignal, transport: DockerTransport): Promise<string> {
  const body = JSON.stringify({
    Image: image, User: "1000:1000", Entrypoint: ["/usr/bin/env"],
    Cmd: ["-i", "/usr/local/bin/node", "/fixture/engine/dist/native/supervisor-reporter.js"],
    AttachStdin: true, AttachStdout: true, AttachStderr: true, OpenStdin: true, StdinOnce: true, Tty: false,
    Labels: { "org.zirp.role": role, "org.zirp.lease": lease, "org.zirp.claim": claimDigest },
    HostConfig: {
      NetworkMode: "none", IpcMode: "none", CgroupnsMode: "private", NanoCpus: 1_000_000_000,
      Memory: supervisorLimits.memory, MemorySwap: supervisorLimits.memory, PidsLimit: supervisorLimits.pids,
      ReadonlyRootfs: true, Privileged: false, CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges"], Devices: [],
      Runtime: "runc", AutoRemove: false, PublishAllPorts: false, RestartPolicy: { Name: "no", MaximumRetryCount: 0 },
      Ulimits: [{ Name: "cpu", Soft: 2, Hard: 2 }, { Name: "core", Soft: 0, Hard: 0 }],
      LogConfig: { Type: "none", Config: {} },
    },
  });
  const response = await dockerApi(transport, "create?name=" + workerName(lease), 4_096, signal, body);
  return workerCreation(response.status, response.body);
}

async function removeWorker(journal: SupervisorJournal, item: JournalRow, transport: DockerTransport,
  command: typeof docker, token?: string): Promise<void> {
  const name = workerName(item.lease);
  const id = await inspectWorker(item, name, undefined, transport);
  if (id) {
    if (item.container === null && !journal.recordRemovalTarget(item.lease, id, token)) {
      throw new Error("Worker cleanup target could not be recorded.");
    }
    const removed = await command(["container", "rm", "--force", id], undefined, undefined, 1024);
    if (removed.code !== 0 || removed.interrupted || removed.errors.length || removed.output.toString("utf8").trim() !== id) {
      throw new Error("Worker cleanup failed.");
    }
  }
  if (await inspectWorker(id ? { ...item, container: id } : item, name, undefined, transport)) {
    throw new Error("Worker remained after cleanup.");
  }
}

function apiVersion(text: string): number | undefined {
  const parts = /^([1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/u.exec(text);
  return parts ? Number(parts[1]) * 1_000 + Number(parts[2]) : undefined;
}

export function approvedDockerRuntime(report: string): boolean {
  const fields = report.trim().split(" ");
  if (fields.length !== 5) return false;
  const [version, os, arch, maxText, minText] = fields;
  const max = apiVersion(maxText!);
  const min = apiVersion(minText!);
  const required = dockerApiMajor * 1_000 + dockerApiMinor;
  return (version === "29.8.0" || version === "29.10.2") && os === "linux" && arch === "amd64" &&
    min !== undefined && max !== undefined && min <= required && required <= max;
}

export class DockerWorkerSupervisor {
  private readonly image: string;
  private readonly journal: SupervisorJournal;
  private readonly privateZ5Beta: boolean;
  private readonly transport: DockerTransport;
  private readonly command: typeof docker;
  private broken = false;
  private sweeping = false;

  private constructor(image: string, journal: SupervisorJournal, privateZ5Beta = false,
    transport = dockerTransport, command = docker) {
    this.image = image;
    this.journal = journal;
    this.privateZ5Beta = privateZ5Beta;
    this.transport = transport;
    this.command = command;
  }

  private failClosed(): void {
    if (this.broken) return;
    this.broken = true;
    process.stderr.write('{"native_worker_readiness":"unavailable","restart_required":true}\n');
  }

  static async start(journalPath: string, privateZ5Beta = false): Promise<DockerWorkerSupervisor> {
    if (process.platform !== "linux" || process.arch !== "x64" || process.versions.node !== "24.23.0" ||
        !import.meta.url.endsWith(".js")) throw new Error("Unsupported supervisor runtime.");
    const pin = imagePin.parse(JSON.parse(readFileSync(fileURLToPath(new URL("../../native-worker-image.json", import.meta.url)), "utf8")) as unknown);
    if (pin.adapter_build !== nativeIdentity().adapter_build) throw new Error("Worker image adapter differs.");
    const version = await docker(["version", "--format", "{{.Server.Version}} {{.Server.Os}} {{.Server.Arch}} {{.Server.APIVersion}} {{.Server.MinAPIVersion}}"],
      undefined, undefined, 1024);
    const cgroup = await docker(["info", "--format", "{{.CgroupVersion}}"], undefined, undefined, 1024);
    const image = await docker(["image", "inspect", "--format", "{{.Id}} {{.Os}} {{.Architecture}}", pin.image], undefined, undefined, 1024);
    if (version.code !== 0 || version.interrupted || version.errors.length || !approvedDockerRuntime(version.output.toString("utf8")) ||
        cgroup.code !== 0 || cgroup.errors.length || cgroup.output.toString("utf8").trim() !== "2" ||
        image.code !== 0 || image.errors.length || image.output.toString("utf8").trim() !== pin.image + " linux amd64") {
      throw new Error("The pinned container runtime cannot be attested.");
    }
    const supervisor = new DockerWorkerSupervisor(pin.image, new SupervisorJournal(journalPath), privateZ5Beta);
    try {
      await supervisor.recover(true);
      const payload = Buffer.from(JSON.stringify({ request: { kind: "bootstrap" } }));
      const result = await supervisor.execute(payload, payloadDigest(Buffer.from(randomLease())), AbortSignal.timeout(5_000));
      if (result.kind !== "complete" || result.code !== 0 || result.diagnostics.length) throw new Error("Worker startup check failed.");
      const startup = z.object({ identity: z.json(), opening: z.object({ command: z.literal("SEED 42") }) })
        .parse(JSON.parse(result.output.toString("utf8")) as unknown);
      if (canonicalDigest(startup.identity) !== canonicalDigest(nativeIdentity())) throw new Error("Worker identity differs.");
      const timer = setInterval(() => { void supervisor.recover(false); }, 30_000);
      timer.unref();
      return supervisor;
    } catch (error) { supervisor.journal.close(); throw error; }
  }

  private async recover(starting: boolean): Promise<void> {
    if (this.sweeping) { if (starting) throw new Error("Recovery already running."); return; }
    this.sweeping = true;
    try {
      for (const item of this.journal.rows()) {
        if (item.state === "reaped" && item.confirmed === 1) continue;
        const token = randomLease();
        if (!this.journal.claimRecovery(item.lease, token)) {
          if (starting && item.state !== "reaped") throw new Error("Another supervisor retains an active worker.");
          continue;
        }
        await removeWorker(this.journal, item, this.transport, this.command, token);
        if (!this.journal.finish(item.lease, token)) throw new Error("Worker cleanup claim was lost.");
      }
    } catch (error) {
      this.failClosed();
      if (starting) throw error;
    } finally { this.sweeping = false; }
  }

  async execute(payload: Buffer, claimDigest: string, signal: AbortSignal): Promise<WorkerOutcome> {
    const interrupted = (): WorkerOutcome => ({ kind: signal.reason instanceof Error && signal.reason.name === "TimeoutError" ? "timeout" : "cancelled" });
    if (this.broken || payload.length > supervisorLimits.payload || !/^[a-f0-9]{64}$/u.test(claimDigest)) return { kind: "unavailable" };
    if (signal.aborted) return interrupted();
    try {
      const request = z.strictObject({ request: z.unknown(), story: z.string().optional(), profile: z.literal(genericProfile).optional() })
        .parse(JSON.parse(payload.toString("utf8")) as unknown);
      const story = request.story === undefined ? undefined : decodeCanonicalBase64(request.story, 256 * 1024);
      if (request.profile === genericProfile) {
        if (!this.privateZ5Beta || !story || genericAdmission(story)) return { kind: "unavailable" };
      } else if (request.story !== undefined && (!story || payloadDigest(story) !== nativeStory)) {
        return { kind: "unavailable" };
      }
    } catch { return { kind: "unavailable" }; }
    const lease = randomLease();
    const digest = payloadDigest(payload);
    try {
      while (true) {
        if (signal.aborted || this.broken) return signal.aborted ? interrupted() : { kind: "unavailable" };
        if (this.journal.reserve(lease, digest, claimDigest, this.image)) break;
        await delay(25, undefined, { signal }).catch(() => undefined);
      }
    } catch { this.failClosed(); return { kind: "unavailable" }; }
    let outcome: WorkerOutcome = { kind: "unavailable" };
    let createDispatched = false;
    const trace = process.env.ZIRP_NATIVE_WORKER_TIMING === "1";
    const milliseconds: Record<string, number> = {};
    let phase: string | undefined;
    let phaseStart = 0;
    let attachDispatchEpochMs: number | undefined;
    const mark = (next?: string) => {
      if (!trace) return;
      const now = performance.now();
      if (phase) milliseconds[phase] = Math.round((now - phaseStart) * 1_000) / 1_000;
      phase = next;
      phaseStart = now;
    };
    try {
      if (signal.aborted) return interrupted();
      if (this.broken) return { kind: "unavailable" };
      createDispatched = true;
      mark("create_response");
      const id = await createWorker(this.image, lease, claimDigest, signal, this.transport);
      mark("journal_update");
      if (signal.aborted) outcome = interrupted();
      else if (!this.broken && this.journal.attach(lease, id)) {
        const item = this.journal.get(lease);
        mark("pre_start_inspect");
        if (!this.broken && item && await inspectWorker(item, id, signal, this.transport) === id && !this.broken && !signal.aborted) {
          mark("attach_prepare");
          const request = Buffer.from(JSON.stringify({ version: 1, lease, digest, claim_digest: claimDigest, payload: payload.toString("base64") }));
          mark("attach_to_cli_exit");
          if (trace) attachDispatchEpochMs = performance.timeOrigin + performance.now();
          const run = await this.command(["start", "--attach", "--interactive", id], request, signal);
          mark("frame_validation");
          if (signal.aborted) outcome = interrupted();
          else if (!this.broken && run.code === 0 && !run.interrupted && !run.errors.length) {
            const frame = new LaunchBinding(lease, digest, claimDigest, process.versions.v8).consume(run.output);
            if (frame?.outcome.kind === "timeout") outcome = { kind: "timeout" };
            else if (frame?.outcome.kind === "exit" && frame.outcome.oomKills > 0) {
              outcome = { kind: "resource_oom", kills: frame.outcome.oomKills, cpuMicros: frame.outcome.cpuMicros };
            } else if (frame?.outcome.kind === "exit" && frame.outcome.signal) {
              outcome = { kind: "signal", signal: frame.outcome.signal, cpuMicros: frame.outcome.cpuMicros };
            } else if (frame?.outcome.kind === "exit" && frame.outcome.code !== null) {
              const output = decodeCanonicalBase64(frame.outcome.stdout, supervisorLimits.payload);
              const diagnostics = decodeCanonicalBase64(frame.outcome.stderr, supervisorLimits.diagnostic);
              if (output && diagnostics) outcome = { kind: "complete", code: frame.outcome.code, output, diagnostics };
            }
          }
        }
      }
    } catch { outcome = { kind: "unavailable" }; }
    finally {
      const lastSetupPhase = phase;
      mark("cleanup");
      try {
        if (createDispatched) {
          if (!this.journal.beginRemoval(lease)) throw new Error("Worker cleanup ownership lost.");
          const item = this.journal.get(lease);
          if (!item) throw new Error("Worker intent disappeared.");
          await removeWorker(this.journal, item, this.transport, this.command);
          if (!this.journal.finish(lease)) throw new Error("Worker cleanup not recorded.");
        } else if (!this.journal.releaseUnstarted(lease)) {
          throw new Error("Unstarted worker intent could not be released.");
        }
      } catch { this.failClosed(); outcome = { kind: "unavailable" }; }
      mark();
      if (trace) process.stderr.write(JSON.stringify({ native_worker_timing: 1, lease, milliseconds, attachDispatchEpochMs,
        lastSetupPhase, outcome: signal.aborted ? interrupted().kind : outcome.kind }) + "\n");
    }
    return signal.aborted ? interrupted() : this.broken ? { kind: "unavailable" } : outcome;
  }
}
