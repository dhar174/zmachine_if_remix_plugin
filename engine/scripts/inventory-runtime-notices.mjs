import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const noticeName = /^(?:licen[cs]e|copying|notice|copyright|authors?|third[-_.]?party)(?:[.\-_].*)?$/iu;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function notices(packageDirectory) {
  const found = [];
  function visit(directory, prefix) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const path = join(directory, entry.name);
      const relative = prefix ? prefix + "/" + entry.name : entry.name;
      if (entry.isSymbolicLink()) throw new Error("A package contains a symbolic link: " + relative);
      if (entry.isDirectory()) visit(path, relative);
      else if (entry.isFile() && noticeName.test(entry.name)) {
        found.push({ path: relative, sha256: digest(readFileSync(path)) });
      }
    }
  }
  visit(packageDirectory, "");
  return found.sort((a, b) => a.path.localeCompare(b.path, "en"));
}

export function inventoryRuntimeNotices(engineDirectory) {
  const lockBytes = readFileSync(join(engineDirectory, "package-lock.json"));
  const lock = JSON.parse(lockBytes.toString("utf8"));
  const manifest = JSON.parse(readFileSync(join(engineDirectory, "package.json"), "utf8"));
  const modulesRoot = join(engineDirectory, "node_modules");
  if (!existsSync(modulesRoot)) throw new Error("The production installation is missing.");
  const packages = [];

  function inspectPackage(packageDirectory, relative) {
    const entry = lock.packages?.[relative];
    if (!entry || entry.dev) throw new Error("Installed package is absent from the production lockfile: " + relative);
    const actual = JSON.parse(readFileSync(join(packageDirectory, "package.json"), "utf8"));
    if (actual.version !== entry.version || typeof actual.name !== "string") {
      throw new Error("Installed package metadata differs from the lockfile: " + relative);
    }
    const lifecycle = ["preinstall", "install", "postinstall", "prepare"].filter((name) => actual.scripts?.[name]);
    packages.push({
      path: relative, name: actual.name, version: actual.version,
      installed_license: actual.license ?? null, lock_license: entry.license ?? null,
      lifecycle_scripts: lifecycle, notices: notices(packageDirectory),
    });
    inspectModules(join(packageDirectory, "node_modules"), relative + "/node_modules");
  }

  function inspectModules(directory, relative) {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error("Unexpected installed package entry: " + relative + "/" + entry.name);
      const path = join(directory, entry.name);
      if (entry.name.startsWith("@")) {
        for (const member of readdirSync(path, { withFileTypes: true })) {
          if (!member.isDirectory() || member.isSymbolicLink()) throw new Error("Unexpected scoped package entry.");
          inspectPackage(join(path, member.name), relative + "/" + entry.name + "/" + member.name);
        }
      } else {
        inspectPackage(path, relative + "/" + entry.name);
      }
    }
  }
  inspectModules(modulesRoot, "node_modules");
  packages.sort((a, b) => a.path.localeCompare(b.path, "en"));
  const installed = new Set(packages.map((item) => item.path));
  const uninstalled = Object.entries(lock.packages ?? {}).filter(([path, entry]) =>
    path.startsWith("node_modules/") && !entry.dev && !entry.optional && !installed.has(path)).map(([path]) => path).sort();
  return {
    lockfile_sha256: digest(lockBytes),
    direct_runtime_dependencies: manifest.dependencies ?? {},
    installed_package_count: packages.length,
    uninstalled_nonoptional_lock_paths: uninstalled,
    packages,
  };
}

function main() {
  const [enginePath, revision] = process.argv.slice(2);
  if (process.argv.length !== 4 || !enginePath || !/^[a-f0-9]{40}$/u.test(revision ?? "")) {
    throw new Error("Provide the installed engine directory and a full lowercase source commit.");
  }
  const commit = spawnSync("git", ["rev-parse", "--verify", revision + "^{commit}"], { cwd: root, encoding: "utf8" });
  assert.equal(commit.status, 0, commit.stderr);
  assert.equal(commit.stdout.trim(), revision);
  for (const name of ["package.json", "package-lock.json"]) {
    const source = spawnSync("git", ["show", revision + ":engine/" + name], { cwd: root });
    assert.equal(source.status, 0, source.stderr?.toString("utf8"));
    assert.ok(source.stdout.equals(readFileSync(join(enginePath, name))), "Staged " + name + " differs from the source commit.");
  }
  return { source_revision: revision, ...inventoryRuntimeNotices(enginePath) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(main(), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
