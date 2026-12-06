import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { inventoryRuntimeNotices } from "./inventory-runtime-notices.mjs";

function makeFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "zirp-32-notices-test-")));
  assert.equal(dirname(root), realpathSync(tmpdir()));
  assert.ok(basename(root).startsWith("zirp-32-notices-test-"));
  const outer = join(root, "node_modules", "outer");
  const inner = join(outer, "node_modules", "inner");
  mkdirSync(join(outer, "dist"), { recursive: true });
  mkdirSync(inner, { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { outer: "1.0.0" } }));
  writeFileSync(join(root, "package-lock.json"), JSON.stringify({ packages: {
    "": {},
    "node_modules/outer": { version: "1.0.0", license: "MIT" },
    "node_modules/outer/node_modules/inner": { version: "2.0.0", license: "Apache-2.0" },
  } }));
  writeFileSync(join(outer, "package.json"), JSON.stringify({ name: "outer", version: "1.0.0", license: "MIT" }));
  writeFileSync(join(inner, "package.json"), JSON.stringify({ name: "inner", version: "2.0.0", license: "Apache-2.0" }));
  writeFileSync(join(outer, "LICENSE"), "outer license");
  writeFileSync(join(outer, "dist", "NOTICE.md"), "outer notice");
  writeFileSync(join(inner, "LICENSE"), "inner license");
  return { root, outer, inner };
}

test("production inventory distinguishes nested packages and hashes their notices", () => {
  const fixture = makeFixture();
  try {
    const result = inventoryRuntimeNotices(fixture.root);
    assert.equal(result.installed_package_count, 2);
    assert.deepEqual(result.uninstalled_nonoptional_lock_paths, []);
    assert.deepEqual(result.packages.map((item) => item.path), ["node_modules/outer", "node_modules/outer/node_modules/inner"]);
    assert.deepEqual(result.packages[0].notices.map((item) => item.path), ["dist/NOTICE.md", "LICENSE"]);
    assert.equal(result.packages[0].notices[1].sha256, createHash("sha256").update("outer license").digest("hex"));
    assert.deepEqual(result.packages[1].notices.map((item) => item.path), ["LICENSE"]);
    writeFileSync(join(fixture.inner, "package.json"), JSON.stringify({ name: "inner", version: "3.0.0" }));
    assert.throws(() => inventoryRuntimeNotices(fixture.root), /differs from the lockfile/u);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
  assert.equal(existsSync(fixture.root), false);
});

test("production inventory rejects an unpinned installed package", () => {
  const fixture = makeFixture();
  try {
    const extra = join(fixture.root, "node_modules", "extra");
    mkdirSync(extra);
    writeFileSync(join(extra, "package.json"), JSON.stringify({ name: "extra", version: "1.0.0" }));
    assert.throws(() => inventoryRuntimeNotices(fixture.root), /absent from the production lockfile/u);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
  assert.equal(existsSync(fixture.root), false);
});
