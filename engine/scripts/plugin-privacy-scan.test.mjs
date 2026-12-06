import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { scanPluginPrivacy } from "./plugin-privacy-scan.mjs";

test("bounded plugin privacy checks recognize synthetic markers and ordinary files", () => {
  const slash = String.fromCharCode(92);
  const content = [
    ["-----BEGIN", "PRIVATE KEY-----"].join(" "),
    ["-----BEGIN", "ENCRYPTED PRIVATE KEY-----"].join(" "),
    "eyJ" + "x".repeat(10) + "." + "y".repeat(10) + "." + "z".repeat(10),
    "sk-" + "a".repeat(21),
    "C:" + slash + "Users" + slash + "example",
    "https://fixture.invalid/?token=synthetic",
  ].join("\n");
  assert.deepEqual(scanPluginPrivacy([{ path: "plugin/story.z5", content: Buffer.from(content) }]), {
    private_key_markers: 1,
    jwt_shapes: 1,
    api_key_shapes: 1,
    local_user_paths: 1,
    story_or_data_filenames: 1,
    token_query_urls: 1,
  });
  assert.deepEqual(scanPluginPrivacy([{ path: "plugin/SKILL.md", content: Buffer.from("ordinary fixture instructions") }]), {
    private_key_markers: 0,
    jwt_shapes: 0,
    api_key_shapes: 0,
    local_user_paths: 0,
    story_or_data_filenames: 0,
    token_query_urls: 0,
  });
  assert.equal(scanPluginPrivacy([{ path: "plugin/SKILL.md", content: Buffer.from("/home/example/file") }]).local_user_paths, 1);
  const encryptedMarker = ["-----BEGIN", "ENCRYPTED PRIVATE KEY-----"].join(" ");
  assert.equal(scanPluginPrivacy([{ path: "plugin/SKILL.md", content: Buffer.from(encryptedMarker) }]).private_key_markers, 1);
});

test("plugin archive v1 rejects files outside the documented package", () => {
  const parent = realpathSync.native(tmpdir());
  const scratch = realpathSync.native(mkdtempSync(join(parent, "zirp-plugin-layout-")));
  assert.equal(dirname(scratch), parent);
  const scripts = join(scratch, "engine", "scripts");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")));
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = join(scratch, "gitconfig");
  const child = { cwd: scratch, encoding: "utf8", env };
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "core.hooksPath=.git/hooks", ...args], child);
    assert.ifError(result.error);
    assert.equal(result.stderr, "");
    assert.equal(result.status, 0, result.stdout);
    return result.stdout.trim();
  };
  const write = (path) => {
    const file = join(scratch, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "Synthetic package test input.\n");
  };
  const verify = () => spawnSync(process.execPath, [join(scripts, "verify-plugin-archive.mjs"), git("rev-parse", "HEAD")], child);
  const commit = (subject) => {
    git("add", "--", "plugin");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-q", "--no-gpg-sign", "-m", subject);
  };
  try {
    writeFileSync(env.GIT_CONFIG_GLOBAL, "");
    mkdirSync(scripts, { recursive: true });
    for (const name of ["verify-plugin-archive.mjs", "plugin-privacy-scan.mjs"]) {
      copyFileSync(new URL(name, import.meta.url), join(scripts, name));
    }
    git("init", "-q", "--template=", "--initial-branch=main");
    assert.equal(realpathSync.native(git("rev-parse", "--show-toplevel")), scratch);
    assert.equal(realpathSync.native(git("rev-parse", "--absolute-git-dir")), join(scratch, ".git"));
    git("config", "core.autocrlf", "false");
    write("plugin/plugin.json");
    write("plugin/references/fixture-mcp.v1.md");
    for (const name of ["edit-remix-world", "inspect-remix-session", "play-remix-story", "start-remix-session"]) {
      write(`plugin/skills/${name}/SKILL.md`);
    }
    commit("Add documented package files");
    const allowed = verify();
    assert.ifError(allowed.error);
    assert.equal(allowed.stderr, "");
    assert.equal(allowed.status, 0, allowed.stdout);
    const historical = JSON.parse(allowed.stdout);
    assert.equal(historical.archive_files.length, 6);
    assert.equal(historical.project_license_included, false);

    write("LICENSE");
    git("add", "--", "LICENSE");
    commit("Add the root notice");
    const licensed = verify();
    assert.ifError(licensed.error);
    assert.equal(licensed.stderr, "");
    assert.equal(licensed.status, 0, licensed.stdout);
    const verified = JSON.parse(licensed.stdout);
    assert.equal(verified.archive_files.length, 7);
    assert.ok(verified.archive_files.includes("zmachine-if-remix/LICENSE"));
    assert.equal(verified.contents_match_commit, true);
    assert.equal(verified.project_license_included, true);

    write("plugin/references/notes.json");
    commit("Add an unrelated file with ordinary text");
    const extra = verify();
    assert.ifError(extra.error);
    assert.equal(extra.status, 1);
    assert.match(extra.stderr, /Unexpected plugin archive file: plugin\/references\/notes\.json/u);

    git("rm", "-q", "--", "plugin/references/notes.json", "plugin/references/fixture-mcp.v1.md");
    commit("Omit the required fixture reference");
    const missing = verify();
    assert.ifError(missing.error);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Missing plugin archive file: plugin\/references\/fixture-mcp\.v1\.md/u);
  } finally {
    rmSync(scratch, { recursive: true });
  }
});
