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
// Version 1.0.0 fixes each target to its evidence layer and entire acceptance-case set.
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
// V1 cannot bind a candidate package and actual host/device to each cited execution.
const unpromotableV1 = new Set(["package-and-install", "compiled-service-restore", "live-model-candidate",
  "web-host-candidate", "desktop-host-candidate", "android-host-candidate"]);
const layers = new Set(["deterministic_engine", "native_adapter", "fault_concurrency", "static", "live_model", "host_device"]);
const errors = [];
const check = (condition, message) => { if (!condition) errors.push(message); };
const exactRevision = (value) => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);

check(qualification.version === "1.0.0", "Unsupported qualification version");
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
check(Array.isArray(qualification.targets) && qualification.targets.length === targetContracts.size,
  "Version 1.0.0 requires exactly ten qualification targets");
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
  check(target.status !== "passed" || !unpromotableV1.has(target.id),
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
  if (target.status === "passed") {
    check(target.procedure_state === "available" && target.inputs?.every((input) => ["available", "optional"].includes(input.state)),
      `${target.id} cannot pass with an incomplete procedure or missing inputs`);
    for (const caseId of target.cases ?? []) {
      const records = cases.get(caseId)?.evidence ?? [];
      check(records.some((record) => target.evidence_ids?.includes(record.evidence_id) &&
        record.disposition === "passed" && record.layer === target.layer && record.tested_revision === candidate.source_revision),
      `${target.id} has no candidate pass evidence for ${caseId}`);
    }
    if (target.layer === "host_device") {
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
