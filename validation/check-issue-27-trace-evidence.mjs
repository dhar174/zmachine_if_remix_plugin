import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const paths = ["docs/evidence/g4-integrated-demo-attempt-3.ndjson",
  "docs/evidence/g4-integrated-demo-attempts-4-5.ndjson"];
const rows = paths.flatMap((path) => readFileSync(resolve(root, path), "utf8").trim().split(/\r?\n/)
  .map((line) => JSON.parse(line)));
const bySequence = new Map(rows.map((row) => [row.sequence, row]));
const result = (sequence) => {
  const row = bySequence.get(sequence);
  assert.ok(row, `Missing trace sequence ${sequence}`);
  return row.result;
};

for (const [first, replay] of [[21, 24], [268, 271], [316, 326]]) {
  assert.deepEqual(result(first).receipt, result(replay).receipt, `Panel receipt replay ${first}`);
  assert.equal(result(first).receipt.in_fiction_result, "failure");
  assert.equal(result(first).receipt.time_cost, 1);
}
for (const sequence of [48, 53, 198, 203, 303, 315, 601, 608, 373, 388, 685, 689]) {
  assert.equal(result(sequence).receipt.time_cost, 0, `Bridge crossing ${sequence}`);
}

const dropped = result(122).fact.fact;
assert.deepEqual(result(123).fact.fact, dropped);
const reacquired = result(128).fact.fact;
assert.equal(dropped.entity_id, reacquired.entity_id);
assert.equal(dropped.field, "inventory:holder");
assert.notEqual(dropped.value, reacquired.value);
assert.equal(result(149).fact.fact.value, reacquired.value);
for (const sequence of [147, 190, 487, 526, 530, 576, 583, 644]) {
  assert.equal(result(sequence).status, "POLICY_CONFLICT", `Policy denial ${sequence}`);
}

const replacements = result(168).rules.filter((rule) => rule.supersedes.length === 1);
assert.equal(replacements.length, 2);
assert.notEqual(replacements[0].id, replacements[1].id);
assert.equal(replacements[0].supersedes[0], replacements[1].supersedes[0]);
for (const sequence of [195, 597, 682]) {
  const narration = result(sequence).narration;
  assert.equal(narration.status, "FALLBACK", `Narration fallback ${sequence}`);
  assert.ok(narration.defects.some((defect) => defect.code === "UNSUPPORTED_CLAIM"));
}
assert.equal(result(673).status, "VALIDATION_FAILED");
for (const sequence of [219, 634, 704]) {
  assert.equal(result(sequence).status, "STALE_REVISION", `Stale candidate ${sequence}`);
}
for (const sequence of [214, 246, 626, 676, 699, 732]) {
  const restore = result(sequence);
  assert.equal(restore.status, "RESTORED");
  assert.notEqual(restore.head.generation_id, restore.previous_head.generation_id,
    `Fresh generation ${sequence}`);
}
for (const [first, replay] of [[242, 250], [668, 680], [727, 736]]) {
  assert.ok(result(first).receipt.native_output_sha256);
  assert.equal(result(first).receipt.native_output_sha256, result(replay).receipt.native_output_sha256,
    `Character replay output ${first}`);
}

console.log("Verified replay, holder, policy, narration, restore, and character-output trace assertions for issue #27.");
