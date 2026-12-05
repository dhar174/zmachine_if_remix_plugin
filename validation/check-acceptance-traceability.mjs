import { existsSync, readFileSync } from "node:fs";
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
const evidenceStatuses = new Set(["not_run", "passed", "blocked", "failed", "waived"]);
const layers = new Set(["deterministic_engine", "native_adapter", "live_model", "host_device", "static", "fault_concurrency"]);
const versionFields = ["fixture_sha256", "policy_sha256", "runtime_revision", "adapter_revision", "model", "skill_release"];
const errors = [];
const check = (condition, message) => { if (!condition) errors.push(message); };

check(rows.length === 42, `Matrix has ${rows.length} rows instead of 42`);
check(Array.isArray(manifest.cases) && manifest.cases.length === 42, "Manifest must have exactly 42 cases");
check(/^[0-9a-f]{40}$/.test(manifest.baseline), "Baseline must be an exact commit SHA");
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
  if (item.status === "passed") {
    check(item.evidence?.some((entry) => entry.disposition === "passed"), `${item.id} has no passing evidence`);
  }
  for (const evidence of item.evidence ?? []) {
    check(typeof evidence.evidence_id === "string" && !evidenceIds.has(evidence.evidence_id),
      `${item.id} has a missing or duplicate evidence ID`);
    evidenceIds.add(evidence.evidence_id);
    check(layers.has(evidence.layer), `${item.id} has an invalid evidence layer`);
    check(evidenceStatuses.has(evidence.disposition), `${item.id} has an invalid evidence disposition`);
    check(versionFields.every((field) => Object.hasOwn(evidence, field) &&
      (evidence[field] === null || typeof evidence[field] === "string")), `${item.id} has missing or invalid version fields`);
    check(typeof evidence.artifact === "string", `${item.id} is missing its evidence artifact`);
    if (typeof evidence.artifact === "string") {
      const artifact = resolve(root, evidence.artifact.split("#")[0]);
      check(artifact.startsWith(root + sep) && existsSync(artifact), `${item.id} artifact is unavailable`);
    }
    if (evidence.disposition === "passed" || evidence.disposition === "failed") {
      check(/^[0-9a-f]{40}$/.test(evidence.tested_revision), `${item.id} requires the exact tested commit`);
      check(typeof evidence.procedure === "string" && evidence.procedure.length > 0,
        `${item.id} requires a reproducible procedure`);
    }
  }
}

if (errors.length) {
  for (const error of errors) console.error(error);
  process.exitCode = 1;
} else {
  console.log(`Validated ${manifest.cases.length} acceptance cases and ${evidenceIds.size} evidence records.`);
}
