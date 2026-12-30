import { z } from "zod";
import { canonicalDigest } from "../contracts.ts";
import type { Json } from "../contracts.ts";
import { nativePayload } from "../native/checkpoint.ts";
import { genericIdentity, genericView } from "../native/generic.ts";
import type { EffectPlan } from "../policy/resolver-contracts.ts";
import type { ExecutionClaim, TurnImage } from "./contracts.ts";
import { extractQuetzalUmem } from "./z5-inspector.ts";

export const parserDiagnosticWord = z.string().regex(/^[A-Za-z]{1,9}$/u);
export const parserDiagnosticResult = z.strictObject({ status: z.literal("DIAGNOSTIC"),
  outcome: z.enum(["parser_rejection", "authored_refusal", "inconclusive"]) });
type Outcome = z.infer<typeof parserDiagnosticResult>["outcome"];

// Inform 6.44, Library 6.12.8, tests/fixtures/zmachine/parser-diagnostic.
// The counters come from ParserError(VERB_PE) and the fixture's authored action.
const fixture = {
  story: "cb1ed1d53ef8f5aa0536119f1df3d6200556d2a0972628a3b89baa5a3b331214",
  dynamicLength: 5099,
  turns: 2644, rejectedVerb: 2932, authoredRefusal: 2934, rememberedCommand: 4304,
};

export function hasParserDiagnostic(checkpoint: TurnImage["checkpoint"]): boolean {
  if (checkpoint.story_sha256 !== fixture.story) return false;
  const identity = genericIdentity(fixture.story);
  return checkpoint.runtime_build === identity.runtime_build && checkpoint.adapter_build === identity.adapter_build &&
    checkpoint.checkpoint_format === identity.checkpoint_format;
}

export function parserDiagnosticPlan(image: TurnImage, word: string, claim: ExecutionClaim): EffectPlan {
  // This plan is used solely to run the existing bounded worker. It is never staged or published.
  const operation = { kind: "native.line" as const, text: word };
  return { version: "1.0.0", head: image.snapshot.head, request_id: claim.identity.request_id,
    proposal_digest: canonicalDigest(operation), route: "native", time: "native", amendment: null,
    operations: [{ operation, effects: [], capability_ids: [] }],
    trace: { rule_ids: [], capability_ids: [], evidence_ids: [], semantic: [] } };
}

const vmShape = z.object({ payload: z.object({ quetzalB64: z.string(), windows: z.json(),
  publishedOutput: z.json(), requestLog: z.json() }).catchall(z.json()), integrity: z.json() }).catchall(z.json());

function readState(native: Json) {
  const { rng, vm, pending, observation } = genericView(nativePayload.parse(native).checkpoint);
  const { payload, ...envelopeFields } = vmShape.parse(vm);
  const { quetzalB64, ...machineFields } = payload;
  const envelope: Record<string, Json> = envelopeFields;
  const machine: Record<string, Json> = machineFields;
  // These fields describe buffered display or its derived checksum, not the
  // continuation. Quetzal memory, frames and PC are compared separately.
  delete envelope.integrity;
  delete machine.windows;
  delete machine.publishedOutput;
  delete machine.requestLog;
  const memory = extractQuetzalUmem(quetzalB64, fixture.dynamicLength);
  const chunks = Buffer.from(quetzalB64, "base64");
  return { memory, chunks, pending, observation, continuation: canonicalDigest({ rng, envelope, machine }) };
}

// Half-open byte ranges from the exact compiler map. Globals describe parser
// bookkeeping; arrays hold the input, tokens and retype/OOPS workspace.
const parserScratch = [
  [2738, 2740], [2744, 2746], [2776, 2780], [2804, 2806], [2850, 2854],
  [2872, 2874], [2876, 2878], [2880, 2882], [2884, 2888], [2890, 2894],
  [fixture.rejectedVerb, fixture.rejectedVerb + 2],
  [4058, 4181], [4304, 4427], [4427, 4492], [4557, 4680],
] as const;

function sameStateOutsideParserScratch(before: Buffer, after: Buffer): boolean {
  let start = 0;
  for (const [from, to] of parserScratch) {
    if (!before.subarray(start, from).equals(after.subarray(start, from))) return false;
    start = to;
  }
  return before.subarray(start).equals(after.subarray(start));
}

function parserStackOnly(before: Buffer, after: Buffer): boolean {
  // The pinned writer emits IFhd, UMem and Stks. Require the same PC, chunk
  // layout and frames, allowing only two parser scratch slots at the read boundary.
  const stackHeader = 12 + 8 + 14 + 8 + fixture.dynamicLength + (fixture.dynamicLength % 2);
  const stackStart = stackHeader + 8;
  if (before.length !== stackStart + 188 || after.length !== before.length ||
      before.toString("ascii", 12, 16) !== "IFhd" || before.readUInt32BE(16) !== 13 ||
      before.toString("ascii", 34, 38) !== "UMem" || before.readUInt32BE(38) !== fixture.dynamicLength ||
      before.toString("ascii", stackHeader, stackHeader + 4) !== "Stks" || before.readUInt32BE(stackHeader + 4) !== 188) return false;
  return before.subarray(0, 42).equals(after.subarray(0, 42)) &&
    before.subarray(stackHeader, stackStart + 136).equals(after.subarray(stackHeader, stackStart + 136)) &&
    before.subarray(stackStart + 140).equals(after.subarray(stackStart + 140));
}

export function classifyParserDiagnostic(beforeNative: Json, afterNative: Json, word: string): Outcome {
  try {
    const before = readState(beforeNative), after = readState(afterNative);
    if (!before.memory || !after.memory || before.pending.kind !== "line" || after.pending.kind !== "line" ||
        after.observation.input !== "line" || before.continuation !== after.continuation) return "inconclusive";
    // Inform resets the live input length at the next prompt. Its saved command
    // must contain the actual word, including after a replay or retype.
    const { memory: priorMemory } = before, { memory } = after;
    const inputSize = memory.readUInt8(fixture.rememberedCommand + 1);
    const inputStart = fixture.rememberedCommand + 2;
    if (inputSize !== word.length || memory.toString("ascii", inputStart, inputStart + inputSize).toLowerCase() !== word.toLowerCase()) {
      return "inconclusive";
    }
    const changed = (address: number, amount: number) =>
      memory.readUInt16BE(address) === ((priorMemory.readUInt16BE(address) + amount) & 0xffff);
    if (changed(fixture.rejectedVerb, 0) && changed(fixture.authoredRefusal, 1) && changed(fixture.turns, 1)) return "authored_refusal";
    if (changed(fixture.rejectedVerb, 1) && changed(fixture.authoredRefusal, 0) && changed(fixture.turns, 0) &&
        sameStateOutsideParserScratch(before.memory, after.memory) && parserStackOnly(before.chunks, after.chunks)) {
      return "parser_rejection";
    }
    return "inconclusive";
  } catch {
    return "inconclusive";
  }
}
