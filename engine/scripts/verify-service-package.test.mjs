import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmdirSync, rmSync,
  symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createServiceArchive, hasTrackedRootLicense, resolveOutputPath, verifyLocalCompiler, verifyPackageFiles, verifyProductionLockIdentities,
  verifyRuntimeTrees, writeArchiveExclusive } from "./verify-service-package.mjs";

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "zirp-32-package-test-")));
  assert.equal(dirname(root), realpathSync(tmpdir()));
  assert.ok(basename(root).startsWith("zirp-32-package-test-"));
  const path = "engine/dist/mcp/start.js";
  const bytes = Buffer.from("fixture runtime\n");
  mkdirSync(join(root, "engine/dist/mcp"), { recursive: true });
  writeFileSync(join(root, path), bytes);
  const document = { format: "zirp-service-files-v1", files: [
    { path, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") },
  ] };
  writeFileSync(join(root, "package-files.json"), JSON.stringify(document));
  return { root, path, document };
}

function clean(root) {
  rmSync(root, { recursive: true, force: true });
  assert.equal(existsSync(root), false);
}

test("package inventory detects changed content and unlisted files", () => {
  const { root, path } = fixture();
  try {
    assert.equal(verifyPackageFiles(root).files.length, 1);
    writeFileSync(join(root, path), "Fixture runtime\n");
    assert.throws(() => verifyPackageFiles(root), /digest differs/u);
    writeFileSync(join(root, path), "fixture runtime\n");
    writeFileSync(join(root, "unlisted.txt"), "unexpected");
    assert.throws(() => verifyPackageFiles(root), /file set differs/u);
  } finally { clean(root); }
});

test("package inventory rejects unsafe relative paths", () => {
  const { root, document } = fixture();
  try {
    document.files[0].path = "../outside";
    writeFileSync(join(root, "package-files.json"), JSON.stringify(document));
    assert.throws(() => verifyPackageFiles(root), /Unsafe package path/u);
  } finally { clean(root); }
});

test("USTAR bytes ignore filesystem metadata and preserve long package paths", () => {
  const { root, path } = fixture();
  try {
    const name = "a".repeat(80) + "/" + "b".repeat(40) + ".txt";
    mkdirSync(join(root, "a".repeat(80)));
    writeFileSync(join(root, name), "worker notice\n");
    const expected = createServiceArchive(root);
    chmodSync(join(root, path), 0o755);
    utimesSync(join(root, path), new Date("2026-01-01"), new Date("2026-01-01"));
    assert.deepEqual(createServiceArchive(root), expected);
    assert.equal(expected.subarray(100, 108).toString(), "0000644\0");
    assert.equal(expected.subarray(108, 124).toString(), "0000000\0".repeat(2));
    assert.equal(expected.subarray(257, 265).toString(), "ustar\0" + "00");
    assert.deepEqual(expected.subarray(-1024), Buffer.alloc(1024));
    const extracted = spawnSync("tar", ["-xOf", "-", name], { input: expected });
    assert.ifError(extracted.error);
    assert.equal(extracted.status, 0, extracted.stderr.toString());
    assert.equal(extracted.stderr.length, 0);
    assert.equal(extracted.stdout.toString(), "worker notice\n");
  } finally { clean(root); }
});

test("installed dependencies can be excluded without hiding other package changes", () => {
  const { root } = fixture();
  try {
    mkdirSync(join(root, "engine/node_modules/example"), { recursive: true });
    writeFileSync(join(root, "engine/node_modules/example/index.js"), "installed");
    assert.throws(() => verifyPackageFiles(root), /file set differs/u);
    assert.equal(verifyPackageFiles(root, { allowInstalledDependencies: true }).files.length, 1);
    writeFileSync(join(root, "engine/extra.txt"), "unexpected");
    assert.throws(() => verifyPackageFiles(root, { allowInstalledDependencies: true }), /file set differs/u);
  } finally { clean(root); }
});

test("runtime source trees reject unexpected non-code files", () => {
  verifyRuntimeTrees(["vendor/a.js"], ["vendor"]);
  assert.throws(() => verifyRuntimeTrees(["vendor/a.js", "vendor/private.json"], ["vendor"]), /Unexpected non-JavaScript/u);
  assert.throws(() => verifyRuntimeTrees([], ["vendor"]), /empty runtime tree/u);
});

