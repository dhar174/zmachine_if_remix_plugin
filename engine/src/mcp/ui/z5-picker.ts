import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { z } from "zod";
import { roomTracking, roomTrackingMessage } from "../../fixture/room-tracking.ts";

const version = "1.0.0";
const maxBytes = 256 * 1024;
const chunkBytes = 48 * 1024;
const mode = z.enum(["original", "edit"]);
const openedResult = z.object({ status: z.literal("ADVENTURE_OPEN"), choice: mode,
  adventure: z.object({ session_id: z.string(), branch_id: z.string() }), room_tracking: roomTracking.optional() });
const progressResult = z.object({ status: z.literal("UPLOAD_PROGRESS"), next_offset: z.int().min(0).max(maxBytes) });
const uploadState = z.discriminatedUnion("status", [openedResult, progressResult]);
const launchResult = z.object({ version: z.literal(version), result: z.object({
  status: z.literal("PICKER_OPEN"), browser_url: z.url(),
}) });
const openingResult = z.object({ status: z.literal("CONTEXT"), context: z.object({ native_latest: z.array(z.string()) }) });
const failureResult = z.object({ message: z.string().max(512), retry: z.enum(["none", "same_request", "refresh"]) });
class PickerError extends Error {
  constructor(message: string, readonly terminal = false) {
    super(message);
  }
}

function element<T extends HTMLElement>(id: string, kind: { new (): T }) {
  const target = document.getElementById(id);
  if (!(target instanceof kind)) throw new Error("The picker could not be displayed.");
  return target;
}

const form = element("picker", HTMLFormElement);
const selection = element("selection", HTMLFieldSetElement);
const story = element("story", HTMLInputElement);
const upload = element("upload", HTMLButtonElement);
const cancel = element("cancel", HTMLButtonElement);
const check = element("check", HTMLButtonElement);
const continueButton = element("continue", HTMLButtonElement);
const fallback = element("fallback", HTMLButtonElement);
const status = element("status", HTMLParagraphElement);
const opening = element("opening", HTMLPreElement);

const app = new App({ name: "Private Z5 picker", version });
type Transfer = { upload_id: string; choice: z.infer<typeof mode>; sha256: string };
let capability = "";
let browserUrl = "";
let transfer: Transfer | undefined;
let finishAttempted = false;
let opened: z.infer<typeof openedResult> | undefined;
let busy = false;
let cancelRequested = false;

function base64(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 4096) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 4096));
  }
  return btoa(binary);
}

