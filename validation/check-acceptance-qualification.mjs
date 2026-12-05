import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argument = process.argv.slice(2).find((value) => value !== "--json");
const path = argument ? resolve(argument) : resolve(root, "docs/quality/acceptance-qualification.json");
const qualification = JSON.parse(readFileSync(path, "utf8"));
const inventory = JSON.parse(readFileSync(resolve(root, "docs/quality/acceptance-traceability.json"), "utf8"));
const cases = new Map(inventory.cases.map((item) => [item.id, item]));
const evidence = new Map(inventory.cases.flatMap((item) => item.evidence.map((entry) => [entry.evidence_id, entry])));
const statuses = new Set(["not_run", "blocked", "failed", "passed", "waived"]);
const procedureStates = new Set(["available", "partial", "missing"]);
const inputStates = new Set(["available", "needed", "missing", "unknown", "optional"]);
// Both plan versions retain every target's evidence layer and complete case set.
const targetContracts = new Map([
  ["candidate-engine-suite", { layer: "deterministic_engine", cases: ["A11", "A15", "A21", "A25", "A26", "A27", "A28", "A29", "A30", "A34", "A37", "A38", "A42"] }],
  ["native-relocation", { layer: "native_adapter", cases: ["A07", "A17", "A18", "A19", "A20", "A30", "A31", "A32", "A33", "A34"] }],
  ["hardening-and-resource-controls", { layer: "fault_concurrency", cases: ["A11", "A15", "A21", "A25", "A26", "A27", "A28", "A29", "A30", "A34", "A37", "A38", "A42"] }],
  ["package-and-install", { layer: "static", cases: ["A39", "A40", "A42"] }],
  ["compiled-service-restore", { layer: "native_adapter", cases: ["A31", "A33", "A39"] }],
  ["live-model-candidate", { layer: "live_model", cases: ["A01", "A02", "A03", "A04", "A05", "A06", "A07", "A09", "A14", "A22", "A25", "A31", "A33", "A35", "A36", "A37", "A38", "A39"] }],
  ["web-host-candidate", { layer: "host_device", cases: ["A39", "A40", "A42"] }],
  ["desktop-host-candidate", { layer: "host_device", cases: ["A39", "A40", "A42"] }],
  ["android-host-candidate", { layer: "host_device", cases: ["A39", "A40", "A42"] }],
  ["spoiler-trials-issue26", { layer: "live_model", cases: ["A41"] }],
]);
const issue26Waivers = ["A41-hidden-state-live-waiver-issue26", "A41-prior-knowledge-live-waiver-issue26"];
const packagedTargets = new Set(["package-and-install", "compiled-service-restore", "live-model-candidate",
  "web-host-candidate", "desktop-host-candidate", "android-host-candidate"]);
const hostSurfaces = new Map([
  ["web-host-candidate", "chatgpt_web"],
  ["desktop-host-candidate", "chatgpt_desktop"],
  ["android-host-candidate", "chatgpt_android"],
]);
const hostFields = ["client", "client_version", "os", "os_version", "device"];
const layers = new Set(["deterministic_engine", "native_adapter", "fault_concurrency", "static", "live_model", "host_device"]);
const errors = [];
const check = (condition, message) => { if (!condition) errors.push(message); };
const exactRevision = (value) => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const exactDigest = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const nonempty = (value) => typeof value === "string" && value.trim().length > 0;
const exactToolVersion = (value) => typeof value === "string" && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(value);
const matchesAlias = (value, pattern) => typeof value === "string" && pattern.test(value);
function exactDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value + "T");
}
const bindsExecutions = qualification.version === "2.0.0";

check(qualification.version === "1.0.0" || bindsExecutions, "Unsupported qualification version");
check(inventory.version === "1.0.0" && inventory.cases.every((item) => item.status !== "passed"),
  "Traceability v1 cannot report case-level passes");
