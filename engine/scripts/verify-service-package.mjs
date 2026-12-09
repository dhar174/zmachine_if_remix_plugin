import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, fsyncSync, fstatSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { runCompiledRestore } from "./compiled-restore-rehearsal.mjs";
import { inventoryRuntimeNotices } from "./inventory-runtime-notices.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const manifestPath = join(root, "engine/package/service-package.v1.json");
const baselinePath = join(root, "docs/evidence/issue-32-runtime-notices-f3e91bd.json");
const dependencyBaselinePath = join(root, "engine/package/service-runtime-dependencies.v1.json");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const tarTimestamp = 946684800; // 2000-01-01T00:00:00Z
const tarBlockSize = 512;

function relativePath(path) {
  if (typeof path !== "string" || !/^[a-zA-Z0-9@._+/-]+$/u.test(path) ||
      path.startsWith("/") || path.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("Unsafe package path: " + String(path));
  }
  return path;
}

export function packageFiles(directory, { allowInstalledDependencies = false } = {}) {
  const result = [];
  function walk(parent, prefix = "") {
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      const relative = relativePath(prefix ? prefix + "/" + entry.name : entry.name);
      if (entry.isSymbolicLink()) throw new Error("Symbolic link in package: " + relative);
      if (entry.isDirectory() && allowInstalledDependencies && relative === "engine/node_modules") continue;
      if (entry.isDirectory()) walk(join(parent, entry.name), relative);
      else if (entry.isFile()) result.push(relative);
      else throw new Error("Non-file package entry: " + relative);
    }
  }
  walk(directory);
  return result.sort();
}

function ustarPath(path) {
  if (path.length <= 100) return { name: path, prefix: "" };
  for (let slash = path.lastIndexOf("/"); slash > 0; slash = path.lastIndexOf("/", slash - 1)) {
    const prefix = path.slice(0, slash);
    const name = path.slice(slash + 1);
    if (prefix.length <= 155 && name.length <= 100) return { name, prefix };
  }
  throw new Error("Package path exceeds the USTAR name and prefix fields: " + path);
}

function ustarOctal(header, value, offset, width) {
  const digits = value.toString(8);
  if (digits.length >= width) throw new Error("Package value exceeds the USTAR numeric field.");
  header.write(digits.padStart(width - 1, "0"), offset, "ascii");
}

function ustarHeader(path, size) {
  const { name, prefix } = ustarPath(path);
  const header = Buffer.alloc(tarBlockSize);
  header.write(name, 0, "ascii");
  ustarOctal(header, 0o644, 100, 8);
  ustarOctal(header, 0, 108, 8); // UID
  ustarOctal(header, 0, 116, 8); // GID
  ustarOctal(header, size, 124, 12);
  ustarOctal(header, tarTimestamp, 136, 12);
  header.fill(0x20, 148, 156); // Checksum bytes are spaces while calculating the checksum.
  header.write("0", 156, "ascii");
  header.write("ustar\0" + "00", 257, "ascii");
  ustarOctal(header, 0, 329, 8); // Device major
  ustarOctal(header, 0, 337, 8); // Device minor
  header.write(prefix, 345, "ascii");
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  ustarOctal(header, checksum, 148, 7);
  header[154] = 0;
  return header;
}

export function createServiceArchive(directory) {
  const chunks = [];
  const padding = Buffer.alloc(tarBlockSize);
  for (const path of packageFiles(directory)) {
    const contents = readFileSync(join(directory, path));
    const paddingLength = (tarBlockSize - contents.length % tarBlockSize) % tarBlockSize;
    chunks.push(ustarHeader(path, contents.length), contents, padding.subarray(0, paddingLength));
  }
  chunks.push(padding, padding);
  return Buffer.concat(chunks);
}

export function verifyPackageFiles(directory, options = {}) {
  const document = JSON.parse(readFileSync(join(directory, "package-files.json"), "utf8"));
  if (document.format !== "zirp-service-files-v1" || !Array.isArray(document.files)) throw new Error("Invalid file inventory.");
  const paths = document.files.map((entry) => relativePath(entry.path));
  assert.deepEqual(paths, [...new Set(paths)].sort(), "File inventory must be sorted and unique.");
  assert.deepEqual(packageFiles(directory, options), [...paths, "package-files.json"].sort(), "Package file set differs from its inventory.");
  for (const entry of document.files) {
    const bytes = readFileSync(join(directory, entry.path));
    assert.equal(bytes.length, entry.size, "Package file size differs: " + entry.path);
    assert.equal(sha256(bytes), entry.sha256, "Package file digest differs: " + entry.path);
  }
  return document;
}

