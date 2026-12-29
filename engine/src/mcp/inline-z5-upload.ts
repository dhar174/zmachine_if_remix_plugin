import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { digest, sessionRef } from "../fixture/session-contracts.ts";
import { roomTracking } from "../fixture/room-tracking.ts";
import { storyUploadBytes } from "../native/checkpoint.ts";
import { failure, ok } from "../turn/contracts.ts";
import type { TurnService } from "../turn/service.ts";

// ChatGPT can cache resource HTML across calls even after a tool refresh.
export const pickerResourceUri = (html: string) =>
  "ui://zmachine/z5-picker-" + createHash("sha256").update(html).digest("hex") + ".html";
export const chunkBytes = 48 * 1024;
const lifetime = 5 * 60 * 1000;
const maxPending = 4;
const choice = z.enum(["original", "edit"]);
const identity = z.strictObject({ upload_id: z.uuid(), choice, sha256: digest });
const capability = z.string().regex(/^[a-f0-9]{64}$/u);
export const uploadStatusInput = identity;
export const uploadFinishInput = identity.extend({ capability });
export const uploadCancelInput = identity.pick({ upload_id: true }).extend({ capability });
export const uploadChunkInput = uploadFinishInput.extend({
  size: z.int().min(64).max(storyUploadBytes),
  offset: z.int().min(0).max(storyUploadBytes - 1),
  data: z.string().min(4).max(4 * Math.ceil(chunkBytes / 3)),
});
export const uploadComplete = z.strictObject({ status: z.literal("ADVENTURE_OPEN"), adventure: sessionRef, choice, room_tracking: roomTracking });
export const uploadProgress = z.strictObject({ status: z.literal("UPLOAD_PROGRESS"), next_offset: z.int() });

type Owner = Parameters<TurnService["uploadBeta"]>[0];
type Identity = z.infer<typeof identity>;
type Pending = Identity & { size: number; buffer: Buffer; received: number; finishing: boolean };
type Picker = { token: Buffer; expires: number; entry?: Pending; finished?: Identity };
type Service = Pick<TurnService, "uploadBeta" | "recoverBetaUpload">;
const unavailable = () => failure("VALIDATION_FAILED", "This upload is unavailable. Open the picker and select the story again.");
const conflict = () => ({ ok: false as const, error: {
  status: "VALIDATION_FAILED" as const, subtype: "IDEMPOTENCY_CONFLICT" as const,
  message: "This upload already identifies different data.", retry: "none" as const,
} });
const retry = (message: string) => failure("ABORTED", message, "same_request");

