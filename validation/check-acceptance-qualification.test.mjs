import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
    copy.candidate.source_revision = null;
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

  await t.test("allows an unchanged case set in a different order", () => {
    const copy = structuredClone(plan);
    target(copy, "native-relocation").cases.reverse();
    const result = run(copy);
    assert.equal(result.status, 0, result.stderr);
  });

  await t.test("accepts an older plan without optional candidate intake fields", () => {
    const copy = structuredClone(plan);
    copy.version = "1.0.0";
    for (const field of ["hardening_revision", "packaging_checker_revision", "package_report_revision", "fixture_sha256", "node_version", "npm_version"]) delete copy.candidate[field];
    const result = run(copy);
    assert.equal(result.status, 0, result.stderr);
  });

  const runInventory = (copy) => {
    const inventoryPath = join(directory, "inventory.json");
    writeFileSync(inventoryPath, JSON.stringify(copy));
    return spawnSync(process.execPath, [resolve(root, "validation/check-acceptance-traceability.mjs"), inventoryPath], { encoding: "utf8" });
  };
  await t.test("rejects a truncated local driver digest", () => {
    const copy = structuredClone(inventory);
    const run = copy.executions.find(({ id }) => id === "issue101-integrated-worker-memory-recovery");
    run.local_driver_sha256 = "a".repeat(63);
    const result = runInventory(copy);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /issue101-integrated-worker-memory-recovery has an invalid local driver digest/);
  });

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

  await t.test("rejects case-level A41 pass based only on deterministic evidence", () => {
    const copy = structuredClone(inventory);
    copy.cases.find((entry) => entry.id === "A41").status = "passed";
    const result = runInventory(copy);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /A41.*case-level pass/);
  });
  await t.test("rejects omitting a blocked historical attempt and its A39 record", () => {
    const copy = structuredClone(inventory);
    copy.executions = copy.executions.filter((entry) => entry.id !== "issue27-attempt1");
    copy.issue27.blocked_attempts = [2];
    const a39 = copy.cases.find((entry) => entry.id === "A39");
    a39.evidence = a39.evidence.filter((entry) => entry.evidence_id !== "A39-issue27-attempt1");
    const result = runInventory(copy);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /historical issue #27/);
  });
  await t.test("rejects reclassifying an authentication stop as a completed attempt", () => {
    const copy = structuredClone(inventory);
    copy.executions.find((entry) => entry.id === "issue27-attempt1").disposition = "passed";
    copy.issue27.blocked_attempts = [2];
    copy.issue27.completed_attempts = [1, 3, 4, 5];
    const a39 = copy.cases.find((entry) => entry.id === "A39");
    a39.evidence.find((entry) => entry.evidence_id === "A39-issue27-attempt1").disposition = "passed";
    const result = runInventory(copy);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /historical issue #27/);
  });
  await t.test("accepts a distinct future cohort without changing the historical denominator", () => {
    const copy = structuredClone(inventory);
    const future = structuredClone(copy.executions.find((entry) => entry.id === "issue27-attempt1"));
    future.id = "future-cohort-attempt1";
    copy.executions.push(future);
    const result = runInventory(copy);
    assert.equal(result.status, 0, result.stderr);
  });

  await t.test("rejects relabeling a recorded #26 waiver", () => {
    const copy = structuredClone(inventory);
    const a41 = copy.cases.find((entry) => entry.id === "A41");
    a41.evidence.find((entry) => entry.evidence_id === "A41-hidden-state-live-waiver-issue26").disposition = "not_run";
    const result = runInventory(copy);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /original issue #26 A41 waiver/);
  });
  await t.test("rejects changing a completed historical attempt revision", () => {
    const copy = structuredClone(inventory);
    copy.executions.find((entry) => entry.id === "issue27-attempt3").tested_revision = "f".repeat(40);
    const result = runInventory(copy);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /historical issue #27 execution/);
  });

  // Model superficially valid source-only rows: no cited execution binds package or device facts.
  const runPromotion = (id, mutateInventory = () => {}, prepare = () => {}) => {
    const isolated = join(directory, "promotion-" + id);
    mkdirSync(join(isolated, "validation"), { recursive: true });
    mkdirSync(join(isolated, "docs", "quality"), { recursive: true });
    const isolatedChecker = join(isolated, "validation", "check-acceptance-qualification.mjs");
    copyFileSync(checker, isolatedChecker);
    assert.equal(readFileSync(isolatedChecker, "utf8"), readFileSync(checker, "utf8"));
    const syntheticInventory = structuredClone(inventory);
    mutateInventory(syntheticInventory);
    const syntheticPlan = structuredClone(plan);
    syntheticPlan.version = "1.0.0";
    syntheticPlan.candidate.source_revision = "f".repeat(40);
    for (const field of ["plugin_sha256", "service_sha256", "runtime_build", "adapter_build"]) syntheticPlan.candidate[field] = "a".repeat(64);
    for (const entry of syntheticPlan.targets) {
      entry.references = entry.references.map((ref) => ref.kind === "local"
        ? { kind: "external_commit", revision: "e".repeat(40), path: "procedure.md" } : ref);
    }
    const claimed = target(syntheticPlan, id);
    claimed.status = "passed"; claimed.procedure_state = "available";
    claimed.inputs.forEach((input) => { input.state = "available"; });
    claimed.evidence_ids = claimed.cases.map((caseId) => {
      const evidenceId = "synthetic-source-" + id + "-" + caseId;
      syntheticInventory.cases.find((entry) => entry.id === caseId).evidence.push({
        evidence_id: evidenceId, layer: claimed.layer, disposition: "passed", tested_revision: syntheticPlan.candidate.source_revision,
      });
      return evidenceId;
    });
    if (claimed.layer === "host_device") claimed.host_observation = { client: "ChatGPT", os: "Android", device: "claimed phone", physical: true };
    prepare(syntheticPlan, syntheticInventory, claimed, isolated);
    const inventoryPath = join(isolated, "docs", "quality", "acceptance-traceability.json");
    const planPath = join(isolated, "plan.json");
    writeFileSync(inventoryPath, JSON.stringify(syntheticInventory));
    writeFileSync(planPath, JSON.stringify(syntheticPlan));
    assert.equal(JSON.parse(readFileSync(inventoryPath, "utf8")).cases.length, inventory.cases.length);
    assert.equal(JSON.parse(readFileSync(planPath, "utf8")).candidate.source_revision, "f".repeat(40));
    return spawnSync(process.execPath, [isolatedChecker, planPath], { encoding: "utf8" });
  };
  await t.test("qualification reporting rejects a case-level pass in its input inventory", () => {
    const result = runPromotion("package-and-install", (copy) => {
      copy.cases.find((entry) => entry.id === "A41").status = "passed";
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Traceability v1 cannot report case-level passes/);
  });

  await t.test("permits separately named future A41 evidence without changing the waivers", () => {
    const copy = structuredClone(inventory);
    const a41 = copy.cases.find((entry) => entry.id === "A41");
    const future = structuredClone(a41.evidence.find((entry) => entry.evidence_id === "A41-issue26-deterministic"));
    future.evidence_id = "A41-future-separate-study";
    a41.evidence.push(future);
    const result = runInventory(copy);
    assert.equal(result.status, 0, result.stderr);
  });

  for (const id of ["android-host-candidate", "package-and-install", "compiled-service-restore", "live-model-candidate"]) {
    await t.test("rejects unbound source-only or physically labeled evidence for " + id, () => {
      const result = runPromotion(id);
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stderr.trim(), id + " cannot claim a pass in qualification v1 without execution-bound package and host evidence");
    });
  }

  // Synthetic records exercise the structural gate only. They are never evidence in the checked-in inventory.
  const withBoundEvidence = (claim, change = () => {}) => runPromotion(claim, undefined, (preparedPlan, preparedInventory, entry, isolated) => {
    preparedPlan.version = "2.0.0";
    const selected = preparedPlan.candidate;
    selected.fixture_sha256 = "1".repeat(64);
    selected.packaging_checker_revision = "2".repeat(40);
    selected.node_version = "26.0.0";
    selected.npm_version = "11.12.1";
    delete entry.host_observation;
    const live = claim === "live-model-candidate";
    const android = claim === "android-host-candidate";
    const webHost = claim === "web-host-candidate" || live;
    const hostTrial = android || webHost;
    const engineSuite = claim === "candidate-engine-suite";
    const suite = engineSuite || ["native-relocation", "hardening-and-resource-controls"].includes(claim);
    const matrix = [["windows", "24.13.0"], ["windows", "26.0.0"], ["ubuntu", "24.23.0"], ["ubuntu", "26.0.0"]];
    const reportRevision = "3".repeat(40);
    const attempts = Array.from({ length: engineSuite ? matrix.length : live ? 3 : 1 }, (_, index) => ({
      id: "synthetic-qualification-" + index,
      qualification_target: claim,
      disposition: "passed",
      tested_revision: selected.source_revision,
      artifact_revision: reportRevision,
      observed_on: "2026-12-05",
      source_report: "https://github.com/dhar174/zmachine_if_remix_plugin/blob/" + reportRevision + "/docs/evidence/example.md#case",
      fixture_sha256: selected.fixture_sha256,
      runtime_build: selected.runtime_build,
      adapter_revision: selected.adapter_build,
      service_archive_sha256: selected.service_sha256,
      ...(claim !== "compiled-service-restore" ? { plugin_archive_sha256: selected.plugin_sha256 } : {}),
      ...(claim === "package-and-install" ? {
        checker_revision: selected.packaging_checker_revision, npm_version: "11.12.1",
      } : {}),
      node_version: "26.0.0",
      ...(suite ? {
        node_version: matrix[index][1], platform: matrix[index][0],
        commands: engineSuite ? ["npm ci", "npm run build", "npm run typecheck", "npm run lint", "npm run test:schema", "npm test"] : ["npm test"],
        check_totals: { passed: 1, failed: 0, skipped: 0 },
        check_steps: { build: "passed", typecheck: "passed", lint: "passed", schema: "passed", test: "passed" },
        verified_cases: [...entry.cases],
      } : {}),
      ...(hostTrial ? { actual_host: true, host: {
        surface: android ? "chatgpt_android" : "chatgpt_web",
        client: android ? "ChatGPT" : "Chrome",
        client_version: "1.2.3",
        os: android ? "Android" : "Windows",
        os_version: "15",
        device: "test device",
        device_kind: "physical",
        physical: true,
      } } : {}),
      ...(hostTrial ? {
        trace_id: "synthetic-trace", trace_session: "<session-" + (index + 1) + ">", tool_calls: 4,
        host_checkpoints: {
          private_import: { sequence: index * 4 + 1, launch_alias: "<launch-" + (index + 1) + ">" },
          editor_commit: { sequence: index * 4 + 2, request_alias: "<request-" + (index + 1) + ">" },
          save: { sequence: index * 4 + 3 },
          restore: { sequence: index * 4 + 4, generation_alias: "<generation-" + (index + 4) + ">" },
        },
      } : {}),
      ...(live ? {
        cohort_id: "synthetic-cohort", model: "test model", model_setting: "test setting", skill_release: "test-skill",
        prompt_sha256: "4".repeat(64), policy_intent_sha256: "5".repeat(64), policy_sha256: "6".repeat(64),
        chat_alias: "<chat-" + (index + 1) + ">",
        actual_model: true, full_loop: true, hard_failures: 0,
      } : {}),
    }));
    if (live) {
      entry.cohort_id = "synthetic-cohort";
      entry.attempt_ids = attempts.map(({ id }) => id);
    }
    mkdirSync(join(isolated, "docs", "evidence"), { recursive: true });
    for (const trace of preparedInventory.traces) {
      const destination = join(isolated, trace.artifact);
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(join(root, trace.artifact), destination);
    }
    const writeTrace = (id, content) => {
      const artifact = "docs/evidence/" + id + ".ndjson";
      const bytes = Array.isArray(content) ? content.map((row) => JSON.stringify(row)).join("\n") + "\n" : content;
      writeFileSync(join(isolated, artifact), bytes);
      const trace = { id, artifact, sha256: createHash("sha256").update(bytes).digest("hex") };
      preparedInventory.traces = preparedInventory.traces.filter((item) => item.id !== id);
      preparedInventory.traces.push(trace);
    };
    const writeBrowserUpload = (attempt, changes = {}) => {
      const opened = attempt.host_checkpoints.private_import;
      const event = {
        kind: "private_upload_approved", authenticated_role: "owner", launch_alias: opened.launch_alias,
        story_sha256: attempt.fixture_sha256, tested_revision: attempt.tested_revision,
        service_archive_sha256: attempt.service_archive_sha256, ...changes,
      };
      const bytes = JSON.stringify(event) + "\n";
      const artifact = "docs/evidence/upload-" + attempt.id + ".json";
      writeFileSync(join(isolated, artifact), bytes);
      opened.browser_artifact = { artifact, sha256: createHash("sha256").update(bytes).digest("hex") };
    };
    const rows = hostTrial ? attempts.flatMap((attempt) => {
      const { private_import: opened, editor_commit: edit, save, restore } = attempt.host_checkpoints;
      const session_id = attempt.trace_session;
      const initial = { session_id, branch_id: "<branch-1>", generation_id: "<generation-1>",
        expected_revision: 1, expected_policy_revision: 1 };
      const edited = { ...initial, expected_revision: 2 };
      writeBrowserUpload(attempt);
      return [
        { sequence: opened.sequence, tool: "open_story_session", arguments: { launch_handle: opened.launch_alias },
          result: { status: "CONTEXT", context: { head: initial, story_sha256: attempt.fixture_sha256 } } },
        { sequence: edit.sequence, tool: "commit_turn",
          arguments: { target: { ...initial, request_id: edit.request_alias }, action: { kind: "native.relocate" } },
          result: { status: "COMMITTED", receipt: { session_id, branch_id: initial.branch_id,
            generation_id: initial.generation_id, request_id: edit.request_alias } } },
        { sequence: save.sequence, tool: "save_session", arguments: { target: edited },
          result: { status: "SAVED", save_id: "<save-1>", head: edited } },
        { sequence: restore.sequence, tool: "restore_session",
          arguments: { target: { ...edited, request_id: "<request-80>" }, save_id: "<save-1>" },
          result: { status: "RESTORED", save_id: "<save-1>", request_id: "<request-80>", previous_head: edited,
            restored_from: edited, head: { ...edited, generation_id: restore.generation_alias } } },
      ];
    }) : [];
    if (rows.length > 0) writeTrace("synthetic-trace", rows);
    for (const testCase of preparedInventory.cases) {
      for (const evidence of testCase.evidence) {
        if (entry.evidence_ids.includes(evidence.evidence_id)) {
          evidence.execution_ids = suite ? attempts.map(({ id }) => id) : [attempts[0].id];
        }
      }
    }
    preparedInventory.executions.push(...attempts);
    change(attempts, entry, preparedInventory, { rows, writeTrace, writeBrowserUpload });
  });

  for (const id of ["candidate-engine-suite", "native-relocation", "hardening-and-resource-controls",
    "package-and-install", "compiled-service-restore", "web-host-candidate",
    "android-host-candidate", "live-model-candidate"]) {
    await t.test("accepts structurally bound v2 evidence for " + id, () => {
      const result = withBoundEvidence(id);
      assert.equal(result.status, 0, result.stderr);
    });
  }

  const invalidBindings = [
    ["failing native suite", "native-relocation", ([run]) => { run.check_totals.failed = 1; }, /requires a zero-failure suite result/],
    ["uncovered hardening case", "hardening-and-resource-controls", ([run]) => { run.verified_cases = run.verified_cases.slice(1); },
      /requires a suite execution covering A11/],
    ["missing engine matrix cell", "candidate-engine-suite", (attempts) => { attempts.at(-1).platform = "windows"; },
      /requires Node 24 and 26 on Windows and Ubuntu/],
    ["missing engine schema run", "candidate-engine-suite", ([run]) => { delete run.check_steps.schema; }, /requires the full engine check sequence/],
    ["missing engine command", "candidate-engine-suite", ([run]) => { run.commands = ["npm test"]; }, /requires the full engine check sequence/],
    ["skipped engine test", "candidate-engine-suite", ([run]) => { run.check_totals.skipped = 1; }, /requires the full engine check sequence with zero skips/],
    ["partially covered engine cell", "candidate-engine-suite", ([run]) => { run.verified_cases.pop(); },
      /requires the complete acceptance case set in each engine matrix execution/],
    ["another archive", "compiled-service-restore", ([run]) => { run.service_archive_sha256 = "9".repeat(64); }, /does not match candidate service_sha256/],
    ["another Node version", "compiled-service-restore", ([run]) => { run.node_version = "24.13.0"; }, /does not match the selected service Node version/],
    ["another npm version", "package-and-install", ([run]) => { run.npm_version = "10.9.2"; }, /does not match the selected package checker revision and npm version/],
    ["unbound execution", "package-and-install", ([run]) => { run.qualification_target = "web-host-candidate"; }, /assigned to a different qualification target/],
    ["partial discovery", "web-host-candidate", ([run]) => { run.disposition = "partial"; }, /execution without the claimed outcome/],
    ["unrecorded client", "web-host-candidate", ([run]) => { delete run.host.client_version; }, /requires an exact chatgpt_web client observation/],
    ["mocked host client", "web-host-candidate", ([run]) => { run.actual_host = false; }, /client observation from the actual host/],
    ["absent host restore evidence", "web-host-candidate", ([run]) => { delete run.host_checkpoints.restore; }, /requires redacted private import, Editor commit, save and restore observations/],
    ["bundled launch called a private upload", "web-host-candidate", ([run]) => {
      delete run.host_checkpoints.private_import.browser_artifact;
    }, /requires a separate authenticated private-upload observation matching the exact launch/],
    ["another private upload launch", "web-host-candidate", ([run], entry, manifest, { writeBrowserUpload }) => {
      writeBrowserUpload(run, { launch_alias: "<launch-99>" });
    }, /requires a separate authenticated private-upload observation matching the exact launch/],
    ["cross-session Editor receipt", "web-host-candidate", (attempts, entry, manifest, { rows, writeTrace }) => {
      rows[1].result.receipt.session_id = "<session-99>";
      writeTrace("synthetic-trace", rows);
    }, /requires redacted private import, Editor commit, save and restore observations/],
    ["mismatched Editor request", "web-host-candidate", (attempts, entry, manifest, { rows, writeTrace }) => {
      rows[1].arguments.target = { ...rows[1].arguments.target, request_id: "<request-99>" };
      writeTrace("synthetic-trace", rows);
    }, /requires redacted private import, Editor commit, save and restore observations/],
    ["cross-session restored head", "web-host-candidate", (attempts, entry, manifest, { rows, writeTrace }) => {
      rows[3].result.head.session_id = "<session-99>";
      writeTrace("synthetic-trace", rows);
    }, /requires redacted private import, Editor commit, save and restore observations/],
    ["restoring an earlier unobserved save", "web-host-candidate", (attempts, entry, manifest, { rows, writeTrace }) => {
      rows[3].arguments.save_id = "<save-9>";
      rows[3].result.save_id = "<save-9>";
      writeTrace("synthetic-trace", rows);
    }, /requires redacted private import, Editor commit, save and restore observations/],
    ["unmatched host import evidence", "web-host-candidate", ([run]) => {
      run.host_checkpoints.private_import.launch_alias = "<launch-99>";
    }, /requires redacted private import, Editor commit, save and restore observations/],
    ["a Play commit labeled as an Editor change", "web-host-candidate", (attempts, entry, manifest, { rows, writeTrace }) => {
      rows[1].arguments.action.kind = "play";
      writeTrace("synthetic-trace", rows);
    }, /requires redacted private import, Editor commit, save and restore observations/],
    ["emulated Android", "android-host-candidate", ([run]) => { run.host.physical = false; }, /requires a physical Android observation/],
    ["contradictory Android label", "android-host-candidate", ([run]) => { run.host.device = "Android SDK built for x86"; }, /requires a physical Android observation/],
    ["emulator OS description", "android-host-candidate", ([run]) => { run.host.os = "Android Emulator"; }, /requires a physical Android observation/],
    ["unattested Android device kind", "android-host-candidate", ([run]) => { delete run.host.device_kind; }, /requires a physical Android observation/],
    ["unversioned report", "android-host-candidate", ([run]) => { run.source_report = run.source_report.replace(run.artifact_revision, "main"); }, /revision-pinned public evidence report/],
    ["invalid observation date", "web-host-candidate", ([run]) => { run.observed_on = "2026-02-30"; }, /requires a dated observation/],
    ["same live session in separate traces", "live-model-candidate", ([first, second], entry, manifest, { rows, writeTrace }) => {
      second.trace_id = "second-trace";
      const duplicate = rows.slice(4, 8).map((row) => JSON.parse(JSON.stringify(row).replaceAll(second.trace_session, first.trace_session)));
      second.trace_session = first.trace_session;
      writeTrace(second.trace_id, duplicate);
    }, /three independent completed loops/],
    ["reserialized historical trace", "live-model-candidate", ([run], entry, manifest, { writeTrace }) => {
      const original = manifest.executions.find(({ id }) => id === "issue27-attempt4");
      const trace = manifest.traces.find(({ id }) => id === original.trace_id);
      run.trace_id = "renamed-historical-trace";
      run.trace_session = original.trace_session;
      run.tool_calls = original.tool_calls;
      writeTrace(run.trace_id, readFileSync(join(root, trace.artifact), "utf8") + "\n");
    }, /redacted trace session may belong to only one execution/],
    ["reused private upload across distinct chats and sessions", "live-model-candidate", ([first, second], entry, manifest, { rows, writeTrace }) => {
      const imported = first.host_checkpoints.private_import;
      second.host_checkpoints.private_import = { ...imported, sequence: second.host_checkpoints.private_import.sequence };
      rows[4].arguments.launch_handle = imported.launch_alias;
      writeTrace("synthetic-trace", rows);
    }, /three independent completed loops/],
    ["reused conversation", "live-model-candidate", ([first, second]) => { second.chat_alias = first.chat_alias; }, /three independent completed loops/],
    ["non-string chat alias", "live-model-candidate", ([run]) => { run.chat_alias = [run.chat_alias]; }, /completed actual-model loop/],
    ["noncanonical session alias", "live-model-candidate", ([run]) => { run.trace_session = "<session-01>"; }, /completed actual-model loop/],
    ["mocked model", "live-model-candidate", ([run]) => { run.actual_model = false; }, /completed actual-model loop/],
    ["changed model setting", "live-model-candidate", ([run]) => { run.model_setting = "another setting"; }, /cohort must pin the same model_setting/],
    ["mixed live Node versions", "live-model-candidate", ([run]) => { run.node_version = "24.13.0"; }, /does not match the selected service Node version/],
    ["changed cohort browser version", "live-model-candidate", ([run]) => { run.host.client_version = "2.3.4"; }, /cohort must pin the same client and device configuration/],
    ["omitted failed trial", "live-model-candidate", ([run], entry, manifest) => {
      manifest.executions.push({ ...run, id: "synthetic-omitted", disposition: "failed", hard_failures: 1 });
    }, /account for every recorded cohort attempt/],
  ];
  for (const [name, id, change, expected] of invalidBindings) {
    await t.test("rejects v2 " + name, () => {
      const result = withBoundEvidence(id, change);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, expected);
    });
  }

  const invalid = [
    ["an unknown case", (copy) => { target(copy, "native-relocation").cases.push("A99"); }, /unknown acceptance cases/],
    ["an Android target relabeled as live evidence", (copy) => {
      copy.candidate.source_revision = "704aa150fa2f9c951a5bedd7538935465b2a798f";
      const android = target(copy, "android-host-candidate");
      android.layer = "live_model"; android.cases = ["A39"]; android.status = "passed";
      android.procedure_state = "available";
      android.inputs.forEach((input) => { input.state = "available"; });
      android.evidence_ids = ["A39-issue27-completed-batch"];
    }, /android-host-candidate must retain its evidence layer/],
    ["a narrowed native target case set", (copy) => {
      const native = target(copy, "native-relocation");
      native.cases = native.cases.filter((id) => id !== "A20");
    }, /native-relocation must retain its complete case set/],
    ["a relabeled A41 waiver disposition", (copy) => {
      target(copy, "spoiler-trials-issue26").status = "not_run";
    }, /issue #26 spoiler-trial status must remain waived/],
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
    ["an unpinned external procedure", (copy) => {
      const reference = target(copy, "package-and-install").references.find(({ kind }) => kind === "external_commit");
      reference.revision = "main";
    }, /external procedure is not pinned/],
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
    ["a claimed candidate pass with no candidate", (copy) => {
      copy.candidate.source_revision = null;
      target(copy, "live-model-candidate").status = "passed";
    }, /requires a candidate revision/],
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
      copy.version = "1.0.0";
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
