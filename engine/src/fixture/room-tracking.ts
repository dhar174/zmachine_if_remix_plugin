import { z } from "zod";

export const roomTracking = z.enum(["qualified", "checkpoint_only", "unavailable", "unknown"]);
export type RoomTracking = z.infer<typeof roomTracking>;

export const roomTrackingMessage: Record<RoomTracking, string> = {
  qualified: "Room tracking is qualified for this story and adapter. The engine still checks each VM checkpoint before naming a room.",
  checkpoint_only: "Room tracking is unverified for this story and adapter. Remix edits use checkpoint scope.",
  unavailable: "Generic room tracking is unavailable in this adventure version.",
  unknown: "Room tracking could not be determined for this adventure version.",
};