test("production lock checks reject changed source or integrity", () => {
  const entry = { version: "1.0.0", resolved: "https://registry.example/a.tgz", integrity: "sha512-original" };
  const lock = { packages: { "": {}, "node_modules/a": entry, "node_modules/dev": { dev: true } } };
  const baseline = { format: "zirp-service-dependencies-v1", packages: [{ path: "node_modules/a", ...entry }] };
  verifyProductionLockIdentities(lock, baseline);
  const changedSource = structuredClone(lock);
  changedSource.packages["node_modules/a"].resolved = "https://registry.example/other.tgz";
  assert.throws(() => verifyProductionLockIdentities(changedSource, baseline), /identities differ/u);
  const changedIntegrity = structuredClone(lock);
  changedIntegrity.packages["node_modules/a"].integrity = "sha512-modified";
  assert.throws(() => verifyProductionLockIdentities(changedIntegrity, baseline), /identities differ/u);
});

test("only a tracked regular root license enters the service package", () => {
  assert.equal(hasTrackedRootLicense(""), false);
  assert.equal(hasTrackedRootLicense(`100644 blob ${"a".repeat(40)}\tLICENSE\0`), true);
  assert.equal(hasTrackedRootLicense(`100755 blob ${"b".repeat(40)}\tLICENSE\0`), true);
  assert.throws(() => hasTrackedRootLicense(`120000 blob ${"c".repeat(40)}\tLICENSE\0`), /tracked regular file/u);
  assert.throws(() => hasTrackedRootLicense(`040000 tree ${"d".repeat(40)}\tLICENSE\0`), /tracked regular file/u);
});

test("build requires the exact local TypeScript compiler from the lockfile", () => {
  const { root } = fixture();
  const engine = join(root, "compiler-engine");
  try {
    mkdirSync(engine);
    writeFileSync(join(engine, "package.json"), JSON.stringify({ scripts: { build: "tsc -p tsconfig.build.json" },
      devDependencies: { typescript: "5.9.3" } }));
    writeFileSync(join(engine, "package-lock.json"), JSON.stringify({ packages: {
      "node_modules/typescript": { version: "5.9.3", dev: true },
    } }));
    assert.throws(() => verifyLocalCompiler(engine), /local TypeScript compiler is missing/u);
    mkdirSync(join(engine, "node_modules/typescript/bin"), { recursive: true });
    writeFileSync(join(engine, "node_modules/typescript/bin/tsc"), "local compiler");
    const metadata = join(engine, "node_modules/typescript/package.json");
    writeFileSync(metadata, JSON.stringify({ name: "typescript", version: "5.8.0" }));
    assert.throws(() => verifyLocalCompiler(engine), /version differs from the lockfile/u);
    writeFileSync(metadata, JSON.stringify({ name: "typescript", version: "5.9.3" }));
    assert.equal(verifyLocalCompiler(engine).version, "5.9.3");
  } finally { clean(root); }
});

test("retained archives stay outside the checkout and never replace an existing file", () => {
  const { root } = fixture();
  const checkout = fileURLToPath(new URL("../../", import.meta.url));
  const target = join(root, "preview.tar");
  const bytes = Buffer.from("verified archive");
  try {
    assert.equal(resolveOutputPath(target, [checkout]), target);
    assert.throws(() => resolveOutputPath(join(checkout, "preview.tar"), [checkout]), /outside all repository/u);
    assert.equal(writeArchiveExclusive(target, bytes), createHash("sha256").update(bytes).digest("hex"));
    assert.deepEqual(readFileSync(target), bytes);
    assert.throws(() => resolveOutputPath(target, [checkout]), /already exists/u);
    assert.throws(() => writeArchiveExclusive(target, Buffer.from("different")), { code: "EEXIST" });
    assert.deepEqual(readFileSync(target), bytes);
  } finally { clean(root); }
});

