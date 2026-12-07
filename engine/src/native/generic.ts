import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { PendingInput, canonicalDigest } from "../contracts.ts";
import type { Json } from "../contracts.ts";
import { failure, limits, ok } from "../turn/contracts.ts";
import { capture, fingerprint, nativeIdentity, openStory, restore, send, storyUploadBytes, validateCheckpoint } from "./checkpoint.ts";
import type { NativeInput } from "./checkpoint.ts";

export const genericFormat = "format:ifvms-generic-v1";
export const genericProfile = "generic-z5";
export const isGenericNative = (checkpoint: { checkpoint_format: string }) => checkpoint.checkpoint_format === genericFormat;
export const genericIdentity = (digest: string) => ({ ...nativeIdentity(digest), checkpoint_format: genericFormat });

export function genericAdmission(bytes: Buffer): string | undefined {
  if (bytes.length < 64 || bytes.length > storyUploadBytes || bytes[0] !== 5) return "Choose a raw Z-machine Version 5 story within the 256 KiB upload limit.";
  const word = (offset: number) => bytes.readUInt16BE(offset);
  const end = word(0x1a) * 4;
  const high = word(4), pc = word(6), dictionary = word(8), objects = word(10), globals = word(12), dynamic = word(14);
  const fits = (address: number, length: number, boundary = end) => address >= 64 && address + length <= boundary;
  const malformed = "The Z5 header declares a truncated or invalid memory layout.";
  if (end < 64 || end > bytes.length || dynamic < 64 || dynamic > high || high >= end || pc < 64 || pc >= end ||
      !fits(objects, 126, dynamic) || !fits(globals, 480, dynamic) || !fits(dictionary, 4) || (word(0x18) !== 0 && !fits(word(0x18), 192))) return malformed;
  const separators = bytes[dictionary] ?? 0;
  if (!fits(dictionary, 4 + separators)) return malformed;
  const width = bytes[dictionary + 1 + separators] ?? 0;
  const entries = bytes.readInt16BE(dictionary + 2 + separators);
  if (entries < 0) return "This beta cannot read a Z5 story with an unsorted main dictionary.";
  if (width < 6 || !fits(dictionary, 4 + separators + width * entries)) return malformed;
  const alphabet = word(0x34), extension = word(0x36);
  if ((alphabet && !fits(alphabet, 78)) || (extension && (!fits(extension, 2) || !fits(extension, 2 + 2 * word(extension))))) return malformed;
  if (extension && word(extension) >= 3) {
    const unicode = word(extension + 6);
    if (unicode && (!fits(unicode, 1) || !fits(unicode, 1 + 2 * (bytes[unicode] ?? 0)))) return malformed;
  }
  const checksum = bytes.subarray(64, end).reduce((sum, byte) => (sum + byte) & 0xffff, 0);
  if (checksum !== word(0x1c) || bytes.subarray(end).some((byte) => byte !== 0)) return "The Z5 file length or checksum does not match its header.";
  return undefined;
}

const uint = z.int().min(1).max(0xffffffff);
const genericCheckpoint = z.strictObject({
  vm: z.json(),
  rng: z.strictObject({ startup: uint, current: uint, vm_seed: z.int().min(-0x80000000).max(0x7fffffff) }),
  observation: z.strictObject({
    input: z.enum(["line", "character"]).nullable(),
    text: z.string(),
    status: z.string(),
  }),
});
const boundary = z.object({ boundary: z.object({ kind: z.enum(["line", "char", "halted"]) }),
  payload: z.object({ readData: z.object({ buffer: z.array(z.json()).max(255).optional() }).nullable().optional() }) });

export function genericView(raw: Json) {
  const record = genericCheckpoint.parse(raw);
  const { boundary: { kind }, payload } = boundary.parse(record.vm);
  const maxlen = kind === "line" ? payload.readData?.buffer?.length : undefined;
  return { ...record, maxlen, pending: PendingInput.parse({ kind: kind === "char" ? "character" : kind }) };
}

export function genericCovered(raw: Json, input: NativeInput) {
  const { pending, maxlen } = genericView(raw);
  if (pending.kind !== input.kind) return failure("CAPABILITY_MISSING", "Input does not match the current Z5 prompt.");
  if (input.kind === "line" && ([...input.text].length > (maxlen ?? 0) || /[\u0000-\u001f\u007f]/u.test(input.text))) {
    return failure("VALIDATION_FAILED", "Use one line within the story's current input length.");
  }
  return ok([]);
}

