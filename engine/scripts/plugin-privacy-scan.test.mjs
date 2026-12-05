import assert from "node:assert/strict";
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
