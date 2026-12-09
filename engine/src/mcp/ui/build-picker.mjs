import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// Keep the notices for code bundled into the browser resource, including SDK dev dependencies.
const browserPackages = ["@modelcontextprotocol/client", "@modelcontextprotocol/core", "@modelcontextprotocol/ext-apps", "zod"];
const notices = browserPackages.map((name) => {
  const root = new URL(`../../../node_modules/${name}/`, import.meta.url);
  const notice = new URL("NOTICE", root);
  const license = readFileSync(new URL("LICENSE", root), "utf8");
  const text = [name, license, ...(existsSync(notice) ? [readFileSync(notice, "utf8")] : [])].join("\n");
  return `/*!\n${text.replaceAll("\r\n", "\n").replaceAll("*/", "* /").trimEnd()}\n*/`;
});

await build({
  entryPoints: [fileURLToPath(new URL("./z5-picker.ts", import.meta.url))],
  outfile: fileURLToPath(new URL("../../../dist/mcp/ui/z5-picker.bundle.js", import.meta.url)),
  platform: "browser",
  format: "esm",
  target: "es2022",
  bundle: true,
  minify: true,
  legalComments: "inline",
  banner: { js: notices.join("\n") },
});