export function inlineZ5Upload(service: Service, clock = Date.now) {
  const pickers = new Map<Owner, Picker>();
  const completed = (args: Identity, value: { original: unknown; modified: unknown; room_tracking: z.infer<typeof roomTracking> }) =>
    ok({ status: "ADVENTURE_OPEN" as const, adventure: sessionRef.parse(args.choice === "edit" ? value.modified : value.original),
      choice: args.choice, room_tracking: value.room_tracking });
  function active(owner: Owner, token: string) {
    const picker = pickers.get(owner);
    const presented = Buffer.from(token, "hex");
    return picker && picker.expires > clock() && presented.length === picker.token.length &&
      timingSafeEqual(picker.token, presented) ? picker : undefined;
  }
  function sweep() {
    const now = clock();
    for (const [owner, picker] of pickers) {
      if (!picker.entry?.finishing && picker.expires <= now) pickers.delete(owner);
    }
  }
  const matches = (entry: Identity, args: Identity) => entry.upload_id === args.upload_id &&
    entry.choice === args.choice && entry.sha256 === args.sha256;

  function recover(owner: Owner, args: Identity) {
    const result = service.recoverBetaUpload(owner, args.upload_id, args.choice, args.sha256);
    return result.ok ? completed(args, result.value) : result;
  }

  return {
    sweep,
    issue(owner: Owner) {
      sweep();
      const prior = pickers.get(owner);
      if (prior?.entry?.finishing) return;
      if (!prior && pickers.size >= maxPending) {
        // Completed references remain recoverable from the durable upload record.
        // Prefer a new active transfer to a cached finish retry.
        const completedOwner = [...pickers].find(([, picker]) => picker.finished)?.[0];
        if (!completedOwner) return;
        pickers.delete(completedOwner);
      }
      // A new card replaces abandoned staging and invalidates the previous card's capability.
      const token = randomBytes(32);
      pickers.set(owner, { token, expires: clock() + lifetime });
      return token.toString("hex");
    },
    append(owner: Owner, args: z.infer<typeof uploadChunkInput>) {
      const picker = active(owner, args.capability);
      if (!picker || picker.finished) return unavailable();
      const bytes = Buffer.from(args.data, "base64");
      if (!bytes.length || bytes.length > chunkBytes || bytes.toString("base64") !== args.data ||
          args.offset + bytes.length > args.size) return failure("VALIDATION_FAILED", "Invalid file segment.");
      let entry = picker.entry;
      if (!entry) {
        if (args.offset !== 0) return unavailable();
        entry = { upload_id: args.upload_id, choice: args.choice, sha256: args.sha256, size: args.size,
          buffer: Buffer.alloc(args.size), received: 0, finishing: false };
        picker.entry = entry;
      }
      if (!matches(entry, args) || entry.size !== args.size) return conflict();
      if (args.offset < entry.received) {
        if (args.offset + bytes.length > entry.received || !entry.buffer.subarray(args.offset, args.offset + bytes.length).equals(bytes)) {
          return conflict();
        }
      } else {
        if (args.offset !== entry.received || entry.finishing) return failure("VALIDATION_FAILED", "File segments arrived out of order.");
        bytes.copy(entry.buffer, args.offset);
        entry.received += bytes.length;
      }
      return ok({ status: "UPLOAD_PROGRESS" as const, next_offset: entry.received });
    },
    async finish(owner: Owner, args: z.infer<typeof uploadFinishInput>) {
      const picker = active(owner, args.capability);
      if (!picker) return unavailable();
      if (picker.finished) return matches(picker.finished, args) ? recover(owner, args) : conflict();
      const entry = picker.entry;
      if (!entry) return unavailable();
      if (!matches(entry, args)) return conflict();
      if (entry.finishing) return retry("The adventure is opening. Check upload status before retrying.");
      if (entry.received !== entry.size) return failure("VALIDATION_FAILED", "The file is incomplete.");
      if (createHash("sha256").update(entry.buffer).digest("hex") !== entry.sha256) {
        pickers.delete(owner);
        return failure("VALIDATION_FAILED", "The file changed during upload. Select it again.");
      }
      entry.finishing = true;
      let retryable = false;
      try {
        const result = await service.uploadBeta(owner, entry.upload_id, entry.choice, entry.buffer);
        if (!result.ok) {
          retryable = result.error.retry === "same_request";
          return result;
        }
        picker.finished = { upload_id: args.upload_id, choice: args.choice, sha256: args.sha256 };
        return completed(args, result.value);
      } finally {
        if (retryable && picker.expires > clock()) {
          entry.finishing = false;
        } else {
          delete picker.entry;
          if (!picker.finished) pickers.delete(owner);
        }
      }
    },
    cancel(owner: Owner, args: z.infer<typeof uploadCancelInput>) {
      const picker = active(owner, args.capability);
      if (!picker || picker.finished) return unavailable();
      const entry = picker.entry;
      if (entry && entry.upload_id !== args.upload_id) return conflict();
      if (entry?.finishing) return retry("The adventure is opening. Check upload status.");
      pickers.delete(owner);
      return ok({ status: "UPLOAD_CANCELLED" as const });
    },
    status(owner: Owner, args: Identity) {
      sweep();
      const entry = pickers.get(owner)?.entry;
      if (entry && matches(entry, args)) {
        return entry.finishing ? retry("The adventure is opening. Check upload status shortly.") :
          ok({ status: "UPLOAD_PROGRESS" as const, next_offset: entry.received });
      }
      return recover(owner, args);
    },
  };
}
