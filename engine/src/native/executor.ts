import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { DirectiveBundle, canonicalDigest } from "../contracts.ts";
import { createFixtureExecutor, executeFixtureOverlay, fixtureImage } from "../fixture/synthetic-world.ts";
import { ResolverSnapshot } from "../policy/resolver-contracts.ts";
import type { Result } from "../ports.ts";
import { TurnImage, failure, limits, ok } from "../turn/contracts.ts";
import type { Access, TurnExecutor } from "../turn/contracts.ts";
import { heidiStory, isNativeStory, nativeIdentity, nativePayload, nativeStory, priorBorgBrainAdapter, priorGlkAdapter, priorOverlapAdapter, priorFixtureAdapter, priorInspectionAdapter, priorRelocationAdapter, priorSupervisorAdapter, priorPrivateBetaAdapter, priorWorkerTransportAdapter, startupRecord, validateCheckpoint } from "./checkpoint.ts";
import type { NativeInput } from "./checkpoint.ts";
import type { DockerWorkerSupervisor } from "./supervisor-docker.ts";
import type { NativeRelocation } from "./relocation-contract.ts";
import { nativeInventoryConsistent, observeRelocation, projectRelocation, relocationCoverage } from "./relocation.ts";
import { genericCovered, genericIdentity, genericProfile, genericView, isGenericNative, observeGeneric, validateGenericCheckpoint } from "./generic.ts";
import { coveredInput, nativeEntities, nativeProjection, nativeView, observeNative } from "./profiles.ts";

