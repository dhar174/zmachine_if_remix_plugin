import { canonicalJson } from "../contracts.ts";
import type { Json } from "../contracts.ts";
import type { DurableReceipt, TurnImage } from "../turn/contracts.ts";
import { checkpointView, heidiStory, isNativeStory, nativePayload } from "./checkpoint.ts";
import type { NativeInput } from "./checkpoint.ts";
import { nativeEffects, observe, observeFixtureReceipt, projectEntities, publicProjection, resolveInput } from "./fixture-rules.ts";
import { heidiEffects, heidiEntities, heidiProjection, heidiView, observeHeidi, observeHeidiReceipt } from "./heidi-rules.ts";

export const nativeView = (story: string, checkpoint: Json) =>
  story === heidiStory ? heidiView(checkpoint) : checkpointView(checkpoint);
export const nativeProjection = (story: string, checkpoint: Json) =>
  story === heidiStory ? heidiProjection(heidiView(checkpoint)) : publicProjection(checkpointView(checkpoint));
export const nativeEntities = (story: string, checkpoint: Json) =>
  story === heidiStory ? heidiEntities(heidiView(checkpoint)) : projectEntities(checkpointView(checkpoint));
export const coveredInput = (story: string, checkpoint: Json, input: NativeInput) =>
  story === heidiStory ? heidiEffects(heidiView(checkpoint), input) : nativeEffects(checkpointView(checkpoint), input);
export const interpreterInput = (story: string, input: NativeInput) => story === heidiStory ? input : resolveInput(input);
export const observeNative = (story: string, before: Json, after: Json, input: NativeInput) =>
  story === heidiStory ? observeHeidi(heidiView(before), heidiView(after), input)
    : observe(checkpointView(before), checkpointView(after), input);

/** The committed native checkpoints retain the original transcript and the state needed by the profile observer. */
export function nativeReceiptMatches(previous: TurnImage | undefined, image: TurnImage,
  receipt: DurableReceipt["receipt"], events: readonly Json[]): boolean {
  const current = image.checkpoint;
  const story = current.story_sha256;
  if (!isNativeStory(story)) return true;
  const nonNativeResult = receipt.native_output.length === 0 && receipt.in_fiction_result === "success";
  if (!previous) return nonNativeResult && receipt.time_cost === 0;
  const old = previous.checkpoint;
  if (old.story_sha256 !== story) return false;
  const nativeElapsed = current.clocks.native - old.clocks.native;
  if (old.native_state.payload_sha256 === current.native_state.payload_sha256) {
    return nativeElapsed === 0 && nonNativeResult;
  }
  const before = nativePayload.safeParse(previous.native);
  const after = nativePayload.safeParse(image.native);
  if (!before.success || !after.success || canonicalJson(before.data.opening) !== canonicalJson(after.data.opening)) return false;
  try {
    const observed = story === heidiStory
      ? observeHeidiReceipt(heidiView(before.data.checkpoint), heidiView(after.data.checkpoint))
      : observeFixtureReceipt(checkpointView(before.data.checkpoint), checkpointView(after.data.checkpoint));
    return observed !== undefined && nativeElapsed === observed.time_cost && receipt.time_cost === observed.time_cost &&
      receipt.in_fiction_result === observed.outcome && canonicalJson(receipt.native_output) === canonicalJson(observed.output) &&
      canonicalJson([...events]) === canonicalJson(observed.events);
  } catch { return false; }
}
