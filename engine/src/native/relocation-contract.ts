import { z } from "zod";
import type { Json } from "../contracts.ts";

const objectId = z.string().regex(/^native:[0-9a-f]{64}:[1-9][0-9]{0,4}$/u);
export const NativeRelocation = z.strictObject({
  kind: z.literal("native.relocate"), item_id: objectId, destination_id: objectId,
});
export type NativeRelocation = z.infer<typeof NativeRelocation>;
export const NativeRelocationEvent = NativeRelocation.omit({ kind: true, destination_id: true }).extend({
  kind: z.literal("native_relocation"), from_id: objectId, to_id: objectId,
});
export function hasRelocationEvent(events: readonly Json[]) {
  return events.some((event) => event !== null && typeof event === "object" &&
    !Array.isArray(event) && event.kind === "native_relocation");
}
export const relocationCapability = "capability:seeded-z5-brass-key-relocation";