export function observeGeneric(before: Json, after: Json, kind: NativeInput["kind"]) {
  const prior = genericView(before), current = genericView(after);
  if (prior.pending.kind !== kind || current.observation.input !== kind || current.rng.startup !== prior.rng.startup) {
    return failure("VALIDATION_FAILED", "The generic Z5 checkpoint does not match the observed transition.");
  }
  const { text, status } = current.observation;
  return ok({
    output: [text, ...(status ? [status] : [])], effects: [], time_cost: 0, outcome: "unresolved" as const,
    events: [{ kind: "native.observed", input: kind, next: current.pending.kind, checkpoint: canonicalDigest(after) }],
  });
}

type TextWindow = { type: number; text: string };

type GenericVm = {
  xorshift_seed: number;
  jit: Record<string, unknown>;
  dictionaries: Record<string, unknown>;
  init_text(): void;
  io: { currentwin: number };
  upperwin: TextWindow | null;
  mainwin: TextWindow;
  pc: number;
  staticmem: number;
  stop: number;
  run(): void;
  compile(): void;
  ret(value: number): void;
  save_undo(): number;
  restore_undo(): boolean;
  restart(autorestoring?: boolean): void;
  save: (...args: unknown[]) => unknown;
  restore: (...args: unknown[]) => unknown;
};
const reject = (code: string): never => { throw Object.assign(new Error(code), { code }); };
function configure(adapter: ReturnType<typeof openStory>) {
  const { vm, Glk, state } = adapter.__g1bInternals() as unknown as {
    vm: GenericVm;
    Glk: { glk_put_jstring: (text: string) => unknown; glk_set_window: (window: TextWindow | null) => unknown };
    state: { output: string; gridOutput: string; requestLog: unknown[] };
  };
  vm.run = () => {
    vm.stop = 0;
    while (!vm.stop) {
      const pc = vm.pc;
      if (pc < vm.staticmem || typeof vm.jit[pc] !== "function") vm.compile();
      const block = vm.jit[pc] as (machine: GenericVm) => number;
      if (pc < vm.staticmem) delete vm.jit[pc];
      const result = block(vm);
      if (!Number.isNaN(Number(result))) vm.ret(result);
    }
  };
  const initText = vm.init_text.bind(vm);
  vm.init_text = () => {
    initText();
    vm.dictionaries = new Proxy(Object.create(null) as Record<string, unknown>, { set: () => true });
  };
  let limitation: string | undefined;
  let starting = true;
  const unsupported = (code: string) => { limitation = code; return reject(code); };
  vm.save_undo = () => 0xffff;
  vm.restore_undo = () => unsupported("E_UNDO");
  const restart = vm.restart.bind(vm);
  vm.restart = (restoring) => {
    if (!starting) return unsupported("E_RESTART");
    restart(restoring);
  };
  vm.save = () => unsupported("E_GAME_FILE");
  vm.restore = () => unsupported("E_GAME_FILE");
  let main = "";
  let status = "";
  let window: TextWindow | null = null;
  const setWindow = Glk.glk_set_window.bind(Glk);
  Glk.glk_set_window = (selected) => { window = selected; return setWindow(selected); };
  const print = Glk.glk_put_jstring.bind(Glk);
  Glk.glk_put_jstring = (text) => {
    if (window?.type === 4) status += text;
    else main += text;
    if (Buffer.byteLength(main) + Buffer.byteLength(status) > limits.output_bytes) unsupported("E_OUTPUT");
    return print(text);
  };
  return {
    readOutput() {
      const result = { text: main, status };
      main = status = "";
      return result;
    },
    limitation: () => limitation,
    beginPlay() { starting = false; },
    afterRestore() {
      vm.jit = {};
      vm.init_text();
      Glk.glk_set_window(vm.io.currentwin ? vm.upperwin : vm.mainwin);
    },
    boundDisplayHistory() {
      // The turn receipts retain transcript history. The VM only needs the
      // current request and the window state for its next input.
      const tail = (text: string) => text.slice(-8192).replace(/^[\uDC00-\uDFFF]/u, "");
      vm.mainwin.text = state.output = tail(vm.mainwin.text);
      state.gridOutput = vm.upperwin ? (vm.upperwin.text = tail(vm.upperwin.text)) : "";
      state.requestLog = state.requestLog.slice(-2);
    },
  };
}