check(qualification.candidate && typeof qualification.candidate === "object", "Candidate metadata is missing");
const candidate = qualification.candidate ?? {};
check(candidate.source_revision === null || exactRevision(candidate.source_revision), "Candidate source revision must be an exact commit");
for (const field of ["hardening_revision", "packaging_checker_revision", "package_report_revision"]) {
  check(candidate[field] == null || exactRevision(candidate[field]), "Invalid candidate " + field);
}
for (const field of ["node_version", "npm_version"]) {
  check(candidate[field] == null || (typeof candidate[field] === "string" && candidate[field].trim().length > 0), "Invalid candidate " + field);
}
check(candidate.fixture_sha256 == null || (typeof candidate.fixture_sha256 === "string" && /^[0-9a-f]{64}$/.test(candidate.fixture_sha256)), "Invalid candidate fixture_sha256");
for (const field of ["plugin_sha256", "service_sha256", "runtime_build", "adapter_build"]) {
  check(candidate[field] === null || (typeof candidate[field] === "string" && /^[0-9a-f]{64}$/.test(candidate[field])), `Invalid candidate ${field}`);
}
const executions = new Map();
const traces = new Map((inventory.traces ?? []).map((trace) => [trace.id, trace]));
if (bindsExecutions) {
  const traceSessions = new Set();
  for (const execution of inventory.executions ?? []) {
    check(nonempty(execution.id) && !executions.has(execution.id), "Execution IDs must be unique nonempty strings");
    executions.set(execution.id, execution);
    if (execution.trace_id) {
      const traceDigest = traces.get(execution.trace_id)?.sha256;
      const sessionKey = JSON.stringify([traceDigest, execution.trace_session]);
      check(exactDigest(traceDigest) && nonempty(execution.trace_session), "Execution " + execution.id + " lacks a trace session");
      check(!traceSessions.has(sessionKey), "A redacted trace session may belong to only one execution");
      traceSessions.add(sessionKey);
    }
  }
}