test("retained output rejects unrelated Git directories and linked-worktree files", () => {
  const { root } = fixture();
  const checkout = fileURLToPath(new URL("../../", import.meta.url));
  try {
    const directoryRepo = join(root, "directory-repository");
    const linkedRepo = join(root, "linked-worktree");
    mkdirSync(join(directoryRepo, ".git"), { recursive: true });
    mkdirSync(join(directoryRepo, "nested"), { recursive: true });
    mkdirSync(join(linkedRepo, "nested"), { recursive: true });
    writeFileSync(join(linkedRepo, ".git"), "gitdir: elsewhere\n");
    assert.throws(() => resolveOutputPath(join(directoryRepo, "nested", "preview.tar"), [checkout]), /outside Git checkouts/u);
    assert.throws(() => resolveOutputPath(join(linkedRepo, "nested", "preview.tar"), [checkout]), /outside Git checkouts/u);
    const alias = join(root, "linked-alias");
    symlinkSync(linkedRepo, alias, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => resolveOutputPath(join(alias, "nested", "preview.tar"), [checkout]), /outside Git checkouts/u);
    assert.equal(resolveOutputPath(join(root, "outside.tar"), [checkout]), join(root, "outside.tar"));
  } finally { clean(root); }
});

test("selected npm CLI uses the checker Node and leaves no archive on failure", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const script = fileURLToPath(new URL("./verify-service-package.mjs", import.meta.url));
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  assert.equal(head.status, 0, head.stderr);
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "zirp-32-package-cli-")));
  assert.equal(dirname(sandbox), realpathSync(tmpdir()));
  assert.ok(basename(sandbox).startsWith("zirp-32-package-cli-"));
  const cli = join(sandbox, "npm-cli.cjs");
  writeFileSync(cli, 'if (process.argv[2] === "--version") console.log("11.12.1"); else { if (!process.argv.includes("--include=dev") || process.env.NODE_ENV !== "production" || process.env.npm_config_omit !== "dev") process.exit(18); console.error(process.execPath); process.exit(17); }');
  try {
    const child = spawnSync(process.execPath, [script, head.stdout.trim(), "--output", join(sandbox, "preview.tar")], {
      cwd: root, encoding: "utf8", timeout: 30_000,
      env: { ...process.env, ZIRP_PACKAGE_NPM_CLI: cli, NODE_ENV: "production", npm_config_omit: "dev",
        TEMP: sandbox, TMP: sandbox, TMPDIR: sandbox } });
    assert.ifError(child.error);
    assert.equal(child.status, 1, child.stdout + child.stderr);
    assert.ok(child.stderr.includes(process.execPath));
    assert.deepEqual(readdirSync(sandbox), ["npm-cli.cjs"]);
  } finally {
    unlinkSync(cli);
    rmdirSync(sandbox);
  }
  assert.equal(existsSync(sandbox), false);
});

test("a failed offline install removes the disposable package stage", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const script = fileURLToPath(new URL("./verify-service-package.mjs", import.meta.url));
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  assert.equal(head.status, 0, head.stderr);
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "zirp-32-package-failure-")));
  assert.equal(dirname(sandbox), realpathSync(tmpdir()));
  assert.ok(basename(sandbox).startsWith("zirp-32-package-failure-"));
  const bin = join(sandbox, "bin");
  mkdirSync(bin);
  const windows = process.platform === "win32";
  const fakeNpm = join(bin, windows ? "npm.cmd" : "npm");
  writeFileSync(fakeNpm, windows ? "@echo off\r\nif \"%1\"==\"--version\" (echo 11.12.1& exit /b 0)\r\necho intentional-offline-failure 1>&2\r\nexit /b 17\r\n"
    : "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 11.12.1; exit 0; fi\necho intentional-offline-failure >&2\nexit 17\n");
  if (!windows) chmodSync(fakeNpm, 0o755);
  try {
    const child = spawnSync(process.execPath, [script, head.stdout.trim(), "--output", join(sandbox, "preview.tar")], {
      cwd: root, encoding: "utf8", timeout: 30_000,
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH, TEMP: sandbox, TMP: sandbox, TMPDIR: sandbox } });
    assert.ifError(child.error);
    assert.equal(child.status, 1, child.stdout + child.stderr);
    assert.match(child.stderr, /intentional-offline-failure/u);
    assert.deepEqual(readdirSync(sandbox), ["bin"]);
  } finally {
    unlinkSync(fakeNpm);
    rmdirSync(bin);
    rmdirSync(sandbox);
  }
  assert.equal(existsSync(sandbox), false);
});
