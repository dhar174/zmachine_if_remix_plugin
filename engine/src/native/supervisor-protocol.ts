import { createHash } from "node:crypto";
import { z } from "zod";

// This protocol is private to one coordinator launch and its fixed worker image.
export const supervisorLimits = Object.freeze({
  payload: 1_048_576,
  diagnostic: 16_384,
  frame: 1_572_864,
  memory: 201_326_592,
  pids: 64,
  cpuSeconds: 2,
});

const lease = z.string().regex(/^[a-f0-9]{32}$/u);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const binding = { version: z.literal(1), lease, digest, claim_digest: digest };

export const SupervisorRequest = z.strictObject({
  ...binding,
  payload: z.string().max(Math.ceil(supervisorLimits.payload / 3) * 4),
});
export type SupervisorRequest = z.infer<typeof SupervisorRequest>;

export const SupervisorAttestation = z.strictObject({
  platform: z.literal("linux"), arch: z.literal("x64"), node: z.literal("24.23.0"), v8: z.string().min(1),
  uid: z.literal(1000), gid: z.literal(1000), environment: z.literal(0),
  noNewPrivileges: z.literal(true), capabilities: z.literal("0000000000000000"),
  rootReadOnly: z.literal(true), interfaces: z.array(z.literal("lo")).length(1),
  cpuMax: z.literal("100000 100000"), memoryMax: z.literal(supervisorLimits.memory),
  swapMax: z.literal(0), pidsMax: z.literal(supervisorLimits.pids),
  cpuSoft: z.literal(supervisorLimits.cpuSeconds), cpuHard: z.literal(supervisorLimits.cpuSeconds),
  coreSoft: z.literal(0), coreHard: z.literal(0),
});
export type SupervisorAttestation = z.infer<typeof SupervisorAttestation>;

const exitOutcome = z.strictObject({
  kind: z.literal("exit"), code: z.int().min(0).max(255).nullable(),
  signal: z.string().regex(/^SIG[A-Z0-9]+$/u).max(16).nullable(),
  stdout: z.string().max(Math.ceil(supervisorLimits.payload / 3) * 4),
  stderr: z.string().max(Math.ceil(supervisorLimits.diagnostic / 3) * 4),
  oomKills: z.int().nonnegative(), cpuMicros: z.int().nonnegative(),
}).refine((value) => (value.code === null) !== (value.signal === null));

export const SupervisorFrame = z.strictObject({
  ...binding,
  attestation: SupervisorAttestation,
  outcome: z.union([exitOutcome, z.strictObject({
    kind: z.enum(["timeout", "overflow", "transport_error"]),
  })]),
});
export type SupervisorFrame = z.infer<typeof SupervisorFrame>;

export const payloadDigest = (payload: Buffer) => createHash("sha256").update(payload).digest("hex");

export function decodeCanonicalBase64(value: string, max: number): Buffer | undefined {
  if (value.length > Math.ceil(max / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value)) {
    return undefined;
  }
  const decoded = Buffer.from(value, "base64");
  return decoded.length <= max && decoded.toString("base64") === value ? decoded : undefined;
}

export function parseSupervisorRequest(raw: Buffer): { request: SupervisorRequest; payload: Buffer } | undefined {
  if (raw.length > supervisorLimits.frame) return undefined;
  try {
    const request = SupervisorRequest.parse(JSON.parse(raw.toString("utf8")) as unknown);
    const payload = decodeCanonicalBase64(request.payload, supervisorLimits.payload);
    return payload && payloadDigest(payload) === request.digest ? { request, payload } : undefined;
  } catch { return undefined; }
}

/** A launch has exactly one settlement attempt, including malformed or late frames. */
export class LaunchBinding {
  private settled = false;
  private readonly lease: string;
  private readonly digest: string;
  private readonly claimDigest: string;
  private readonly v8: string;

  constructor(lease: string, digest: string, claimDigest: string, v8: string) {
    this.lease = lease;
    this.digest = digest;
    this.claimDigest = claimDigest;
    this.v8 = v8;
  }

  consume(raw: Buffer): SupervisorFrame | undefined {
    if (this.settled) return undefined;
    this.settled = true;
    if (raw.length > supervisorLimits.frame) return undefined;
    try {
      const frame = SupervisorFrame.parse(JSON.parse(raw.toString("utf8")) as unknown);
      if (frame.lease !== this.lease || frame.digest !== this.digest || frame.claim_digest !== this.claimDigest ||
          frame.attestation.v8 !== this.v8) return undefined;
      if (frame.outcome.kind === "exit" &&
          (!decodeCanonicalBase64(frame.outcome.stdout, supervisorLimits.payload) ||
           !decodeCanonicalBase64(frame.outcome.stderr, supervisorLimits.diagnostic))) return undefined;
      return frame;
    } catch { return undefined; }
  }
}
