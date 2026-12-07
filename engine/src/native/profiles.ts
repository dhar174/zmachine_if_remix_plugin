import { canonicalJson } from "../contracts.ts";
import type { Json } from "../contracts.ts";
import { failure } from "../turn/contracts.ts";
import type { DurableReceipt, TurnImage } from "../turn/contracts.ts";
import { checkpointView, heidiStory, isNativeStory, nativePayload, nativeStory } from "./checkpoint.ts";
import type { NativeInput } from "./checkpoint.ts";
import { nativeEffects, observe, observeFixtureReceipt, projectEntities, publicProjection, resolveInput } from "./fixture-rules.ts";
import { hasRelocationEvent, NativeRelocationEvent, relocationCapability } from "./relocation-contract.ts";
import { nativeInventoryTransitionConsistent, observeRelocation, relocationCoverage } from "./relocation.ts";
import { genericView, isGenericNative, observeGeneric } from "./generic.ts";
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
export function observeNative(story: string, before: Json, after: Json, input: NativeInput) {
  if (story === heidiStory) return observeHeidi(heidiView(before), heidiView(after), input);
  const prior = checkpointView(before);
  const current = checkpointView(after);
  if (prior.holder !== current.holder && !nativeInventoryTransitionConsistent(before, after)) {
    return failure("CAPABILITY_MISSING", "The native key and its container memberships do not agree.");
  }
  return observe(prior, current, input);
}

/** The committed native checkpoints retain the original transcript and the state needed by the profile observer. */
export function nativeReceiptMatches(previous: TurnImage | undefined, image: TurnImage,
  record: DurableReceipt, events: readonly Json[]): boolean {
  const { receipt } = record;
  const current = image.checkpoint;
  const story = current.story_sha256;
  const relocationEvent = hasRelocationEvent(events);
  if (isGenericNative(current)) {
    if (!previous || !isGenericNative(previous.checkpoint) || previous.checkpoint.story_sha256 !== story || relocationEvent ||
        receipt.in_fiction_result !== "unresolved" || receipt.time_cost !== 0 || receipt.narration_facts.length !== 0 ||
        receipt.visibility !== "player" || canonicalJson(previous.checkpoint.clocks) !== canonicalJson(current.clocks)) return false;
    try {
      const before = nativePayload.parse(previous.native);
      const after = nativePayload.parse(image.native);
      const input = genericView(after.checkpoint).observation.input;
      if (!input || canonicalJson(before.opening) !== canonicalJson(after.opening)) return false;
      const observed = observeGeneric(before.checkpoint, after.checkpoint, input);
      return observed.ok && canonicalJson([...events]) === canonicalJson(observed.value.events) &&
        canonicalJson(receipt.native_output) === canonicalJson(observed.value.output);
    } catch { return false; }
  }
  if (relocationEvent !== record.capability_ids.includes(relocationCapability)) return false;
  if (!isNativeStory(story)) return !relocationEvent;
  const nonNativeResult = receipt.native_output.length === 0 && receipt.in_fiction_result === "success";
  if (!previous) return !relocationEvent && nonNativeResult && receipt.time_cost === 0;
  const old = previous.checkpoint;
  if (old.story_sha256 !== story) return false;
  const nativeElapsed = current.clocks.native - old.clocks.native;
  if (old.native_state.payload_sha256 === current.native_state.payload_sha256) {
    return !relocationEvent && nativeElapsed === 0 && nonNativeResult;
  }
  const before = nativePayload.safeParse(previous.native);
  const after = nativePayload.safeParse(image.native);
  if (!before.success || !after.success || canonicalJson(before.data.opening) !== canonicalJson(after.data.opening)) return false;
  try {
    const relocation = NativeRelocationEvent.safeParse(events[0]);
    if (relocationEvent) {
      if (story !== nativeStory || !relocation.success) return false;
      const { item_id, to_id } = relocation.data;
      const operation = { kind: "native.relocate" as const, item_id, destination_id: to_id };
      if (old.adapter_build !== current.adapter_build || old.runtime_build !== current.runtime_build ||
          old.checkpoint_format !== current.checkpoint_format || !relocationCoverage(previous, operation, "history").ok) return false;
      const observed = observeRelocation(before.data.checkpoint, after.data.checkpoint, operation);
      return observed.ok && nonNativeResult && receipt.visibility === "owner" && receipt.time_cost === 0 &&
        canonicalJson(old.clocks) === canonicalJson(current.clocks) && canonicalJson(old.bridge ?? null) === canonicalJson(current.bridge ?? null) &&
        old.bridge?.owner !== "remix" && old.policy_ref === current.policy_ref &&
        canonicalJson(receipt.narration_facts) === canonicalJson(observed.value.facts) &&
        canonicalJson([...events]) === canonicalJson(observed.value.events);
    }
    let observed;
    if (story === heidiStory) {
      observed = observeHeidiReceipt(heidiView(before.data.checkpoint), heidiView(after.data.checkpoint));
    } else {
      const prior = checkpointView(before.data.checkpoint);
      const currentView = checkpointView(after.data.checkpoint);
      if (prior.holder !== currentView.holder && !nativeInventoryTransitionConsistent(before.data.checkpoint, after.data.checkpoint)) return false;
      observed = observeFixtureReceipt(prior, currentView);
    }
    return observed !== undefined && nativeElapsed === observed.time_cost && receipt.time_cost === observed.time_cost &&
      receipt.in_fiction_result === observed.outcome && canonicalJson(receipt.native_output) === canonicalJson(observed.output) &&
      canonicalJson([...events]) === canonicalJson(observed.events);
  } catch { return false; }
}
