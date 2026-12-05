import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = process.argv[2] ? resolve(process.argv[2]) : resolve(root, "docs/quality/acceptance-traceability.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const matrix = readFileSync(resolve(root, "docs/quality/acceptance-matrix.md"), "utf8");
const rows = [...matrix.matchAll(/^\| (A\d{2}) \| (.*?) \| (.*?) \|$/gm)];
// Primary owners from the acceptance ownership map in issue #31.
const owners = [23, 23, 16, 16, 16, 16, 16, 16, 15, 20, 17, 17, 20, 20,
  20, 20, 28, 28, 28, 28, 24, 25, 20, 20, 18, 18, 18, 21, 21, 18, 21, 21,
  21, 21, 26, 23, 17, 17, 27, 22, 26, 22];
const caseStatuses = new Set(["not_run", "partial", "passed", "blocked", "failed"]);
const evidenceStatuses = new Set(["not_run", "partial", "passed", "blocked", "failed", "waived"]);
const layers = new Set(["deterministic_engine", "native_adapter", "live_model", "host_device", "static", "fault_concurrency"]);
const versionFields = ["fixture_sha256", "policy_sha256", "runtime_revision", "adapter_revision", "model", "skill_release"];
const errors = [];
const check = (condition, message) => { if (!condition) errors.push(message); };

const traces = new Map();
for (const trace of manifest.traces ?? []) {
  check(typeof trace.id === "string" && !traces.has(trace.id), "Trace IDs must be unique strings");
  const path = resolve(root, trace.artifact);
  if (!path.startsWith(root + sep) || !existsSync(path)) {
    check(false, `Trace ${trace.id} is unavailable`);
    continue;
  }
  const bytes = readFileSync(path);
  check(createHash("sha256").update(bytes).digest("hex") === trace.sha256, `Trace ${trace.id} digest differs`);
  const rows = bytes.toString("utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
  check(rows.length === trace.rows && rows[0]?.sequence === trace.first_sequence &&
    rows.at(-1)?.sequence === trace.last_sequence &&
    rows.every((row, index) => row.sequence === trace.first_sequence + index),
  `Trace ${trace.id} has missing or unordered rows`);
  traces.set(trace.id, rows);
}

const sessionFor = (row) => row.arguments?.session_id ?? row.arguments?.target?.session_id ??
  row.result?.context?.head?.session_id ?? row.result?.receipt?.session_id ?? row.result?.head?.session_id;
const executions = new Map();
for (const execution of manifest.executions ?? []) {
  check(typeof execution.id === "string" && !executions.has(execution.id), "Execution IDs must be unique strings");
  check(/^[0-9a-f]{40}$/.test(execution.tested_revision), `Execution ${execution.id} requires an exact tested commit`);
  for (const field of ["checker_revision", "scanner_revision", "artifact_revision", "source_report_revision"]) {
    if (execution[field] !== undefined && execution[field] !== null) {
      check(/^[0-9a-f]{40}$/.test(execution[field]), `Execution ${execution.id} has an invalid ${field}`);
    }
  }
  check(evidenceStatuses.has(execution.disposition), `Execution ${execution.id} has an invalid disposition`);
  if (execution.policy_sha256 != null) {
    check(/^[0-9a-f]{64}$/.test(execution.policy_sha256), `Execution ${execution.id} has an invalid policy digest`);
  }
  if (execution.local_driver_sha256 != null) {
    check(typeof execution.local_driver_sha256 === "string" && /^[0-9a-f]{64}$/.test(execution.local_driver_sha256),
      `Execution ${execution.id} has an invalid local driver digest`);
  }
  if (execution.trace_id) {
    const rows = traces.get(execution.trace_id);
    check(Boolean(rows), `Execution ${execution.id} refers to an unavailable trace`);
    if (rows) {
      const ownRows = rows.filter((row) => sessionFor(row) === execution.trace_session);
      check(ownRows.length === execution.tool_calls, `Execution ${execution.id} tool count differs`);
      check(new Set(ownRows.map((row) => row.tool)).size === execution.tool_count,
        `Execution ${execution.id} tool inventory differs`);
    }
  }
  executions.set(execution.id, execution);
}

check(rows.length === 42, `Matrix has ${rows.length} rows instead of 42`);
check(manifest.version === "1.0.0", "Unsupported acceptance traceability version");
check(Array.isArray(manifest.cases) && manifest.cases.length === 42, "Manifest must have exactly 42 cases");
check(/^[0-9a-f]{40}$/.test(manifest.baseline), "Baseline must be an exact commit SHA");
const sameMembers = (actual, expected) => Array.isArray(actual) && actual.length === expected.length &&
  new Set(actual).size === expected.length && expected.every((value) => actual.includes(value));
const historical27 = [
  { id: "issue27-attempt1", attempt: 1, disposition: "blocked", tested_revision: "25ca9534fa9d46bd94384530701021a153fd7c3e", tool_calls: 0, reason: "ChatGPT connector authentication expired before fixture invocation", a39_result: "Connector authentication failed before the fixture received a call." },
  { id: "issue27-attempt2", attempt: 2, disposition: "blocked", tested_revision: "1275913be4c910a1a9068f62752d1633e7eb05a6", tool_calls: 4, reason: "Independent browser authentication failed before subset preview could issue a candidate", a39_result: "The independent browser returned BROWSER_AUTH_REQUIRED before a candidate or active head existed." },
  { id: "issue27-attempt3", attempt: 3, disposition: "passed", tested_revision: "704aa150fa2f9c951a5bedd7538935465b2a798f", tool_calls: 251 },
  { id: "issue27-attempt4", attempt: 4, disposition: "passed", tested_revision: "704aa150fa2f9c951a5bedd7538935465b2a798f", tool_calls: 242 },
  { id: "issue27-attempt5", attempt: 5, disposition: "passed", tested_revision: "704aa150fa2f9c951a5bedd7538935465b2a798f", tool_calls: 245 },
];
check(sameMembers(manifest.issue27?.blocked_attempts, [1, 2]) &&
  sameMembers(manifest.issue27?.completed_attempts, [3, 4, 5]) &&
  manifest.issue27?.artifact_revision === "5210d180f58a577feb40e9022a2e8818be289562" &&
  manifest.issue27?.merge_revision === "64b7733b03358deb1bff8e33d54bbeec363b3a9a",
"The historical issue #27 cohort must retain five starts, three completed loops and two authentication stops");
for (const expected of historical27) {
  const actual = executions.get(expected.id);
  check(Boolean(actual) && actual.attempt === expected.attempt && actual.disposition === expected.disposition &&
    actual.tested_revision === expected.tested_revision && actual.tool_calls === expected.tool_calls &&
    (expected.reason === undefined || actual.reason === expected.reason),
  "The historical issue #27 execution " + expected.id + " is missing or changed");
}
const a39 = manifest.cases?.find((item) => item.id === "A39");
for (const expected of historical27.slice(0, 2)) {
  const matches = a39?.evidence?.filter((entry) => entry.evidence_id === "A39-" + expected.id) ?? [];
  check(matches.length === 1 && matches[0].layer === "live_model" && matches[0].disposition === "blocked" &&
    matches[0].tested_revision === expected.tested_revision && matches[0].result === expected.a39_result &&
    matches[0].artifact_revision === manifest.issue27?.artifact_revision &&
    sameMembers(matches[0].execution_ids, [expected.id]),
  "The historical issue #27 A39 authentication-stop record for " + expected.id + " is missing or changed");
}
const completed39 = a39?.evidence?.filter((entry) => entry.evidence_id === "A39-issue27-completed-batch") ?? [];
const completedIds = historical27.slice(2).map((entry) => entry.id);
check(completed39.length === 1 && completed39[0].layer === "live_model" && completed39[0].disposition === "passed" &&
  completed39[0].tested_revision === historical27[2].tested_revision &&
  completed39[0].artifact_revision === manifest.issue27?.artifact_revision &&
  sameMembers(completed39[0].execution_ids, completedIds) &&
  sameMembers(completed39[0].observations?.map((entry) => entry.execution_id), completedIds) &&
  completed39[0].result?.attempted === 3 && completed39[0].result?.completed === 3 &&
  completed39[0].result?.observed_authentication_privacy_or_state_integrity_failures === 0,
"The historical issue #27 A39 completed-batch record must retain all three observed loops");
const a41 = manifest.cases?.find((item) => item.id === "A41");
for (const id of ["A41-hidden-state-live-waiver-issue26", "A41-prior-knowledge-live-waiver-issue26"]) {
  const matches = a41?.evidence?.filter((entry) => entry.evidence_id === id) ?? [];
  check(matches.length === 1 && matches[0].layer === "live_model" && matches[0].disposition === "waived" &&
    matches[0].tested_revision === null && matches[0].result?.submitted === 0 && matches[0].result?.planned === 3,
  "The original issue #26 A41 waiver " + id + " must remain waived and unrun");
}
if (manifest.issue30?.prior_unstable_run) {
  const prior = manifest.issue30.prior_unstable_run;
  check(prior.disposition === "failed" && prior.tested_revision === null &&
    /^[0-9a-f]{40}$/.test(prior.base_revision) && prior.source_state === "modified during execution" &&
    prior.passed === 155 && prior.failed === 1 && typeof prior.failure === "string" && prior.failure.length > 0,
  "The unstable hardening run must retain its failure and uncommitted-source provenance");
}
if (manifest.issue30?.provisional_composition) {
  const composition = manifest.issue30.provisional_composition;
  check(/^[0-9a-f]{40}$/.test(composition.tree_sha1) && composition.commit_revision === null &&
    Array.isArray(composition.source_revisions) && composition.source_revisions.length === 2 &&
    composition.source_revisions.every((revision) => /^[0-9a-f]{40}$/.test(revision)),
  "The provisional hardening composition must retain its tree and source revisions");
}
if (manifest.issue30?.guarded_composition) {
  const composition = manifest.issue30.guarded_composition;
  const selected = executions.get("issue30-guarded-composition");
  const full = executions.get("issue30-guarded-full-suite");
  const revision = (value) => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
  check(revision(composition.tested_revision) && revision(composition.report_revision) &&
    composition.tested_revision !== composition.report_revision &&
    selected?.tested_revision === composition.tested_revision && selected.disposition === "passed" &&
    selected.focused_tests_passed === 16 && selected.selection_expression === null &&
    full?.tested_revision === composition.report_revision && full.disposition === "passed" &&
    full.tests_passed === 171 && full.tests_failed === 0 && full.tests_skipped === 0 &&
    composition.hosted_checks?.revision === composition.report_revision &&
    composition.hosted_checks?.passed === 15 && composition.hosted_checks?.total === 15,
  "The provisional hardening composition must retain separate focused and full-suite revisions");
}
if (manifest.issue29?.accepted) {
  const accepted = manifest.issue29.accepted;
  const regression = manifest.issue29.regression;
  const revision = (value) => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
  check(manifest.issue29.disposition === "merged" && revision(accepted.tested_revision) &&
    revision(accepted.merge_revision) && revision(accepted.matching_tree_sha1) &&
    accepted.merge_revision !== accepted.tested_revision &&
    accepted.hosted_checks?.revision === accepted.tested_revision &&
    accepted.hosted_checks?.passed === 15 && accepted.hosted_checks?.total === 15,
  "The accepted native component must retain distinct tested and merge revisions with its hosted result");
  check(regression && revision(regression.tested_revision) && regression.failed_hosted_jobs === 4 &&
    regression.fix_revision === accepted.tested_revision &&
    executions.get("issue29-timed-continuation-regression")?.disposition === "failed" &&
    executions.get("issue29-timed-continuation-regression")?.tested_revision === regression.tested_revision &&
    manifest.cases?.find((item) => item.id === "A34")?.evidence?.some((entry) =>
      entry.evidence_id === "A34-issue29-timed-continuation-regression" &&
      entry.disposition === "failed" && entry.tested_revision === regression.tested_revision),
  "The native timed-continuation regression and its distinct fix must remain recorded");
}
const ids = new Set();
const evidenceIds = new Set();
for (const [index, item] of (manifest.cases ?? []).entries()) {
  const expectedId = `A${String(index + 1).padStart(2, "0")}`;
  const row = rows[index];
  check(item.id === expectedId && !ids.has(item.id), `Unexpected or duplicate case ${item.id}`);
  ids.add(item.id);
  check(row?.[1] === item.id && row?.[2] === item.scenario && row?.[3] === item.expected,
    `${item.id} differs from the acceptance matrix`);
  check(item.owner?.issue === owners[index], `${item.id} has the wrong primary owner`);
  check(caseStatuses.has(item.status), `${item.id} has an invalid case status`);
  check(typeof item.qualification_gap === "string" && item.qualification_gap.length > 0,
    `${item.id} must describe its remaining qualification`);
  check(Array.isArray(item.evidence), `${item.id} evidence must be an array`);
  if (item.status === "partial" || item.status === "passed") {
    check(item.evidence?.length > 0, `${item.id} requires evidence for its case status`);
  }
  // V1 has no case-specific completion contract; a passing component is not a complete case.
  check(item.status !== "passed", item.id + " cannot claim a case-level pass in traceability v1");
  for (const evidence of item.evidence ?? []) {
    check(typeof evidence.evidence_id === "string" && !evidenceIds.has(evidence.evidence_id),
      `${item.id} has a missing or duplicate evidence ID`);
    evidenceIds.add(evidence.evidence_id);
    check(layers.has(evidence.layer), `${item.id} has an invalid evidence layer`);
    check(evidenceStatuses.has(evidence.disposition), `${item.id} has an invalid evidence disposition`);
    check(versionFields.every((field) => Object.hasOwn(evidence, field) &&
      (evidence[field] === null || typeof evidence[field] === "string")), `${item.id} has missing or invalid version fields`);
    check(evidence.artifact_revision === null || /^[0-9a-f]{40}$/.test(evidence.artifact_revision),
      `${item.id} has an invalid artifact revision`);
    if (evidence.source_artifact !== undefined) {
      const prefix = `https://github.com/dhar174/zmachine_if_remix_plugin/blob/${evidence.source_artifact_revision}/`;
      check(/^[0-9a-f]{40}$/.test(evidence.source_artifact_revision) &&
        evidence.source_artifact.startsWith(prefix), `${item.id} has an unpinned source artifact`);
    }
    check(typeof evidence.artifact === "string", `${item.id} is missing its evidence artifact`);
    if (typeof evidence.artifact === "string") {
      const artifact = resolve(root, evidence.artifact.split("#")[0]);
      check(artifact.startsWith(root + sep) && existsSync(artifact), `${item.id} artifact is unavailable`);
    }
    if (["partial", "passed", "failed", "blocked"].includes(evidence.disposition)) {
      check(/^[0-9a-f]{40}$/.test(evidence.tested_revision), `${item.id} requires the exact tested commit`);
      check(typeof evidence.procedure === "string" && evidence.procedure.length > 0,
        `${item.id} requires a reproducible procedure`);
    }
    for (const id of evidence.execution_ids ?? []) {
      const execution = executions.get(id);
      check(Boolean(execution), `${item.id} refers to an unknown execution`);
      if (execution) {
        check(execution.tested_revision === evidence.tested_revision, `${item.id} revision differs from ${id}`);
        for (const field of versionFields) {
          if (evidence[field] !== null && execution[field] !== undefined) {
            check(evidence[field] === execution[field], `${item.id} ${field} differs from ${id}`);
          }
        }
        if (evidence.disposition === "passed") {
          check(execution.disposition === "passed", `${item.id} passing evidence includes a non-passing execution`);
        }
      }
    }
    for (const observation of evidence.observations ?? []) {
      const execution = executions.get(observation.execution_id);
      const rows = execution && traces.get(execution.trace_id);
      check(Boolean(execution && rows), `${item.id} observation has no trace`);
      check(evidence.execution_ids?.includes(observation.execution_id), `${item.id} observation references an unlisted execution`);
      for (const sequence of observation.sequences ?? []) {
        check(Boolean(rows?.some((row) => row.sequence === sequence && sessionFor(row) === execution.trace_session)),
          `${item.id} references a missing or foreign-session trace sequence`);
      }
    }
  }
}

if (errors.length) {
  for (const error of errors) console.error(error);
  process.exitCode = 1;
} else {
  console.log(`Validated ${manifest.cases.length} acceptance cases and ${evidenceIds.size} evidence records.`);
}