export function verifyRuntimeTrees(files, trees) {
  for (const tree of trees) {
    relativePath(tree);
    const members = files.filter((file) => file.startsWith(tree + "/"));
    if (!members.length || members.some((file) => !file.endsWith(".js"))) {
      throw new Error("Unexpected non-JavaScript or empty runtime tree: " + tree);
    }
  }
}

export function resolveOutputPath(input, forbiddenRoots) {
  if (typeof input !== "string" || !input.trim()) throw new Error("Provide an output file path.");
  const requested = resolve(input);
  const parent = realpathSync(dirname(requested));
  for (const rootPath of forbiddenRoots) {
    const pathFromRoot = relative(realpathSync(rootPath), parent);
    if (!pathFromRoot || (pathFromRoot !== ".." && !pathFromRoot.startsWith(".." + sep) && !isAbsolute(pathFromRoot))) {
      throw new Error("Archive output must be outside all repository worktrees.");
    }
  }
  for (let ancestor = parent;; ancestor = dirname(ancestor)) {
    try {
      lstatSync(join(ancestor, ".git"));
      throw new Error("Archive output must be outside Git checkouts.");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (dirname(ancestor) === ancestor) break;
  }
  const target = join(parent, basename(requested));
  try {
    lstatSync(target);
    throw new Error("Archive output already exists.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return target;
}

export function verifyProductionLockIdentities(lock, baseline) {
  assert.equal(baseline.format, "zirp-service-dependencies-v1");
  if (!lock.packages || typeof lock.packages !== "object") throw new Error("Production lock entries are missing.");
  const entries = Object.entries(lock.packages).filter(([path, entry]) => path.startsWith("node_modules/") && !entry.dev)
    .map(([path, entry]) => {
      relativePath(path);
      if (![entry.version, entry.resolved, entry.integrity].every((value) => typeof value === "string" && value.length > 0)) {
        throw new Error("A production lock identity is incomplete: " + path);
      }
      return { path, version: entry.version, resolved: entry.resolved, integrity: entry.integrity };
    }).sort((a, b) => a.path.localeCompare(b.path, "en"));
  assert.deepEqual(entries, baseline.packages, "Production lock identities differ from the observed baseline.");
}

export function verifyLocalCompiler(engine) {
  const sourceManifest = JSON.parse(readFileSync(join(engine, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(engine, "package-lock.json"), "utf8"));
  const locked = lock.packages?.["node_modules/typescript"];
  if (!locked || locked.dev !== true || typeof locked.version !== "string" ||
      sourceManifest.devDependencies?.typescript !== locked.version) {
    throw new Error("The TypeScript compiler is not pinned in the source lockfile.");
  }
  const buildCommand = existsSync(join(engine, "src/mcp/ui/build-picker.mjs"))
    ? "tsc -p tsconfig.build.json && node src/mcp/ui/build-picker.mjs"
    : "tsc -p tsconfig.build.json";
  assert.equal(sourceManifest.scripts?.build, buildCommand, "Unsupported source build command.");
  const packagePath = join(engine, "node_modules/typescript/package.json");
  const cliPath = join(engine, "node_modules/typescript/bin/tsc");
  if (!existsSync(packagePath) || !existsSync(cliPath)) throw new Error("The locked local TypeScript compiler is missing.");
  const installed = JSON.parse(readFileSync(packagePath, "utf8"));
  assert.equal(installed.name, "typescript", "Local compiler package name differs.");
  assert.equal(installed.version, locked.version, "Local compiler version differs from the lockfile.");
  if (!statSync(cliPath).isFile()) throw new Error("The local TypeScript CLI is not a file.");
  const modules = realpathSync(join(engine, "node_modules"));
  const compiler = realpathSync(cliPath);
  const pathFromModules = relative(modules, compiler);
  if (!pathFromModules || pathFromModules === ".." || pathFromModules.startsWith(".." + sep) || isAbsolute(pathFromModules)) {
    throw new Error("The local compiler resolves outside the installation.");
  }
  return { path: compiler, version: locked.version };
}

export function writeArchiveExclusive(target, bytes) {
  const descriptor = openSync(target, "wx", 0o600);
  let identity;
  let closed = false;
  try {
    identity = fstatSync(descriptor);
    writeFileSync(descriptor, bytes);
    fsyncSync(descriptor);
    closeSync(descriptor);
    closed = true;
    const onDisk = lstatSync(target);
    assert.ok(onDisk.isFile() && onDisk.dev === identity.dev && onDisk.ino === identity.ino, "Output file was replaced.");
    const saved = readFileSync(target);
    assert.ok(saved.equals(bytes), "Retained archive differs from the verified bytes.");
    return sha256(saved);
  } catch (error) {
    const failures = [error];
    if (!closed) {
      try { closeSync(descriptor); } catch (closeError) { failures.push(closeError); }
    }
    try {
      const current = lstatSync(target);
      if (current.isFile() && (!identity || (current.dev === identity.dev && current.ino === identity.ino))) unlinkSync(target);
      else failures.push(new Error("Output changed during cleanup; it was left in place."));
    } catch (cleanupError) {
      if (cleanupError.code !== "ENOENT") failures.push(cleanupError);
    }
    if (failures.length > 1) throw new AggregateError(failures, "Archive retention failed.");
    throw error;
  }
}

function command(program, args, options = {}) {
  const result = spawnSync(program, args, { cwd: options.cwd ?? root, env: options.env ?? process.env,
    encoding: "utf8", maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  if (options.foreground) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
  }
  if (result.error || result.status !== 0) throw new Error(`${program} failed: ${result.error?.message || result.stderr?.trim() || result.status}`);
  if (!options.foreground && result.stderr?.trim()) throw new Error(`${program} wrote to stderr: ${result.stderr.trim()}`);
  return result.stdout;
}

function copyFile(from, directory, relative) {
  relativePath(relative);
  const target = join(directory, relative);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(from, target);
}

function sourceFiles(revision, paths) {
  const listing = command("git", ["ls-tree", "-r", "-z", "--full-tree", revision, "--", ...paths]);
  const files = listing.split("\0").filter(Boolean).map((entry) => {
    const match = /^(100644|100755) blob [a-f0-9]{40}\t([^\r\n]+)$/u.exec(entry);
    if (!match) throw new Error("A selected source entry is not a regular file.");
    return relativePath(match[2]);
  }).sort();
  for (const path of paths) {
    if (!files.some((file) => file === path || file.startsWith(path + "/"))) throw new Error("Missing source path: " + path);
  }
  return files;
}

export function hasTrackedRootLicense(treeEntry) {
  if (!treeEntry) return false;
  if (!/^(?:100644|100755) blob [a-f0-9]{40}\tLICENSE\0$/u.test(treeEntry)) {
    throw new Error("The source LICENSE must be one tracked regular file.");
  }
  return true;
}

function npmCommand(args, cwd, env, foreground = true) {
  if (env.ZIRP_PACKAGE_NPM_CLI) {
    const cli = realpathSync(env.ZIRP_PACKAGE_NPM_CLI);
    if (!statSync(cli).isFile()) throw new Error("The selected npm CLI is not a file.");
    const childEnv = { ...env };
    const pathName = Object.keys(childEnv).find((name) => name.toLowerCase() === "path");
    const originalPath = pathName ? childEnv[pathName] : "";
    for (const name of Object.keys(childEnv)) if (name.toLowerCase() === "path") delete childEnv[name];
    childEnv.PATH = dirname(process.execPath) + delimiter + originalPath;
    return command(process.execPath, [cli, ...args], { cwd, env: childEnv, foreground });
  }
  const npm = process.platform === "win32" ? "cmd.exe" : "npm";
  const options = process.platform === "win32" ? ["/d", "/c", "npm.cmd", ...args] : args;
  return command(npm, options, { cwd, env, foreground });
}

function verifyNoticeBaseline(actual, baseline) {
  assert.equal(actual.installed_package_count, baseline.installed_package_count);
  assert.deepEqual(actual.direct_runtime_dependencies, baseline.direct_runtime_dependencies);
  assert.deepEqual(actual.uninstalled_nonoptional_lock_paths, []);
  assert.deepEqual(actual.packages, baseline.packages, "Installed production notices differ from the reviewed baseline.");
  assert.ok(actual.packages.every((pkg) => pkg.notices.length > 0), "A production package has no inventoried notice.");
}

async function main() {
  const revision = process.argv[2];
  const hasOutput = process.argv.length === 5 && process.argv[3] === "--output";
  if ((process.argv.length !== 3 && !hasOutput) || !/^[a-f0-9]{40}$/u.test(revision ?? "")) {
    throw new Error("Provide one full lowercase source commit and optional --output <new-path>.");
  }
  assert.equal(command("git", ["rev-parse", "--verify", `${revision}^{commit}`]).trim(), revision);
  const worktrees = command("git", ["worktree", "list", "--porcelain"]).split(/\r?\n/u)
    .filter((line) => line.startsWith("worktree ")).map((line) => line.slice("worktree ".length));
  if (!worktrees.length) throw new Error("Repository worktrees could not be resolved.");
  const outputPath = hasOutput ? resolveOutputPath(process.argv[4], worktrees) : undefined;
  const manifestBytes = Buffer.from(readFileSync(manifestPath, "utf8").replace(/\r\n/gu, "\n"));
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  assert.equal(manifest.format, "zirp-service-package-v1");
  assert.equal(manifest.profile, "native-z5");
  assert.equal(manifest.node, ">=24 <25 || >=26 <27");
  assert.ok([24, 26].includes(Number(process.versions.node.split(".")[0])), "Unsupported Node major version.");
  for (const path of [...manifest.source_paths, ...manifest.runtime_paths, manifest.compiled_directory,
    ...manifest.javascript_only_trees, manifest.entrypoint, manifest.notice_inventory]) relativePath(path);
  const licenseEntry = command("git", ["ls-tree", "-z", "--full-tree", revision, "--", "LICENSE"]);
  const licensePaths = hasTrackedRootLicense(licenseEntry) ? ["LICENSE"] : [];
  const sourcePaths = [...manifest.source_paths, ...licensePaths];
  const runtimePaths = [...manifest.runtime_paths, ...licensePaths];
  const source = sourceFiles(revision, sourcePaths);
  const runtime = sourceFiles(revision, runtimePaths);
  assert.ok(runtime.every((path) => source.includes(path)), "Runtime files must come from the selected source paths.");
  assert.ok(manifest.javascript_only_trees.every((tree) => manifest.runtime_paths.includes(tree)));
  verifyRuntimeTrees(runtime, manifest.javascript_only_trees);
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  const dependencyBaseline = JSON.parse(readFileSync(dependencyBaselinePath, "utf8"));
  assert.equal(dependencyBaseline.source_revision, baseline.source_revision);
  assert.equal(dependencyBaseline.lockfile_sha256, baseline.lockfile_sha256);
  const sourceLock = JSON.parse(command("git", ["show", `${revision}:engine/package-lock.json`]));
  verifyProductionLockIdentities(sourceLock, dependencyBaseline);
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "zirp-32-service-package-")));
  if (dirname(scratch) !== realpathSync(tmpdir()) || !basename(scratch).startsWith("zirp-32-service-package-")) {
    throw new Error("Unexpected disposable package path.");
  }
  let summary;
  let verifiedArchive;
  try {
    const userConfig = join(scratch, "empty-user.npmrc");
    const globalConfig = join(scratch, "empty-global.npmrc");
    writeFileSync(userConfig, "");
    writeFileSync(globalConfig, "");
    const env = { ...process.env, NPM_CONFIG_USERCONFIG: userConfig, NPM_CONFIG_GLOBALCONFIG: globalConfig };
    const npmVersion = npmCommand(["--version"], root, env, false).trim();
    assert.equal(npmVersion, manifest.npm, "The npm version differs from the package manifest.");
    const gitVersion = command("git", ["--version"]).trim();
    const tarVersion = command("tar", ["--version"]).trim();
    const archive = join(scratch, "source.tar");
    // The native checkpoint codec uses byte-for-byte identities for tracked runtime sources.
    command("git", ["-c", "core.autocrlf=false", "-c", "core.eol=lf",
      "archive", "--format=tar", `--output=${archive}`, revision, ...sourcePaths]);
    const archives = [];
    let buildInventory;
    let compilerVersion;
    for (let index = 1; index <= 2; index++) {
      const build = join(scratch, "build-" + index);
      const output = join(scratch, "package-" + index);
      mkdirSync(build);
      mkdirSync(output);
      command("tar", ["-xf", archive, "-C", build]);
      assert.deepEqual(packageFiles(build), source);
      const engine = join(build, "engine");
      const sourceManifest = JSON.parse(readFileSync(join(engine, "package.json"), "utf8"));
      assert.equal(sourceManifest.engines.node, manifest.node, "Source Node range differs from the package manifest.");
      assert.equal(sourceManifest.packageManager, "npm@" + manifest.npm, "Source npm pin differs from the package manifest.");
      npmCommand(["ci", "--offline", "--include=dev", "--ignore-scripts", "--no-audit", "--no-fund"], engine, env);
      const compiler = verifyLocalCompiler(engine);
      if (compilerVersion) assert.equal(compiler.version, compilerVersion);
      compilerVersion = compiler.version;
      command(process.execPath, [compiler.path, "-p", "tsconfig.build.json"], { cwd: engine, env, foreground: true });
      if (existsSync(join(engine, "src/mcp/ui/build-picker.mjs"))) {
        command(process.execPath, ["src/mcp/ui/build-picker.mjs"], { cwd: engine, env, foreground: true });
      }
      npmCommand(["ci", "--offline", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], engine, env);
      npmCommand(["ls", "--offline", "--omit=dev", "--all", "--json"], engine, env, false);
      const inventory = { source_revision: revision, ...inventoryRuntimeNotices(engine) };
      verifyNoticeBaseline(inventory, baseline);
      if (buildInventory) assert.deepEqual(inventory, buildInventory);
      buildInventory = inventory;
      for (const path of runtime) copyFile(join(build, path), output, path);
      const compiled = packageFiles(join(build, manifest.compiled_directory));
      assert.ok(compiled.length && compiled.every((path) => path.endsWith(".js") || path.endsWith(".d.ts")),
        "Unexpected compiler output.");
      for (const path of compiled.filter((item) => item.endsWith(".js"))) {
        const relative = manifest.compiled_directory + "/" + path;
        copyFile(join(build, relative), output, relative);
      }
      assert.ok(existsSync(join(output, manifest.entrypoint)), "Compiled entry point missing.");
      assert.equal(sha256(readFileSync(join(output, "tests/fixtures/zmachine/fixture.z5"))), manifest.fixture_sha256);
      writeFileSync(join(output, "service-package.v1.json"), manifestBytes);
      for (const pkg of inventory.packages) {
        for (const notice of pkg.notices) {
          const sourcePath = relativePath(pkg.path + "/" + notice.path);
          copyFile(join(engine, sourcePath), output, "notices/npm/" + sourcePath);
        }
      }
      const inventoryFile = join(output, manifest.notice_inventory);
      mkdirSync(dirname(inventoryFile), { recursive: true });
      writeFileSync(inventoryFile, JSON.stringify(inventory, null, 2) + "\n");
      const files = packageFiles(output).map((path) => {
        const bytes = readFileSync(join(output, path));
        return { path, size: bytes.length, sha256: sha256(bytes) };
      });
      writeFileSync(join(output, "package-files.json"), JSON.stringify({ format: "zirp-service-files-v1",
        source_revision: revision, manifest_sha256: sha256(manifestBytes), files }, null, 2) + "\n");
      verifyPackageFiles(output);
      const paths = packageFiles(output);
      const destination = join(scratch, `service-${index}.tar`);
      writeFileSync(destination, createServiceArchive(output), { flag: "wx" });
      assert.deepEqual(command("tar", ["-tf", destination]).split(/\r?\n/u).filter(Boolean).sort(), paths);
      archives.push(destination);
    }
    const first = readFileSync(archives[0]);
    assert.ok(first.equals(readFileSync(archives[1])), "Independent service package builds differ.");
    const installed = join(scratch, "installed");
    mkdirSync(installed);
    command("tar", ["-xf", archives[0], "-C", installed]);
    const files = verifyPackageFiles(installed);
    assert.equal(files.source_revision, revision);
    assert.equal(files.manifest_sha256, sha256(manifestBytes));
    const installedEngine = join(installed, "engine");
    npmCommand(["ci", "--offline", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], installedEngine, env);
    npmCommand(["ls", "--offline", "--omit=dev", "--all", "--json"], installedEngine, env, false);
    assert.deepEqual({ source_revision: revision, ...inventoryRuntimeNotices(installedEngine) }, buildInventory);
    assert.deepEqual(verifyPackageFiles(installed, { allowInstalledDependencies: true }), files);
    const compiledRestore = await runCompiledRestore(installed, scratch, undefined, { nativeRelocation: true });
    verifiedArchive = first;
    summary = { source_revision: revision, format: manifest.format, profile: manifest.profile,
      node: process.version, npm: npmVersion, npm_runner: env.ZIRP_PACKAGE_NPM_CLI ? "selected-node-cli" : "system-command",
      platform: process.platform, arch: process.arch, git: gitVersion, tar: tarVersion,
      archive_sha256: sha256(first), archive_bytes: first.length, files: files.files.length + 1,
      manifest_sha256: sha256(manifestBytes), lockfile_sha256: buildInventory.lockfile_sha256,
      typescript_version: compilerVersion, production_lock_identities: "passed",
      production_packages: buildInventory.installed_package_count, independent_archives_identical: true,
      extracted_inventory_verified: true, offline_clean_install: "passed", compiled_restore: compiledRestore };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  if (existsSync(scratch)) throw new Error("Disposable service package stage remains.");
  summary.temporary_stage_removed = true;
  summary.archive_retained = Boolean(outputPath);
  if (outputPath) {
    assert.equal(writeArchiveExclusive(outputPath, verifiedArchive), summary.archive_sha256);
    summary.retained_archive_sha256 = summary.archive_sha256;
  }
  console.log(JSON.stringify(summary, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
}
