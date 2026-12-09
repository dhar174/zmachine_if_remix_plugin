import { fileURLToPath } from "node:url";
import { build } from "esbuild";

await build({
  entryPoints: [fileURLToPath(new URL("./z5-picker.ts", import.meta.url))],
  outfile: fileURLToPath(new URL("../../../dist/mcp/ui/z5-picker.bundle.js", import.meta.url)),
  platform: "browser",
  format: "esm",
  target: "es2022",
  bundle: true,
  minify: true,
  legalComments: "inline",
});