function payloadOf(response: { structuredContent?: unknown; content?: ReadonlyArray<{ type: string; text?: string }> }): unknown {
  if (response.structuredContent !== undefined) return response.structuredContent;
  const text = response.content?.find((item) => item.type === "text" && typeof item.text === "string")?.text;
  if (typeof text !== "string") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

async function call(name: string, args: Record<string, string | number>) {
  const response = await app.callServerTool({ name, arguments: { version, ...args } });
  const envelope = z.object({ version: z.literal(version), result: z.unknown() }).parse(payloadOf(response));
  if (response.isError) {
    const error = failureResult.safeParse(envelope.result);
    if (error.success) throw new PickerError(error.data.message, error.data.retry !== "same_request");
    throw new PickerError("The private engine could not complete the upload.");
  }
  return envelope.result;
}

function showOpenedStatus(message: string) {
  status.textContent = `${message} ${roomTrackingMessage[opened?.room_tracking ?? "unknown"]}`;
}

async function enterChat() {
  if (!opened) return;
  continueButton.disabled = true;
  try {
    const { session_id, branch_id } = opened.adventure;
    const requestedView = opened.choice === "edit"
      ? "Show my Edit draft." : "Show the opening of my Play Original story without taking a turn.";
    const prompt = `Use get_turn_context v${version} for ${session_id} and ${branch_id}. ${requestedView}`;
    // A submitted user message reliably carries the private reference on ChatGPT.
    const draft = app.getHostCapabilities()?.experimental?.["openai/message"] !== undefined;
    const sent = await app.sendMessage({ role: "user", content: [{ type: "text", text: prompt }],
      ...(draft ? { _meta: { "openai/message": { target: "active", send: false } } } : {}) });
    if (sent.isError) throw new Error("Chat could not be opened.");
    if (draft) showOpenedStatus("The adventure is ready. Press Send in chat to continue.");
    continueButton.hidden = true;
  } catch {
    showOpenedStatus("Your adventure is saved. Use Continue in chat to open it.");
    continueButton.hidden = false;
  } finally {
    continueButton.disabled = false;
  }
}

async function accept(result: z.infer<typeof openedResult>) {
  opened = result;
  story.value = "";
  check.hidden = true;
  cancel.hidden = true;
  upload.disabled = true;
  showOpenedStatus(result.choice === "edit" ? "Your Edit draft is ready." : "Your Original adventure is ready.");
  continueButton.hidden = false;
  if (result.choice === "original") {
    try {
      const view = openingResult.parse(await call("get_turn_context", result.adventure));
      opening.textContent = view.context.native_latest.join("\n");
      opening.hidden = !opening.textContent;
    } catch {
      if (!continueButton.hidden) showOpenedStatus("Your adventure is saved. Use Continue in chat to read the opening.");
    }
  }
}

async function transferFile(file: File, selected: z.infer<typeof mode>) {
  if (!capability || busy || opened) return;
  if (!/\.z5$/iu.test(file.name) || file.size < 64 || file.size > maxBytes) {
    status.textContent = "Choose one raw .z5 file up to 256 KiB.";
    return;
  }
  busy = true;
  cancelRequested = false;
  selection.disabled = true;
  upload.disabled = true;
  check.hidden = true;
  cancel.hidden = false;
  cancel.disabled = false;
  try {
    let offset = 0;
    if (transfer && finishAttempted) {
      const previous = uploadState.parse(await call("get_z5_upload_status", transfer));
      if (previous.status === "ADVENTURE_OPEN") {
        await accept(previous);
        return;
      }
      offset = previous.next_offset;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      (value) => value.toString(16).padStart(2, "0")).join("");
    transfer ??= { upload_id: crypto.randomUUID(), choice: selected, sha256 };
    const approved = { ...transfer, capability };
    if (offset > bytes.length) throw new PickerError("The server could not verify upload progress.");
    while (!cancelRequested && offset < bytes.length) {
      const segment = bytes.subarray(offset, offset + chunkBytes);
      const progress = progressResult.parse(await call("append_z5_chunk", {
        ...approved, size: bytes.length, offset, data: base64(segment),
      }));
      if (progress.next_offset < offset + segment.length || progress.next_offset > bytes.length) {
        throw new PickerError("The server could not verify upload progress.");
      }
      offset = progress.next_offset;
      if (!cancelRequested) status.textContent = `Uploading… ${Math.floor(100 * offset / bytes.length)}%`;
    }
    cancel.hidden = true;
    if (cancelRequested) {
      await discard();
      return;
    }
    status.textContent = "Opening your story…";
    finishAttempted = true;
    await accept(openedResult.parse(await call("finish_z5_upload", approved)));
  } catch (error) {
    status.textContent = error instanceof PickerError && error.message.length <= 180
      ? error.message : "The transfer was interrupted. Check the upload status or reopen the picker.";
    if (error instanceof PickerError && error.terminal) {
      clearTransfer();
      status.textContent += " Ask to reopen the picker or use the browser picker.";
      return;
    }
    check.hidden = !transfer;
    cancel.hidden = !transfer;
    cancel.disabled = false;
    upload.disabled = !transfer;
    if (!transfer) {
      selection.disabled = false;
      upload.disabled = false;
    }
  } finally {
    busy = false;
  }
}

function clearTransfer() {
  capability = "";
  story.value = "";
  transfer = undefined;
  finishAttempted = false;
  upload.disabled = true;
  check.hidden = true;
  cancel.hidden = true;
}

async function discard() {
  if (!transfer) return;
  await call("cancel_z5_upload", { upload_id: transfer.upload_id, capability });
  clearTransfer();
  status.textContent = "Upload cancelled. Ask to upload a story when you are ready.";
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const file = story.files?.[0];
  const checked = form.querySelector<HTMLInputElement>("input[name=mode]:checked");
  const selected = mode.safeParse(checked?.value);
  if (file && selected.success) void transferFile(file, selected.data);
});
cancel.addEventListener("click", () => {
  cancelRequested = true;
  cancel.disabled = true;
  status.textContent = "Cancelling upload…";
  if (!busy) void discard().catch(() => {
    status.textContent = "Cancellation could not be confirmed. Check the upload status.";
    check.hidden = false;
  });
});
check.addEventListener("click", () => {
  if (!transfer || busy) return;
  check.disabled = true;
  upload.disabled = true;
  void call("get_z5_upload_status", transfer).then(async (result) => {
    const previous = uploadState.parse(result);
    if (previous.status === "ADVENTURE_OPEN") await accept(previous);
    else {
      status.textContent = "The file is still staged. Choose Upload & open to resume or Cancel upload to discard it.";
    }
  }).catch(() => {
    status.textContent = "No completed upload could be confirmed. Check again or reopen the picker to reselect the file.";
  }).finally(() => {
    check.disabled = false;
    upload.disabled = Boolean(opened) || !capability;
  });
});
continueButton.addEventListener("click", () => { void enterChat(); });
fallback.addEventListener("click", () => {
  void app.openLink({ url: browserUrl }).catch(() => {
    status.textContent = "Ask for the private browser picker link in chat.";
  });
});
app.onhostcontextchanged = (host) => {
  if (host.theme) applyDocumentTheme(host.theme);
  if (host.styles?.variables) applyHostStyleVariables(host.styles.variables);
};
app.ontoolresult = (result) => {
  const launch = launchResult.safeParse(payloadOf(result));
  if (!launch.success || result.isError) {
    status.textContent = "The private picker is unavailable. Reconnect the app if prompted.";
    return;
  }
  browserUrl = launch.data.result.browser_url;
  fallback.hidden = false;
  const token = result._meta?.upload_capability;
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/u.test(token)) {
    status.textContent = "The inline picker is busy or unavailable. Reopen it or use the browser picker.";
    return;
  }
  capability = token;
  selection.disabled = false;
  upload.disabled = false;
  status.textContent = "Choose a story file to begin.";
};
void app.connect().catch(() => {
  status.textContent = "This connection could not open the inline picker. Ask for the private browser picker link.";
});