const response = z.strictObject({
  identity: ResolverSnapshot.shape.native.unwrap().shape.identity,
  checkpoint: z.json(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  undo_depth: z.int().nonnegative(), opening: startupRecord.optional(),
});
type Response = z.infer<typeof response>;
type Request = { kind: "bootstrap" } | { kind: "verify"; checkpoint: Response["checkpoint"] } |
  { kind: "execute"; checkpoint: Response["checkpoint"]; input: NativeInput } |
  { kind: "relocate"; checkpoint: Response["checkpoint"]; operation: NativeRelocation };
const aborted = () => failure("ABORTED", "The native candidate did not complete within its worker bounds.", "same_request");
const unsupported = () => failure("CAPABILITY_MISSING", "The pinned native checkpoint or transition could not be verified.");
const invalid = () => failure("VALIDATION_FAILED", "Invalid native fixture image.");
const storyDigest = (story?: Buffer) => story === undefined ? nativeStory : createHash("sha256").update(story).digest("hex");

const workerReadPaths = ["../", "../../node_modules", "../../package.json",
  "../../../experiments/vm-checkpoint", "../../../experiments/vm-io", "../../../tests/fixtures/zmachine/fixture.z5"];
export const nativeWorkerOptions = Object.freeze(["--max-old-space-size=128", "--permission",
  ...workerReadPaths.map((path) => "--allow-fs-read=" + fileURLToPath(new URL(path, import.meta.url)))]);
const workerDiagnosticBytes = 16_384;
let supervisor: DockerWorkerSupervisor | undefined;
let supervisionSelected = false;

/** Select once before opening the listener. Failure never falls back to direct children. */
export async function enableNativeWorkerSupervision(journalPath: string, privateZ5Beta = false): Promise<void> {
  if (supervisionSelected) throw new Error("Native worker supervision is already selected.");
  supervisionSelected = true;
  const { DockerWorkerSupervisor } = await import("./supervisor-docker.ts");
  supervisor = await DockerWorkerSupervisor.start(journalPath, privateZ5Beta);
}

function worker(request: Request, signal: AbortSignal, claimDigest: string, story?: Buffer, generic = false): Promise<Result<Response>> {
  const input = JSON.stringify({ request, story: story?.toString("base64"), ...(generic ? { profile: genericProfile } : {}) });
  if (signal.aborted || Buffer.byteLength(input) > limits.checkpoint_bytes) return Promise.resolve(aborted());
  const parse = (bytes: Buffer): Result<Response> => {
    try {
      const parsed = response.parse(JSON.parse(bytes.toString("utf8")) as unknown);
      return canonicalDigest(parsed.identity) === canonicalDigest((generic ? genericIdentity : nativeIdentity)(storyDigest(story))) ? ok(parsed) : unsupported();
    } catch { return invalid(); }
  };
  if (generic && !story) return Promise.resolve(invalid());
  const rejected = (diagnostic: string) => {
    if (!generic) return unsupported();
    const messages: Record<string, string> = {
      E_STORY: "The uploaded Z5 is malformed or incompatible.",
      E_INPUT: "The input does not match the current Z5 prompt.",
      E_TIMED_INPUT: "This story requires timed input at this point.",
      E_OPENING: "The story could not start at a supported text prompt.",
      E_OUTPUT: "The story output or checkpoint exceeds the beta limits.",
      E_WINDOW_TOPOLOGY: "This story changed to an unsupported window layout.",
      E_RECAPTURE: "The story reached a state the beta cannot safely resume.",
      E_BOUNDARY: "The beta cannot safely checkpoint the next input prompt.",
      E_VM_BEHAVIOR: "The story requested behavior this beta cannot safely continue.",
      E_GAME_FILE: "This story requested a game-managed save or restore. Use the adventure page and the plugin’s Save action.",
      E_UNDO: "This story requested VM undo. Load an earlier save from the adventure page.",
      E_RESTART: "Story-managed restart is unavailable. Load an earlier save or upload a fresh copy." ,
    };
    return failure("CAPABILITY_MISSING", messages[diagnostic.trim()] ?? "The beta could not verify a recoverable Z5 input boundary.");
  };
  if (supervisionSelected) {
    if (!supervisor) return Promise.resolve(aborted());
    return supervisor.execute(Buffer.from(input), claimDigest, signal).then((result) => {
      if (signal.aborted || result.kind !== "complete") return aborted();
      if (result.code !== 0 || result.diagnostics.length) return rejected(result.diagnostics.toString("utf8"));
      return parse(result.output);
    }).catch(() => aborted());
  }
  const script = new URL("worker" + extname(fileURLToPath(import.meta.url)), import.meta.url);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...nativeWorkerOptions, fileURLToPath(script)], {
      stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: {},
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let diagnosticBytes = 0;
    const diagnostics: Buffer[] = [];
    let failed = false;
    const stop = () => { failed = true; child.kill(); };
    signal.addEventListener("abort", stop, { once: true });
    child.on("error", stop);
    child.stdin.on("error", stop);
    child.stdout.on("error", stop);
    child.stderr.on("error", stop);
    child.stdout.on("data", (chunk: Buffer) => {
      if (failed) return;
      bytes += chunk.length;
      if (bytes > limits.checkpoint_bytes) stop();
      else chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      failed = true;
      if (diagnosticBytes > workerDiagnosticBytes) return;
      diagnosticBytes += chunk.length;
      if (generic && diagnosticBytes <= workerDiagnosticBytes) diagnostics.push(chunk);
      if (diagnosticBytes > workerDiagnosticBytes) stop();
    });
    child.on("close", (code) => {
      signal.removeEventListener("abort", stop);
      if (signal.aborted || code === null || bytes > limits.checkpoint_bytes || diagnosticBytes > workerDiagnosticBytes) {
        resolve(aborted());
        return;
      }
      if (failed || code !== 0) { resolve(rejected(Buffer.concat(diagnostics).toString("utf8"))); return; }
      resolve(parse(Buffer.concat(chunks)));
    });
    child.stdin.end(input);
  });
}

async function verified(request: Request, signal: AbortSignal, scope: string, story?: Buffer, generic = false): Promise<Result<Response>> {
  const staged = await worker(request, signal, canonicalDigest({ scope, stage: request.kind }), story, generic);
  if (!staged.ok) return staged;
  const recovered = await worker({ kind: "verify", checkpoint: staged.value.checkpoint }, signal,
    canonicalDigest({ scope, stage: "verify" }), story, generic);
  if (!recovered.ok) return recovered;
  if (staged.value.fingerprint !== recovered.value.fingerprint ||
      recovered.value.undo_depth > staged.value.undo_depth ||
      canonicalDigest(staged.value.checkpoint) !== canonicalDigest(recovered.value.checkpoint)) return unsupported();
  return staged;
}