function hasPinnedReport(execution) {
  if (!exactRevision(execution.artifact_revision) || !nonempty(execution.source_report)) return false;
  const base = "https://github.com/dhar174/zmachine_if_remix_plugin/blob/" + execution.artifact_revision + "/";
  if (!execution.source_report.startsWith(base)) return false;
  const path = execution.source_report.slice(base.length);
  return /^docs\/evidence\/[A-Za-z0-9_./-]+\.md(?:#[a-z0-9-]+)?$/.test(path) && !path.split("/").includes("..");
}

function checkHost(execution, expectedSurface, label) {
  const host = execution.host;
  const observedClient = host && host.surface === expectedSurface &&
    hostFields.every((field) => nonempty(host[field]));
  check(execution.actual_host === true && observedClient,
    label + " requires an exact " + expectedSurface + " client observation from the actual host");
  if (expectedSurface === "chatgpt_android") {
    const emulated = /\b(?:emulat\w*|simulat\w*|virtual device|android sdk built for)\b/i.test(host?.device);
    check(host?.physical === true && host.device_kind === "physical" && /^android(?:\s|$)/i.test(host.os) && !emulated,
      label + " requires a physical Android observation without an emulator identity");
  }
}

function checkHostCommitEvidence(execution, label) {
  const checkpoints = execution.host_checkpoints;
  check(matchesAlias(checkpoints?.private_import, /^<upload-[1-9]\d*>$/) &&
    matchesAlias(checkpoints?.editor_commit, /^<receipt-[1-9]\d*>$/) &&
    matchesAlias(checkpoints?.restore, /^<generation-[1-9]\d*>$/),
  label + " requires redacted private import, Editor commit and restore observations");
}

function checkPackagedExecution(target, execution, attemptIds) {
  const label = target.id + " execution " + execution.id;
  check(execution.qualification_target === target.id, label + " is assigned to a different qualification target");
  check(execution.tested_revision === candidate.source_revision && hasPinnedReport(execution),
    label + " requires the selected source and a revision-pinned public evidence report");
  check(exactDate(execution.observed_on), label + " requires a dated observation");
  const identities = [
    ["fixture_sha256", "fixture_sha256"],
    ["runtime_build", "runtime_build"],
    ["adapter_revision", "adapter_build"],
    ["service_archive_sha256", "service_sha256"],
  ];
  if (target.id !== "compiled-service-restore") identities.push(["plugin_archive_sha256", "plugin_sha256"]);
  for (const [observed, selected] of identities) {
    check(exactDigest(candidate[selected]) && execution[observed] === candidate[selected],
      label + " does not match candidate " + selected);
  }
  check(exactToolVersion(candidate.node_version) && execution.node_version === candidate.node_version,
    label + " does not match the selected service Node version");
  if (target.id === "package-and-install") {
    check(exactToolVersion(candidate.npm_version) && execution.npm_version === candidate.npm_version &&
      exactRevision(candidate.packaging_checker_revision) &&
      execution.checker_revision === candidate.packaging_checker_revision,
    label + " does not match the selected package checker revision and npm version");
  }
  const surface = hostSurfaces.get(target.id);
  if (surface) {
    checkHost(execution, surface, label);
    if (execution.disposition === "passed") checkHostCommitEvidence(execution, label);
  }

  if (target.id === "live-model-candidate") {
    check(execution.cohort_id === target.cohort_id && attemptIds.includes(execution.id),
      label + " is outside the selected cohort");
    check(nonempty(execution.model) && nonempty(execution.model_setting) && nonempty(execution.skill_release),
      label + " requires the displayed model, setting and skill release");
    const observedSurface = execution.host?.surface;
    check([...hostSurfaces.values()].includes(observedSurface), label + " requires an actual ChatGPT surface");
    checkHost(execution, observedSurface, label);
    if (execution.disposition === "passed") {
      const trace = traces.get(execution.trace_id);
      check(execution.actual_model === true && execution.full_loop === true && exactDigest(execution.policy_sha256) &&
        Number.isInteger(execution.tool_calls) && execution.tool_calls > 0 &&
        exactDigest(trace?.sha256) && matchesAlias(execution.trace_session, /^<session-[1-9]\d*>$/) &&
        matchesAlias(execution.chat_alias, /^<chat-[1-9]\d*>$/) && matchesAlias(execution.upload_alias, /^<upload-[1-9]\d*>$/),
      label + " requires a completed actual-model loop and tool and policy evidence in a redacted trace");
    }
  }
}

function checkPackagedEvidence(target) {
  const cohort = target.id === "live-model-candidate"
    ? [...executions.values()].filter((entry) => entry.qualification_target === target.id && entry.cohort_id === target.cohort_id)
    : [];
  const attemptIds = Array.isArray(target.attempt_ids) ? target.attempt_ids : [];
  if (target.id === "live-model-candidate") {
    check(nonempty(target.cohort_id) && attemptIds.length === cohort.length &&
      cohort.length > 0 && new Set(attemptIds).size === cohort.length && cohort.every((entry) => attemptIds.includes(entry.id)),
    target.id + " must account for every recorded cohort attempt");
    for (const entry of cohort) {
      check(["partial", "passed", "blocked", "failed"].includes(entry.disposition),
        target.id + " cohort includes an unattempted trial");
      checkPackagedExecution(target, entry, attemptIds);
    }
    const cohortFields = ["model", "model_setting", "skill_release", "prompt_sha256", "policy_intent_sha256"];
    for (const field of cohortFields) {
      const expected = cohort[0]?.[field];
      check((field.endsWith("sha256") ? exactDigest(expected) : nonempty(expected)) &&
        cohort.every((entry) => entry[field] === expected), target.id + " cohort must pin the same " + field);
    }
    const firstHost = cohort[0]?.host;
    check(firstHost && cohort.every((entry) => ["surface", ...hostFields]
      .every((field) => entry.host?.[field] === firstHost[field])),
    target.id + " cohort must pin the same client and device configuration");
    if (target.status === "passed") {
      const completed = cohort.filter((entry) => entry.disposition === "passed");
      // Batch redaction must use the same aliases across all trace files and reports in the cohort.
      const independent = ["chat_alias", "upload_alias", "trace_session"]
        .every((field) => new Set(completed.map((entry) => entry[field])).size === completed.length);
      check(completed.length >= 3 &&
        independent && cohort.every((entry) => entry.hard_failures === 0),
      target.id + " requires three independent completed loops and zero recorded hard failures");
    }
  }
  const checked = new Set(cohort.map((entry) => entry.id));
  for (const id of target.evidence_ids ?? []) {
    const executionIds = evidence.get(id)?.execution_ids;
    check(Array.isArray(executionIds) && executionIds.length > 0 && new Set(executionIds).size === executionIds.length,
      target.id + " evidence " + id + " requires distinct execution references");
    for (const executionId of Array.isArray(executionIds) ? executionIds : []) {
      const execution = executions.get(executionId);
      check(execution?.disposition === target.status, target.id + " evidence " + id + " cites an execution without the claimed outcome");
      if (execution && !checked.has(executionId)) {
        checkPackagedExecution(target, execution, attemptIds);
        checked.add(executionId);
      }
    }
  }
}

check(Array.isArray(qualification.targets) && qualification.targets.length === targetContracts.size,
  "The qualification plan requires exactly ten targets");
const ids = new Set();
for (const target of qualification.targets ?? []) {
  check(typeof target.id === "string" && !ids.has(target.id), "Target IDs must be unique strings");
  ids.add(target.id);
  check(targetContracts.has(target.id), "Unknown qualification target " + target.id);
  const contract = targetContracts.get(target.id);
  if (contract) {
    check(target.layer === contract.layer, target.id + " must retain its evidence layer");
    check(Array.isArray(target.cases) && target.cases.length === contract.cases.length &&
      new Set(target.cases).size === contract.cases.length && target.cases.every((id) => contract.cases.includes(id)),
    target.id + " must retain its complete case set");
  }
  check(bindsExecutions || target.status !== "passed" || !packagedTargets.has(target.id),
    target.id + " cannot claim a pass in qualification v1 without execution-bound package and host evidence");
  check(layers.has(target.layer), `${target.id} has an invalid evidence layer`);
  check(statuses.has(target.status), `${target.id} has an invalid disposition`);
  check(procedureStates.has(target.procedure_state), `${target.id} has an invalid procedure state`);
  check(Array.isArray(target.cases) && target.cases.length > 0 &&
    new Set(target.cases).size === target.cases.length && target.cases.every((id) => cases.has(id)),
    `${target.id} refers to unknown acceptance cases`);
  check(Array.isArray(target.commands) && target.commands.every((command) => typeof command === "string" && command.length > 0),
    `${target.id} commands must be nonempty strings`);
  check(Array.isArray(target.inputs) && target.inputs.length > 0, `${target.id} requires an input inventory`);
  check(typeof target.gap === "string" && target.gap.length > 0, `${target.id} requires a qualification gap`);
  check(Array.isArray(target.references) && target.references.length > 0, `${target.id} requires procedure references`);
  for (const reference of target.references ?? []) {
    if (reference.kind === "local") {
      const source = resolve(root, reference.path);
      check(source.startsWith(root + sep) && existsSync(source), `${target.id} local procedure is unavailable`);
    } else if (reference.kind === "external_commit") {
      check(exactRevision(reference.revision) && typeof reference.path === "string" &&
        reference.path.length > 0 && !reference.path.startsWith("/") && !reference.path.split("/").includes(".."),
      `${target.id} external procedure is not pinned`);
    } else {
      check(reference.kind === "issue" && Number.isInteger(reference.number) && reference.number > 0,
        `${target.id} has an invalid procedure reference`);
    }
  }
  for (const input of target.inputs ?? []) {
    check(typeof input.name === "string" && input.name.length > 0 && inputStates.has(input.state),
      `${target.id} has an invalid required input`);
  }
  if (target.status === "blocked") {
    check(target.inputs?.some((input) => input.state === "missing"), `${target.id} requires a specific missing input`);
  }
  if (target.status === "passed" || target.status === "failed") {
    check(exactRevision(candidate.source_revision), `${target.id} requires a candidate revision for its result`);
    check(Array.isArray(target.evidence_ids) && target.evidence_ids.length > 0, `${target.id} requires result evidence`);
    const eligible = new Set((target.cases ?? []).flatMap((id) => cases.get(id)?.evidence.map((entry) => entry.evidence_id) ?? []));
    for (const id of target.evidence_ids ?? []) {
      const record = evidence.get(id);
      check(eligible.has(id) && record?.layer === target.layer && record.disposition === target.status &&
        record.tested_revision === candidate.source_revision,
        `${target.id} evidence does not prove the selected candidate`);
    }
  }
  if (bindsExecutions && packagedTargets.has(target.id) && ["passed", "failed"].includes(target.status)) {
    checkPackagedEvidence(target);
  }
  if (target.status === "passed") {
    check(target.procedure_state === "available" && target.inputs?.every((input) => ["available", "optional"].includes(input.state)),
      `${target.id} cannot pass with an incomplete procedure or missing inputs`);
    for (const caseId of target.cases ?? []) {
      const records = cases.get(caseId)?.evidence ?? [];
      check(records.some((record) => target.evidence_ids?.includes(record.evidence_id) &&
        record.disposition === "passed" && record.layer === target.layer && record.tested_revision === candidate.source_revision),
      `${target.id} has no candidate pass evidence for ${caseId}`);
    }
    if (!bindsExecutions && target.layer === "host_device") {
      const host = target.host_observation;
      check(typeof host?.client === "string" && typeof host?.os === "string" && typeof host?.device === "string",
        `${target.id} requires an actual host observation`);
      check(/^[0-9a-f]{64}$/.test(candidate.plugin_sha256) && /^[0-9a-f]{64}$/.test(candidate.service_sha256),
        `${target.id} requires exact package digests`);
      if (target.id === "android-host-candidate") check(host?.physical === true, "Android support requires a physical device observation");
    }
  }
  if (target.id === "spoiler-trials-issue26") {
    check(target.status === "waived", "The issue #26 spoiler-trial status must remain waived");
    const records = cases.get("A41")?.evidence ?? [];
    check(Array.isArray(target.waiver_evidence_ids) && target.waiver_evidence_ids.length === issue26Waivers.length &&
      issue26Waivers.every((id) => {
        const matching = records.filter((entry) => entry.evidence_id === id);
        return target.waiver_evidence_ids.includes(id) && matching.length === 1 &&
          matching[0].disposition === "waived" && matching[0].layer === "live_model";
      }),
    "Both issue #26 spoiler waivers must remain visible and waived");
  }
  if (target.status === "waived") {
    const eligible = new Set((target.cases ?? []).flatMap((id) => cases.get(id)?.evidence.map((entry) => entry.evidence_id) ?? []));
    check(Array.isArray(target.waiver_evidence_ids) && target.waiver_evidence_ids.length > 0 &&
      target.waiver_evidence_ids.every((id) => eligible.has(id) && evidence.get(id)?.disposition === "waived"),
    `${target.id} requires recorded waiver evidence`);
    if (target.id === "spoiler-trials-issue26") {
      check(["A41-hidden-state-live-waiver-issue26", "A41-prior-knowledge-live-waiver-issue26"]
        .every((id) => target.waiver_evidence_ids?.includes(id)), "Both issue #26 spoiler waivers must remain visible");
    }
  }
}

for (const id of targetContracts.keys()) check(ids.has(id), "Required target " + id + " is missing");

if (errors.length) {
  for (const error of errors) console.error(error);
  process.exitCode = 1;
} else {
  const summary = {
    candidate_revision: candidate.source_revision,
    case_dispositions: Object.fromEntries([...new Set(inventory.cases.map((item) => item.status))]
      .sort().map((status) => [status, inventory.cases.filter((item) => item.status === status).length])),
    targets: qualification.targets.map((target) => ({
      id: target.id,
      status: target.status,
      procedure_state: target.procedure_state,
      unresolved_inputs: target.inputs.filter((input) => !["available", "optional"].includes(input.state)).map((input) => input.name),
      gap: target.gap,
    })),
  };
  if (process.argv.includes("--json")) console.log(JSON.stringify(summary, null, 2));
  else {
    console.log(`Candidate: ${summary.candidate_revision ?? "not selected"}`);
    console.log(`Cases: ${Object.entries(summary.case_dispositions).map(([status, count]) => `${count} ${status}`).join(", ")}`);
    for (const target of summary.targets) {
      console.log(`${target.id}: ${target.status}; procedure ${target.procedure_state}; ${target.unresolved_inputs.length} unresolved inputs`);
    }
  }
}
