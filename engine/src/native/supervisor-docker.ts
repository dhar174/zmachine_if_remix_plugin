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
const role = "native-worker-v1";
const workerName = (lease: string) => "zirp-native-" + lease;
const randomLease = () => randomBytes(16).toString("hex");
const imagePin = z.strictObject({ version: z.literal(1), image: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  adapter_build: z.string().regex(/^[a-f0-9]{64}$/u) });

type CommandResult = { code: number | null; output: Buffer; errors: Buffer; interrupted: boolean };
type WorkerOutcome = { kind: "complete"; code: number; output: Buffer; diagnostics: Buffer } |
  { kind: "signal"; signal: string; cpuMicros: number } | { kind: "resource_oom"; kills: number; cpuMicros: number } |
  { kind: "timeout" | "cancelled" | "unavailable" };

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
    Tty: z.literal(false), OpenStdin: z.literal(true), Volumes: z.null(), Labels: z.record(z.string(), z.string()) }),
  HostConfig: z.object({ NetworkMode: z.literal("none"), IpcMode: z.literal("none"), CgroupnsMode: z.literal("private"),
    NanoCpus: z.literal(1_000_000_000), Memory: z.literal(supervisorLimits.memory), MemorySwap: z.literal(supervisorLimits.memory),
    PidsLimit: z.literal(supervisorLimits.pids), ReadonlyRootfs: z.literal(true), Privileged: z.literal(false),
    CapAdd: z.null(), CapDrop: z.array(z.literal("ALL")).length(1), SecurityOpt: z.array(z.literal("no-new-privileges")).length(1),
    Runtime: z.literal("runc"), Binds: z.null(), VolumesFrom: z.null(), Devices: z.array(z.unknown()).length(0),
    DeviceRequests: nullableList, DeviceCgroupRules: nullableList, PidMode: z.literal(""),
    RestartPolicy: z.object({ Name: z.literal("no") }), LogConfig: z.object({ Type: z.literal("none") }),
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

function inspectWorker(item: Pick<JournalRow, "lease" | "image" | "claim_digest" | "container">,
  reference: string, signal?: AbortSignal): Promise<string | null> {
  return new Promise((resolve, reject) => {
    if (!/^(?:zirp-native-[a-f0-9]{32}|[a-f0-9]{64})$/u.test(reference)) {
      reject(new Error("Invalid worker inspection reference."));
      return;
    }
    const failed = () => reject(new Error("Worker inspection unavailable."));
    const http = requestDocker({ socketPath: dockerSocket, method: "GET", signal,
      path: "/v1.52/containers/" + reference + "/json" }, (response) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 131_072) http.destroy(new Error("Worker inspection exceeds its bound."));
        else chunks.push(chunk);
      });
      response.once("error", failed);
      response.once("end", () => {
        try { resolve(workerInspection(response.statusCode, reference, Buffer.concat(chunks).toString("utf8"), item)); }
        catch { failed(); }
      });
    });
    const timeout = setTimeout(() => http.destroy(new Error("Worker inspection timed out.")), 5_000);
    http.once("error", failed);
    http.once("close", () => clearTimeout(timeout));
    http.end();
  });
}

function namedContainer(item: JournalRow): Promise<string | null> {
  return inspectWorker(item, workerName(item.lease));
}

async function removeWorker(journal: SupervisorJournal, item: JournalRow, token?: string): Promise<void> {
  const id = await namedContainer(item);
  if (id) {
    if (item.container === null && !journal.recordRemovalTarget(item.lease, id, token)) {
      throw new Error("Worker cleanup target could not be recorded.");
    }
    const removed = await docker(["container", "rm", "--force", id], undefined, undefined, 1024);
    if (removed.code !== 0 || removed.interrupted || removed.errors.length || removed.output.toString("utf8").trim() !== id) {
      throw new Error("Worker cleanup failed.");
    }
  }
  if (await namedContainer(id ? { ...item, container: id } : item)) throw new Error("Worker remained after cleanup.");
}

export class DockerWorkerSupervisor {
  private readonly image: string;
  private readonly journal: SupervisorJournal;
  private readonly privateZ5Beta: boolean;
  private broken = false;
  private sweeping = false;

  private constructor(image: string, journal: SupervisorJournal, privateZ5Beta = false) {
    this.image = image;
    this.journal = journal;
    this.privateZ5Beta = privateZ5Beta;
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
    const version = await docker(["version", "--format", "{{.Server.Version}} {{.Server.Os}} {{.Server.Arch}}"], undefined, undefined, 1024);
    const cgroup = await docker(["info", "--format", "{{.CgroupVersion}}"], undefined, undefined, 1024);
    const image = await docker(["image", "inspect", "--format", "{{.Id}} {{.Os}} {{.Architecture}}", pin.image], undefined, undefined, 1024);
    const approvedDockerVersions = ["29.8.0 linux amd64", "29.10.2 linux amd64"];
    if (version.code !== 0 || version.errors.length || !approvedDockerVersions.includes(version.output.toString("utf8").trim()) ||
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
        await removeWorker(this.journal, item, token);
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
    try {
      if (signal.aborted) return interrupted();
      if (this.broken) return { kind: "unavailable" };
      createDispatched = true;
      const create = await docker(["create", "--pull", "never", "-i", "--network", "none", "--ipc", "none", "--cgroupns", "private",
        "--cpus", "1", "--memory", "192m", "--memory-swap", "192m", "--pids-limit", "64", "--read-only", "--user", "1000:1000",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--ulimit", "cpu=2:2", "--ulimit", "core=0:0", "--log-driver", "none",
        "--name", workerName(lease), "--label", "org.zirp.role=" + role, "--label", "org.zirp.lease=" + lease,
        "--label", "org.zirp.claim=" + claimDigest, "--entrypoint", "/usr/bin/env", this.image,
        "-i", "/usr/local/bin/node", "/fixture/engine/dist/native/supervisor-reporter.js"], undefined, signal, 1024);
      const id = create.output.toString("utf8").trim();
      if (signal.aborted) outcome = interrupted();
      else if (!this.broken && create.code === 0 && !create.interrupted && !create.errors.length && this.journal.attach(lease, id)) {
        const item = this.journal.get(lease);
        if (!this.broken && item && await inspectWorker(item, id, signal) === id && !this.broken && !signal.aborted) {
          const request = Buffer.from(JSON.stringify({ version: 1, lease, digest, claim_digest: claimDigest, payload: payload.toString("base64") }));
          const run = await docker(["start", "--attach", "--interactive", id], request, signal);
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
      try {
        if (createDispatched) {
          if (!this.journal.beginRemoval(lease)) throw new Error("Worker cleanup ownership lost.");
          const item = this.journal.get(lease);
          if (!item) throw new Error("Worker intent disappeared.");
          await removeWorker(this.journal, item);
          if (!this.journal.finish(lease)) throw new Error("Worker cleanup not recorded.");
        } else if (!this.journal.releaseUnstarted(lease)) {
          throw new Error("Unstarted worker intent could not be released.");
        }
      } catch { this.failClosed(); outcome = { kind: "unavailable" }; }
    }
    return signal.aborted ? interrupted() : this.broken ? { kind: "unavailable" } : outcome;
  }
}
