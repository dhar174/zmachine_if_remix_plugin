import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { scanPluginPrivacy } from "./plugin-privacy-scan.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const sourceRevision = process.argv[2];
const pluginFiles = [
  "plugin/plugin.json",
  "plugin/references/fixture-mcp.v1.md",
  "plugin/skills/edit-remix-world/SKILL.md",
  "plugin/skills/inspect-remix-session/SKILL.md",
  "plugin/skills/play-remix-story/SKILL.md",
  "plugin/skills/start-remix-session/SKILL.md",
];

function runBytes(command, args) {
  const result = spawnSync(command, args, { cwd: root });
  const stderr = result.stderr?.toString("utf8").trim() ?? "";
  if (result.error || result.status !== 0 || stderr) {
    throw new Error(
      `${command} failed: ${result.error?.message || stderr || result.status}`,
    );
  }
  return result.stdout;
}

function run(command, args) {
  return runBytes(command, args).toString("utf8");
}

function verify() {
  if (process.argv.length !== 3 || !/^[a-f0-9]{40}$/u.test(sourceRevision ?? "")) {
    throw new Error("Provide one full, lowercase Git commit ID.");
  }

  const commit = run("git", ["rev-parse", "--verify", `${sourceRevision}^{commit}`]).trim();
  if (commit !== sourceRevision) {
    throw new Error("The supplied ID does not resolve to that exact commit.");
  }

  const entries = run("git", ["ls-tree", "-r", "-z", "--full-tree", commit, "--", "LICENSE", "plugin"])
    .split("\0")
    .filter(Boolean);
  const trackedPaths = entries.map((entry) => {
    const match = /^(100644|100755) blob [a-f0-9]{40}\t([^\r\n]+)$/u.exec(entry);
    if (!match) throw new Error("The plugin contains an unsupported tree entry.");
    const path = match[2];
    if (path !== "LICENSE" && !pluginFiles.includes(path)) throw new Error(`Unexpected plugin archive file: ${path}`);
    return path;
  });
  for (const path of pluginFiles) {
    if (!trackedPaths.includes(path)) throw new Error(`Missing plugin archive file: ${path}`);
  }
  const includesLicense = trackedPaths.includes("LICENSE");
  const archivePaths = includesLicense ? ["LICENSE", "plugin"] : ["plugin"];
  const trackedFiles = trackedPaths.map((path) => `zmachine-if-remix/${path}`).sort();

  const scratch = mkdtempSync(join(tmpdir(), "zirp-plugin-archive-"));
  const first = join(scratch, "first.tar");
  const second = join(scratch, "second.tar");
  let result;
  try {
    for (const archive of [first, second]) {
      run("git", [
        "-c", "core.autocrlf=false", "-c", "core.eol=lf", "archive", "--format=tar", "--prefix=zmachine-if-remix/",
        `--output=${archive}`, commit, ...archivePaths,
      ]);
    }

    const firstBytes = readFileSync(first);
    if (!firstBytes.equals(readFileSync(second))) {
      throw new Error("Repeated archives of the commit are not byte-identical.");
    }
    const archiveEntries = run("tar", ["-tf", first]).split(/\r?\n/u).filter(Boolean);
    if (new Set(archiveEntries).size !== archiveEntries.length) {
      throw new Error("The archive contains duplicate entries.");
    }
    const archiveFiles = archiveEntries.filter((entry) => !entry.endsWith("/")).sort();
    if (JSON.stringify(archiveFiles) !== JSON.stringify(trackedFiles)) {
      throw new Error("Archive files differ from the tracked plugin tree.");
    }
    const scannedFiles = [];
    for (const entry of archiveFiles) {
      const sourcePath = entry.slice("zmachine-if-remix/".length);
      const sourceBytes = runBytes("git", ["show", `${commit}:${sourcePath}`]);
      const archiveBytes = runBytes("tar", ["-xOf", first, entry]);
      if (!sourceBytes.equals(archiveBytes)) {
        throw new Error(`Archive content differs from the committed file: ${sourcePath}`);
      }
      scannedFiles.push({ path: sourcePath, content: sourceBytes });
    }

    result = {
      source_revision: commit,
      archive_sha256: createHash("sha256").update(firstBytes).digest("hex"),
      archive_files: archiveFiles,
      archives_identical: true,
      contents_match_commit: true,
      project_license_included: includesLicense,
      bounded_privacy_scan: scanPluginPrivacy(scannedFiles),
    };
  } finally {
    rmSync(first, { force: true });
    rmSync(second, { force: true });
    rmdirSync(scratch);
  }
  return result;
}

try {
  console.log(JSON.stringify(verify(), null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