export async function openNativeFixture(owner: Access["owner_id"], story?: Buffer, generic = false): Promise<Result<TurnImage>> {
  const scope = canonicalDigest({ owner, operation: "bootstrap", nonce: randomUUID() });
  const staged = await verified({ kind: "bootstrap" }, AbortSignal.timeout(limits.turn_ms), scope, story, generic);
  if (!staged.ok) return staged;
  const opening = staged.value.opening;
  if (!opening) return invalid();
  const { checkpoint } = staged.value;
  const digest = staged.value.identity.story_sha256;
  const view = generic ? genericView(checkpoint) : nativeView(digest, checkpoint);
  const base = fixtureImage(owner);
  const { history, applicability } = base.snapshot;
  const policy = DirectiveBundle.parse({ ...base.snapshot.policy, story_sha256: digest,
    sources: [{ id: "fixture-bootstrap", origin: "initial", text: generic ? "Private Original Z5." : digest === heidiStory ? "Pinned Heidi opening." : "Pinned Z5 fixture seeded setup." }] });
  const entities = generic ? [] : [...base.snapshot.entities.filter(({ origin }) => origin === "remix"), ...nativeEntities(digest, checkpoint)];
  const native = { checkpoint, opening };
  const payload_sha256 = canonicalDigest(native);
  return ok(TurnImage.parse({
    ...base, native,
    checkpoint: {
      ...base.checkpoint, ...staged.value.identity,
      native_state: { pending_input: view.pending, payload_sha256, payload_ref: "blob:" + payload_sha256 },
      remix_state_ref: "blob:" + canonicalDigest(entities), policy_ref: "blob:" + canonicalDigest({ policy, history, applicability }),
      clocks: { ...base.checkpoint.clocks, native: opening.time_cost },
    },
    snapshot: { ...base.snapshot, story_sha256: digest, policy, entities },
  }));
}

export function nativeContext(image: TurnImage, draft: boolean) {
  const { checkpoint, opening } = nativePayload.parse(image.native);
  return { version: "1.0.0" as const, opening, projection: draft || isGenericNative(image.checkpoint) ? null : nativeProjection(image.checkpoint.story_sha256, checkpoint) };
}

const inputOf = (operation: Parameters<TurnExecutor["project"]>[1]["operations"][number] | undefined): NativeInput | null =>
  operation?.kind === "native.line" ? { kind: "line", text: operation.text } :
    operation?.kind === "native.character" ? { kind: "character", value: operation.value } : null;

function checkpointIdentity({ story_sha256, adapter_build, checkpoint_format }: TurnImage["checkpoint"]) {
  const generic = genericIdentity(story_sha256);
  if (checkpoint_format === generic.checkpoint_format) {
    // Exact compiled adapter used by the owner beta before window streams.
    return adapter_build === priorBorgBrainAdapter || adapter_build === priorGlkAdapter || adapter_build === priorOverlapAdapter
      ? { ...generic, adapter_build } : generic;
  }
  const current = nativeIdentity(story_sha256);
  const compatible = adapter_build === priorRelocationAdapter || adapter_build === priorInspectionAdapter ||
    adapter_build === priorWorkerTransportAdapter || adapter_build === priorSupervisorAdapter ||
    adapter_build === priorPrivateBetaAdapter || adapter_build === priorBorgBrainAdapter ||
    adapter_build === priorGlkAdapter || adapter_build === priorOverlapAdapter ||
    story_sha256 === nativeStory && adapter_build === priorFixtureAdapter;
  return compatible ? { ...current, adapter_build } : current;
}

