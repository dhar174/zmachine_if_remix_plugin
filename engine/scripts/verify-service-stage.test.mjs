import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = fileURLToPath(new URL("../../", import.meta.url));
const script = fileURLToPath(new URL("./verify-service-stage.mjs", import.meta.url));

test("the service stage rejects unknown options before starting a rehearsal", () => {
  const child = spawnSync(process.execPath, [script, "0".repeat(40), "--not-an-option"], {
    cwd: root, encoding: "utf8", timeout: 10_000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 1);
  assert.match(child.stderr, /optional --native-relocation/u);
});

test("a failed clean install removes the disposable service stage", () => {
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  assert.equal(head.status, 0, head.stderr);
  const sandbox = mkdtempSync(join(tmpdir(), "zirp-32-stage-test-"));
  const bin = join(sandbox, "bin");
  mkdirSync(bin);
  const windows = process.platform === "win32";
  const fakeNpm = join(bin, windows ? "npm.cmd" : "npm");
  writeFileSync(fakeNpm, windows
    ? "@echo off\r\necho intentional-install-failure 1>&2\r\nexit /b 17\r\n"
    : "#!/bin/sh\necho intentional-install-failure >&2\nexit 17\n");
  if (!windows) chmodSync(fakeNpm, 0o755);
  try {
    const child = spawnSync(process.execPath, [script, head.stdout.trim()], {
      cwd: root, encoding: "utf8", timeout: 30_000,
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH, TEMP: sandbox, TMP: sandbox, TMPDIR: sandbox },
    });
    assert.ifError(child.error);
    assert.equal(child.status, 1, child.stdout + child.stderr);
    assert.match(child.stderr, /intentional-install-failure/u);
    assert.deepEqual(readdirSync(sandbox), ["bin"]);
  } finally {
    unlinkSync(fakeNpm);
    rmdirSync(bin);
    rmdirSync(sandbox);
  }
});