function underlying(raw: Json, story: Buffer) {
  const record = genericCheckpoint.parse(raw);
  const digest = createHash("sha256").update(story).digest("hex");
  validateCheckpoint(record.vm, digest, story.length);
  return { record, digest };
}
export function validateGenericCheckpoint(raw: Json, story: Buffer) { underlying(raw, story); }

export function runGeneric(story: Buffer, request: { kind: "bootstrap" } | { kind: "verify"; checkpoint: Json } |
    { kind: "execute"; checkpoint: Json; input: NativeInput }) {
  if (genericAdmission(story)) return reject("E_STORY");
  const old = request.kind === "bootstrap" ? undefined : underlying(request.checkpoint, story).record;
  const startup = old?.rng.startup ?? (randomBytes(4).readUInt32LE() || 1);
  let current = startup;
  const originalRandom = Math.random;
  const originalLog = console.log;
  // ifvms reports fatal exceptions to Glk and logs them. Keep the worker
  // protocol clean and return only the approved error code to the caller.
  console.log = () => {};
  Math.random = () => {
    current ^= current << 13;
    current ^= current >>> 17;
    current = (current ^ (current << 5)) >>> 0;
    return current / 0x100000000;
  };
  try {
    let controller: ReturnType<typeof configure> | undefined;
    const createAdapter = (bytes: Buffer) => {
      const adapter = openStory(bytes);
      controller = configure(adapter);
      return adapter;
    };
    const adapter = old ? restore(old.vm, story, createAdapter) : createAdapter(story);
    if (!controller) return reject("E_VM_BEHAVIOR");
    const vm = adapter.__g1bInternals().vm;
    let observation: z.infer<typeof genericCheckpoint>["observation"];
    if (old) {
      controller.readOutput();
      controller.afterRestore();
      current = old.rng.current;
      vm.xorshift_seed = old.rng.vm_seed;
      observation = old.observation;
    } else {
      const first = adapter.start();
      if (!first.status.startsWith("waiting_for_") || first.errors.length || first.unexpectedGlk.length) return reject(controller.limitation() ?? "E_OPENING");
      observation = { input: null, ...controller.readOutput() };
    }
    controller.beginPlay();
    if (request.kind === "execute") {
      if (!old || !genericCovered(request.checkpoint, request.input).ok) return reject("E_INPUT");
      const step = send(adapter, request.input);
      if (!step.status.startsWith("waiting_for_") && step.status !== "halted" || step.errors.length || step.unexpectedGlk.length) return reject(controller.limitation() ?? "E_VM_BEHAVIOR");
      observation = { input: request.input.kind, ...controller.readOutput() };
    }
    if (Buffer.byteLength(observation.text + observation.status) > limits.output_bytes) return reject("E_OUTPUT");
    const digest = createHash("sha256").update(story).digest("hex");
    controller.boundDisplayHistory();
    const vmSeed = vm.xorshift_seed;
    // The shared v2 envelope carries an inert sentinel. The generic envelope
    // carries the real VM seed (including zero) and the host RNG continuation.
    vm.xorshift_seed = 1;
    const state = capture(adapter, digest, story.length);
    vm.xorshift_seed = vmSeed;
    const checkpoint = genericCheckpoint.parse({ vm: state, rng: { startup, current, vm_seed: vmSeed }, observation });
    if (request.kind === "verify" && canonicalDigest(checkpoint) !== canonicalDigest(request.checkpoint)) return reject("E_RECAPTURE");
    const { undoDepth, ...machine } = fingerprint(adapter);
    return { identity: genericIdentity(digest), checkpoint, fingerprint: canonicalDigest(machine), undo_depth: undoDepth,
      ...(request.kind === "bootstrap" ? { opening: { command: null, output: [observation.text, ...(observation.status ? [observation.status] : [])],
        startup_counter: null, time_cost: 0, generic: true } } : {}) };
  } finally {
    Math.random = originalRandom;
    console.log = originalLog;
  }
}
