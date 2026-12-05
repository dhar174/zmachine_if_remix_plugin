import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCompiledRestore } from "./compiled-restore-rehearsal.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const revision = process.argv[2];
const nativeRelocation = process.argv[3] === "--native-relocation";
const paths = [
  "engine/package.json", "engine/package-lock.json", "engine/tsconfig.json", "engine/tsconfig.build.json",
  "engine/src", "engine/tests/fixture-mcp.test.ts", "engine/tests/turn-fixture.ts", "engine/tests/fixture.ts",
  "docs/examples/initial-directive-bundle.v1.json",
  "experiments/vm-checkpoint/lib", "experiments/vm-io/glksim.js",
  "experiments/vm-io/adapters/ifvms-adapter.js", "experiments/vm-io/vendor/ifvms/src",
  "experiments/vm-io/vendor/ifvms/package.json", "experiments/vm-io/vendor/ifvms/LICENSE",
  "tests/fixtures/zmachine/fixture.z5", "tests/fixtures/zmachine/README.md",
];

function command(program, args, cwd = root, foreground = false) {
  const result = spawnSync(program, args, { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (foreground) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
  }
  if (result.error || result.status !== 0) {
    throw new Error(`${program} failed: ${result.error?.message || result.stderr?.trim() || result.status}`);
  }
  if (!foreground && result.stderr?.trim()) {
    throw new Error(`${program} wrote to stderr: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

async function main() {
  if ((process.argv.length !== 3 && process.argv.length !== 4) ||
      (process.argv.length === 4 && !nativeRelocation) || !/^[a-f0-9]{40}$/u.test(revision ?? "")) {
    throw new Error("Provide one full, lowercase Git commit ID and optional --native-relocation.");
  }
  assert.equal(command("git", ["rev-parse", "--verify", `${revision}^{commit}`]).trim(), revision);
  const expected = command("git", ["ls-tree", "-r", "-z", "--full-tree", revision, "--", ...paths])
    .split("\0").filter(Boolean).map((entry) => {
      const match = /^(100644|100755) blob [a-f0-9]{40}\t([^\r\n]+)$/u.exec(entry);
      if (!match) throw new Error("A staged tree entry is not a regular file.");
      return match[2];
    }).sort();
  for (const path of paths) {
    if (!expected.some((file) => file === path || file.startsWith(path + "/"))) {
      throw new Error("Required stage path is missing: " + path);
    }
  }
  const scratch = mkdtempSync(join(tmpdir(), "zirp-32-service-stage-"));
  const checkedScratch = realpathSync(scratch);
  if (dirname(checkedScratch) !== realpathSync(tmpdir()) || !basename(checkedScratch).startsWith("zirp-32-service-stage-")) {
    throw new Error("Unexpected temporary stage path.");
  }
  let result;
  try {
    const archives = [join(scratch, "first.tar"), join(scratch, "second.tar")];
    for (const archive of archives) {
      command("git", ["archive", "--format=tar", "--prefix=service-stage/", `--output=${archive}`, revision, ...paths]);
    }
    const bytes = readFileSync(archives[0]);
    assert.ok(bytes.equals(readFileSync(archives[1])));
    const files = command("tar", ["-tf", archives[0]]).split(/\r?\n/u).filter((entry) => entry && !entry.endsWith("/")).sort();
    assert.deepEqual(files, expected.map((file) => "service-stage/" + file).sort());
    command("tar", ["-xf", archives[0], "-C", scratch]);
    const stage = join(scratch, "service-stage");
    const engine = join(stage, "engine");
    const npm = process.platform === "win32" ? "cmd.exe" : "npm";
    const npmArgs = (args) => process.platform === "win32" ? ["/d", "/c", "npm.cmd", ...args] : args;
    command(npm, npmArgs(["ci", "--no-audit", "--no-fund"]), engine, true);
    command(npm, npmArgs(["run", "build"]), engine, true);
    const compiledRestore = await runCompiledRestore(stage, scratch, undefined, { nativeRelocation });
    const nativeCheck = `
      import assert from "node:assert/strict";
      import { createNativeFixtureExecutor, openNativeFixture } from "./dist/native/executor.js";
      const opened = await openNativeFixture("owner:package-stage");
      assert.equal(opened.ok, true, JSON.stringify(opened));
      const recovered = await createNativeFixtureExecutor().recreateNative(opened.value, AbortSignal.timeout(10_000));
      assert.equal(recovered.ok, true, JSON.stringify(recovered));
      console.log(JSON.stringify({ story_sha256: opened.value.checkpoint.story_sha256,
        adapter_build: opened.value.checkpoint.adapter_build, native_clock: opened.value.checkpoint.clocks.native }));
    `;
    command(process.execPath, ["--no-warnings", "--input-type=module", "--eval", nativeCheck], engine, true);
    const restoreTest = command(process.execPath, [
      "--test", "--test-reporter=tap",
      "--test-name-pattern=^native combined line and character saves restore exact state and continue the pinned VM$",
      "tests/fixture-mcp.test.ts",
    ], engine, true);
    assert.match(restoreTest, /^ok \d+ - native combined line and character saves restore exact state and continue the pinned VM$/mu);
    assert.match(restoreTest, /^# pass 1$/mu);
    assert.match(restoreTest, /^# fail 0$/mu);
    result = { source_revision: revision, archive_sha256: createHash("sha256").update(bytes).digest("hex"),
      archive_files: files.length, archives_identical: true, compiled_startup_and_authenticated_catalog: "passed",
      listener_closed: true, compiled_native_checkpoint_recapture: "passed", compiled_restore: compiledRestore,
      source_test_native_combined_restore: "passed" };
  } finally {
    rmSync(checkedScratch, { recursive: true, force: true });
  }
  if (existsSync(checkedScratch)) throw new Error("The disposable service stage was not removed.");
  result.temporary_stage_removed = true;
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
