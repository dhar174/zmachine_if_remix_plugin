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

  await t.test("accepts exact optional candidate input identities", () => {
    const copy = structuredClone(plan);
    copy.candidate.hardening_revision = "a".repeat(40);
    copy.candidate.packaging_checker_revision = "b".repeat(40);
    copy.candidate.package_report_revision = "c".repeat(40);
    copy.candidate.fixture_sha256 = "d".repeat(64);
    copy.candidate.node_version = "24.13.0";
    copy.candidate.npm_version = "11.12.1";
    const result = run(copy);
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(run(copy, "--json").stdout);
    assert.equal(summary.candidate_revision, null);
    assert.equal(summary.targets.find((entry) => entry.id === "native-relocation").status, "blocked");
  });

  await t.test("accepts an older plan without optional candidate intake fields", () => {
    const copy = structuredClone(plan);
    for (const field of ["hardening_revision", "packaging_checker_revision", "package_report_revision", "fixture_sha256", "node_version", "npm_version"]) delete copy.candidate[field];
    const result = run(copy);
    assert.equal(result.status, 0, result.stderr);
  });

  const runInventory = (copy) => {
    const inventoryPath = join(directory, "inventory.json");
    writeFileSync(inventoryPath, JSON.stringify(copy));
    return spawnSync(process.execPath, [resolve(root, "validation/check-acceptance-traceability.mjs"), inventoryPath], { encoding: "utf8" });
  };
  await t.test("rejects removal of the earlier native regression", () => {
    const copy = structuredClone(inventory);
    copy.issue29.regression.failed_hosted_jobs = 0;
    const result = runInventory(copy);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /timed-continuation regression/);
  });
  await t.test("rejects attributing the guarded focused run to its later report", () => {
    const copy = structuredClone(inventory);
    copy.issue30.guarded_composition.tested_revision = copy.issue30.guarded_composition.report_revision;
    const result = runInventory(copy);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /separate focused and full-suite revisions/);
  });
  await t.test("rejects assigning PR-head checks to the merge revision", () => {
    const copy = structuredClone(inventory);
    copy.issue29.accepted.hosted_checks.revision = copy.issue29.accepted.merge_revision;
    const result = runInventory(copy);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /distinct tested and merge revisions/);
  });

  const invalid = [
    ["an unknown case", (copy) => { target(copy, "native-relocation").cases.push("A99"); }, /unknown acceptance cases/],
    ["a removed Android target", (copy) => { copy.targets = copy.targets.filter((entry) => entry.id !== "android-host-candidate"); }, /Required target android-host-candidate is missing/],
    ["a removed spoiler-waiver target", (copy) => { copy.targets = copy.targets.filter((entry) => entry.id !== "spoiler-trials-issue26"); }, /Required target spoiler-trials-issue26 is missing/],
    ["a duplicate required target", (copy) => { copy.targets[0] = structuredClone(copy.targets[1]); }, /Target IDs must be unique/],
    ["an unknown extra target in version 1.0.0", (copy) => { copy.targets.push({ ...structuredClone(copy.targets[0]), id: "future-target" }); }, /Unknown qualification target future-target/],
    ["an unpinned hardening revision", (copy) => { copy.candidate.hardening_revision = "main"; }, /Invalid candidate hardening_revision/],
    ["an unpinned packaging checker", (copy) => { copy.candidate.packaging_checker_revision = "draft"; }, /Invalid candidate packaging_checker_revision/],
    ["a malformed fixture digest", (copy) => { copy.candidate.fixture_sha256 = "abc"; }, /Invalid candidate fixture_sha256/],
    ["a fixture digest with the wrong type", (copy) => { copy.candidate.fixture_sha256 = ["a".repeat(64)]; }, /Invalid candidate fixture_sha256/],
    ["a package digest with the wrong type", (copy) => { copy.candidate.plugin_sha256 = ["a".repeat(64)]; }, /Invalid candidate plugin_sha256/],
    ["an unpinned package report", (copy) => { copy.candidate.package_report_revision = "latest"; }, /Invalid candidate package_report_revision/],
    ["an empty runtime version", (copy) => { copy.candidate.node_version = " "; }, /Invalid candidate node_version/],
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
