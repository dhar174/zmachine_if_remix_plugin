import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const checker = resolve(root, "validation/check-acceptance-qualification.mjs");
const plan = JSON.parse(readFileSync(resolve(root, "docs/quality/acceptance-qualification.json"), "utf8"));
const inventory = JSON.parse(readFileSync(resolve(root, "docs/quality/acceptance-traceability.json"), "utf8"));
const target = (candidate, id) => candidate.targets.find((entry) => entry.id === id);

test("qualification reporting keeps candidate, host and waiver evidence distinct", async (t) => {
  const tempRoot = realpathSync(tmpdir());
  const directory = mkdtempSync(join(tempRoot, "zirp-qualification-"));
  assert.equal(dirname(resolve(directory)), tempRoot);
  assert.ok(basename(directory).startsWith("zirp-qualification-"));
  assert.equal(realpathSync(directory), directory);
  t.after(() => {
    assert.equal(dirname(resolve(directory)), tempRoot);
    assert.equal(realpathSync(directory), directory);
    rmSync(directory, { recursive: true, force: true });
  });
  const path = join(directory, "qualification.json");
  const run = (candidate, ...args) => {
    writeFileSync(path, JSON.stringify(candidate));
    return spawnSync(process.execPath, [checker, path, ...args], { encoding: "utf8" });
  };

  await t.test("reports the current case inventory and recorded waiver", () => {
    const result = run(plan, "--json");
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(result.stdout);
    assert.equal(summary.candidate_revision, plan.candidate.source_revision);
    assert.equal(Object.values(summary.case_dispositions).reduce((sum, count) => sum + count, 0), inventory.cases.length);
    const waiver = summary.targets.find((entry) => entry.id === "spoiler-trials-issue26");
    assert.equal(waiver.status, "waived");
    assert.deepEqual(waiver.unresolved_inputs, []);
  });

  const invalid = [
    ["an unknown case", (copy) => { target(copy, "native-relocation").cases.push("A99"); }, /unknown acceptance cases/],
    ["an unpinned external procedure", (copy) => { target(copy, "package-and-install").references[0].revision = "main"; }, /external procedure is not pinned/],
    ["a blocked target without a missing input", (copy) => { target(copy, "candidate-engine-suite").inputs.forEach((input) => { input.state = "needed"; }); }, /specific missing input/],
    ["a waiver without recorded waiver evidence", (copy) => { target(copy, "spoiler-trials-issue26").waiver_evidence_ids = ["A41-issue26-deterministic"]; }, /recorded waiver evidence/],
    ["an omitted spoiler waiver", (copy) => { target(copy, "spoiler-trials-issue26").waiver_evidence_ids.pop(); }, /Both issue #26 spoiler waivers/],
    ["a waived spoiler trial reported as a live pass", (copy) => {
      copy.candidate.source_revision = "29ac6c7dbf5c140ad5c9aa7d0c2f94c943008ba8";
      const trial = target(copy, "spoiler-trials-issue26");
      trial.status = "passed";
      trial.inputs.forEach((input) => { input.state = "available"; });
      trial.evidence_ids = ["A41-issue26-deterministic"];
    }, /evidence does not prove the selected candidate/],
    ["a claimed candidate pass with no candidate", (copy) => { target(copy, "live-model-candidate").status = "passed"; }, /requires a candidate revision/],
    ["a previous model run assigned to another candidate", (copy) => {
      copy.candidate.source_revision = "9".repeat(40);
      const trial = target(copy, "live-model-candidate");
      trial.status = "passed";
      trial.procedure_state = "available";
      trial.inputs.forEach((input) => { input.state = "available"; });
      trial.evidence_ids = ["A39-issue27-completed-batch"];
    }, /evidence does not prove the selected candidate/],
    ["one completed loop as evidence for every live case", (copy) => {
      copy.candidate.source_revision = "704aa150fa2f9c951a5bedd7538935465b2a798f";
      const trial = target(copy, "live-model-candidate");
      trial.status = "passed";
      trial.procedure_state = "available";
      trial.inputs.forEach((input) => { input.state = "available"; });
      trial.evidence_ids = ["A39-issue27-completed-batch"];
    }, /no candidate pass evidence for A01/],
    ["an emulated Android host reported as a physical device", (copy) => {
      copy.candidate.source_revision = "704aa150fa2f9c951a5bedd7538935465b2a798f";
      copy.candidate.plugin_sha256 = "a".repeat(64);
      copy.candidate.service_sha256 = "b".repeat(64);
      const trial = target(copy, "android-host-candidate");
      trial.status = "passed";
      trial.procedure_state = "available";
      trial.inputs.forEach((input) => { input.state = "available"; });
      trial.evidence_ids = ["A39-issue27-completed-batch"];
      trial.host_observation = { client: "ChatGPT", os: "Android", device: "emulator", physical: false };
    }, /physical device observation/],
  ];
  for (const [label, mutate, expected] of invalid) {
    await t.test(`rejects ${label}`, () => {
      const copy = structuredClone(plan);
      mutate(copy);
      const result = run(copy);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, expected);
    });
  }
});