export function createNativeFixtureExecutor(storyFor: (scope: Access) => Buffer | undefined = () => undefined): TurnExecutor {
  const synthetic = createFixtureExecutor();
  return {
    project(image, proposal) {
      const story = image.checkpoint.story_sha256;
      const generic = isGenericNative(image.checkpoint);
      if (!generic && !isNativeStory(story)) return synthetic.project(image, proposal);
      const operation = proposal.operations[0];
      if (operation?.kind === "native.relocate") {
        if (generic) return unsupported();
        if (proposal.mode !== "EDITOR" || proposal.operations.length !== 1) return unsupported();
        return projectRelocation(image, operation);
      }
      const input = inputOf(operation);
      if (!operation || !input || proposal.operations.length !== 1) return ok(null);
      const pending = image.checkpoint.native_state.pending_input;
      const checkpoint = nativePayload.parse(image.native).checkpoint;
      const effects = generic ? genericCovered(checkpoint, input) : coveredInput(story, checkpoint, input);
      if (!effects.ok) return effects;
      const identity = checkpointIdentity(image.checkpoint);
      const capability = { id: "capability:z5-" + pending.kind, operation: operation.kind, boundary: pending,
        preconditions: [], effects: effects.value, coverage: "supported", evidence: [generic ? "evidence:generic-z5-text" : story === heidiStory ? "evidence:heidi-z5" : "evidence:z5-fixture"], recovery: "checkpoint" };
      return ok(ResolverSnapshot.shape.native.parse({ identity, pending,
        manifest: { version: "1.0.0", ...identity, capabilities: [capability] },
        bindings: [{ capability_id: capability.id, operation_digest: canonicalDigest(operation),
          preconditions: [], suppressed_surfaces: [] }],
      }));
    },
    async execute(image, plan, budget, signal, claim) {
      const story = image.checkpoint.story_sha256;
      const generic = isGenericNative(image.checkpoint);
      if (!generic && !isNativeStory(story)) return synthetic.execute(image, plan, budget, signal);
      const operation = plan.operations[0]?.operation;
      if (operation?.kind === "native.relocate") {
        if (generic) return unsupported();
        const scope = relocationCoverage(image, operation);
        if (!scope.ok) return scope;
        const payload = nativePayload.parse(image.native);
        if (supervisionSelected && !claim) return aborted();
        const launchScope = canonicalDigest({ head: image.snapshot.head, claim: claim ?? null, nonce: randomUUID() });
        const result = await verified({ kind: "relocate", checkpoint: payload.checkpoint, operation }, signal, launchScope, storyFor(image.snapshot.head));
        if (!result.ok) return result;
        const observed = observeRelocation(payload.checkpoint, result.value.checkpoint, operation);
        if (!observed.ok) return observed;
        const entities = generic ? image.snapshot.entities :
        [...image.snapshot.entities.filter(({ origin }) => origin === "remix"), ...nativeEntities(story, result.value.checkpoint)];
        return ok({ ...observed.value, pending: image.checkpoint.native_state.pending_input, entities,
          native: { ...payload, checkpoint: result.value.checkpoint } });
      }
      if (plan.time !== "native") {
        if (generic) return unsupported();
        const entities = image.snapshot.entities;
        const events = executeFixtureOverlay(entities, plan);
        return events.ok ? ok({ native: image.native, pending: image.checkpoint.native_state.pending_input,
          entities, effects: plan.operations.flatMap(({ effects }) => effects), time_cost: 0, outcome: "success",
          output: [], facts: [], events: events.value }) : events;
      }
      const input = inputOf(plan.operations[0]?.operation);
      if (!input || plan.operations.length !== 1) return unsupported();
      const payload = nativePayload.parse(image.native);
      if (supervisionSelected && !claim) return aborted();
      const scope = canonicalDigest({ head: image.snapshot.head, claim: claim ?? null, nonce: randomUUID() });
      const result = await verified({ kind: "execute", checkpoint: payload.checkpoint, input }, signal, scope, storyFor(image.snapshot.head), generic);
      if (!result.ok) return result;
      const after = generic ? genericView(result.value.checkpoint) : nativeView(story, result.value.checkpoint);
      const observed = generic ? observeGeneric(payload.checkpoint, result.value.checkpoint, input.kind) :
        observeNative(story, payload.checkpoint, result.value.checkpoint, input);
      if (!observed.ok) return observed;
      const entities = generic ? image.snapshot.entities :
        [...image.snapshot.entities.filter(({ origin }) => origin === "remix"), ...nativeEntities(story, result.value.checkpoint)];
      return ok({ ...observed.value, pending: after.pending, entities, facts: [],
        native: { ...payload, checkpoint: result.value.checkpoint } });
    },
    verifyNative(image, execution, plan) {
      const story = image.checkpoint.story_sha256;
      const generic = isGenericNative(image.checkpoint);
      if (!generic && !isNativeStory(story)) return synthetic.verifyNative(image, execution, plan);
      const operation = plan.operations[0]?.operation;
      const old = nativePayload.parse(image.native);
      const next = nativePayload.parse(execution.native);
      const after = generic ? genericView(next.checkpoint) : nativeView(story, next.checkpoint);
      if (operation?.kind === "native.relocate") {
        if (generic) return unsupported();
        const scope = relocationCoverage(image, operation);
        if (!scope.ok) return scope;
        const observed = observeRelocation(old.checkpoint, next.checkpoint, operation);
        if (!observed.ok) return observed;
        const { output, effects, events, facts, time_cost, outcome } = execution;
        return canonicalDigest({ output: [...output], effects: [...effects], events: [...events], facts: [...facts], time_cost, outcome }) ===
          canonicalDigest(observed.value) && canonicalDigest(execution.pending) === canonicalDigest(after.pending) &&
          canonicalDigest(old.opening) === canonicalDigest(next.opening) ? ok(undefined) : invalid();
      }
      const input = inputOf(operation);
      if (!input) return invalid();
      const observed = generic ? observeGeneric(old.checkpoint, next.checkpoint, input.kind) : observeNative(story, old.checkpoint, next.checkpoint, input);
      if (!observed.ok) return observed;
      const { output, effects, events, time_cost, outcome } = execution;
      return canonicalDigest({ output: [...output], effects: [...effects], events: [...events], time_cost, outcome }) === canonicalDigest(observed.value) &&
        canonicalDigest(execution.pending) === canonicalDigest(after.pending) &&
        canonicalDigest(old.opening) === canonicalDigest(next.opening) && execution.facts.length === 0 ? ok(undefined) : invalid();
    },
    async recreateNative(image, signal, uploadedStory, claim) {
      const payload = nativePayload.safeParse(image.native);
      const generic = isGenericNative(image.checkpoint);
      if (!payload.success || !generic && !isNativeStory(image.checkpoint.story_sha256)) return invalid();
      const scope = canonicalDigest({ head: image.snapshot.head, operation: "recreate", claim: claim ?? null, nonce: randomUUID() });
      const recovered = await worker({ kind: "verify", checkpoint: payload.data.checkpoint }, signal, scope, uploadedStory ?? storyFor(image.snapshot.head), generic);
      if (!recovered.ok) return recovered;
      return canonicalDigest(recovered.value.checkpoint) === canonicalDigest(payload.data.checkpoint)
        ? ok(undefined) : invalid();
    },
    verifyRestore(image) {
      const story = image.checkpoint.story_sha256;
      const generic = isGenericNative(image.checkpoint);
      if (!generic && !isNativeStory(story)) return synthetic.verifyRestore(image);
      // This synchronous hook checks persisted data. The two fresh workers
      // qualify execution and recapture before the service can publish it.
      try {
        const { checkpoint, snapshot } = image;
        const identity = checkpointIdentity(checkpoint);
        const payload = nativePayload.parse(image.native);
        if (generic) {
          const bytes = storyFor(snapshot.head);
          if (!bytes || storyDigest(bytes) !== story || !("generic" in payload.opening)) return invalid();
          validateGenericCheckpoint(payload.checkpoint, bytes);
          const view = genericView(payload.checkpoint);
          return Object.entries(identity).every(([key, value]) => checkpoint[key as keyof typeof identity] === value) &&
            view.pending.kind === checkpoint.native_state.pending_input.kind && snapshot.entities.length === 0 &&
            !checkpoint.bridge && !snapshot.world && checkpoint.clocks.native === 0 ? ok(undefined) : invalid();
        }
        validateCheckpoint(payload.checkpoint, story);
        const view = nativeView(story, payload.checkpoint);
        return Object.entries(identity).every(([key, value]) => checkpoint[key as keyof typeof identity] === value) &&
          (story !== nativeStory || nativeInventoryConsistent(payload.checkpoint)) &&
          view.startup === payload.opening.startup_counter && view.output.startsWith(payload.opening.output.join("")) &&
          view.turns === checkpoint.clocks.native && view.pending.kind === checkpoint.native_state.pending_input.kind &&
          canonicalDigest(nativeEntities(story, payload.checkpoint)) === canonicalDigest(snapshot.entities.filter(({ origin }) => origin === "native"))
          ? ok(undefined) : invalid();
      } catch { return invalid(); }
    },
  };
}
