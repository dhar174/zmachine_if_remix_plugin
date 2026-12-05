import { closeSync, existsSync, openSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Json } from "../contracts.ts";

const references = /\b(owner|session|branch|generation|request|candidate|approval|source|launch|upload|download|save|history|restore|checkpoint|receipt|capsule|blob|world-event|native-event|event|message|fact|evidence|policy|scope|preference|offer|remix|behavior|topic|rule):[\w.:-]+/gu;
const wholeReference = new RegExp("^" + references.source + "$", "u");
const urls = /\b(?:https?|file):\/\/[^\s<>"']+/giu;
const tokens = /\b(?:Bearer\s+[^\s<>"']+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]{12,})\b/giu;

export function createDemoTrace(path: string, checkout: string) {
  if (!isAbsolute(path)) throw new Error("The demo trace path must be absolute.");
  const destination = join(realpathSync(dirname(path)), basename(path));
  const outside = relative(realpathSync(checkout), destination);
  if (!outside.startsWith(".." + sep) && !isAbsolute(outside)) {
    throw new Error("The demo trace must be stored outside the checkout.");
  }
  for (let parent = dirname(destination); ; parent = dirname(parent)) {
    if (existsSync(join(parent, ".git"))) throw new Error("The demo trace must be stored outside Git worktrees.");
    if (parent === dirname(parent)) break;
  }
  const file = openSync(destination, "wx", 0o600);
  let sequence = 0;
  const aliases = new Map<string, string>();
  function alias(value: string, category: string): string {
    const existing = aliases.get(value);
    if (existing) return existing;
    const assigned = "<" + category + "-" + (aliases.size + 1) + ">";
    aliases.set(value, assigned);
    return assigned;
  }
  function redactText(value: string): string {
    return value.replace(urls, (url) => alias(url, "url")).replace(tokens, "<credential>")
      .replace(references, (id, category: string, _offset: number, context: string) => {
        if (context !== id && !aliases.has(id)) {
          const withoutPeriod = id.replace(/\.+$/u, "");
          const known = aliases.get(withoutPeriod);
          if (known) return known + id.slice(withoutPeriod.length);
        }
        return alias(id, category);
      });
  }
  function indexReferences(value: Json): void {
    if (typeof value === "string") {
      const match = wholeReference.exec(value);
      if (match?.[1] && match[0] === value) alias(value, match[1]);
    } else if (Array.isArray(value)) {
      value.forEach(indexReferences);
    } else if (value !== null && typeof value === "object") {
      for (const [key, field] of Object.entries(value)) {
        indexReferences(key);
        indexReferences(field);
      }
    }
  }
  function redact(value: Json): Json {
    if (typeof value === "string") return redactText(value);
    if (Array.isArray(value)) return value.map(redact);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, field]): [string, Json] => [redactText(key), redact(field)]));
    }
    return value;
  }
  return {
    begin() { return ++sequence; },
    write(sequence: number, tool: string, durationMs: number, args: Json, result: Json) {
      indexReferences(args);
      indexReferences(result);
      writeFileSync(file, JSON.stringify({ sequence, tool, elapsed_ms: Math.round(durationMs),
        arguments: redact(args), result: redact(result) }) + "\n");
    },
    close() { closeSync(file); },
  };
}
