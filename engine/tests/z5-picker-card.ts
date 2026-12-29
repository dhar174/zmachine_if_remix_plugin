import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { setTimeout } from "node:timers/promises";
import { transformSync } from "esbuild";
import { z } from "zod";
import * as roomTrackingContract from "../src/fixture/room-tracking.ts";

const source = readFileSync(new URL("../src/mcp/ui/z5-picker.ts", import.meta.url), "utf8");
const { code } = transformSync(source, { loader: "ts", format: "cjs" });

class Control extends EventTarget {
  disabled = false;
  hidden = false;
  value = "";
  textContent = "";
  files: File[] = [];

  querySelector() {
    return { value: "original" };
  }
}

type ToolCall = { name: string; arguments: Record<string, unknown> };

export function mountPicker(launch: unknown, call: (request: ToolCall) => Promise<unknown>) {
  const elements = {
    picker: new Control(), selection: new Control(), story: new Control(), upload: new Control(),
    cancel: new Control(), check: new Control(), continue: new Control(), fallback: new Control(),
    status: new Control(), opening: new Control(),
  };
  elements.selection.disabled = elements.upload.disabled = true;
  elements.cancel.hidden = elements.check.hidden = elements.continue.hidden = elements.fallback.hidden = elements.opening.hidden = true;
  const host: { ontoolresult?: (result: unknown) => void; connect: () => Promise<void>; callServerTool: typeof call } = {
    connect: () => Promise.resolve(), callServerTool: (request) => call(structuredClone(request)),
  };
  runInNewContext(code, {
    require: (name: string) => {
      if (name === "zod") return { z };
      if (name === "../../fixture/room-tracking.ts") return roomTrackingContract;
      assert.equal(name, "@modelcontextprotocol/ext-apps");
      return { App: function App() { return host; } };
    },
    document: { getElementById: (id: keyof typeof elements) => elements[id] },
    HTMLFormElement: Control, HTMLFieldSetElement: Control, HTMLInputElement: Control,
    HTMLButtonElement: Control, HTMLParagraphElement: Control, HTMLPreElement: Control,
    crypto: globalThis.crypto, btoa,
  }, { filename: "z5-picker.ts" });
  assert.ok(host.ontoolresult);
  host.ontoolresult(launch);
  return {
    ...elements,
    select(bytes: Buffer) {
      assert.equal(elements.selection.disabled, false);
      elements.story.files = [new File([new Uint8Array(bytes)], "fixture.z5")];
    },
    submit() {
      assert.equal(elements.upload.disabled, false);
      assert.equal(elements.picker.dispatchEvent(new Event("submit", { cancelable: true })), false);
    },
    async waitFor(predicate: () => boolean) {
      const deadline = Date.now() + 10_000;
      while (!predicate() && Date.now() < deadline) await setTimeout(10);
      assert.ok(predicate(), elements.status.textContent);
    },
  };
}
