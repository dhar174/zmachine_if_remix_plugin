import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Json } from "../contracts.ts";
import { failure, ok } from "../turn/contracts.ts";
import {
  checkpointMemory, checkpointView, entityId, matchesCurrentNativeAdapter, nativeIdentity, nativeStory, objects,
  priorFixtureAdapter, priorInspectionAdapter, priorRelocationAdapter, validateCheckpoint,
} from "./checkpoint.ts";
import { publicProjection } from "./fixture-rules.ts";

type Identity = {
  story_sha256: string;
  runtime_build: string;
  adapter_build: string;
  checkpoint_format: string;
};
type Knowledge<T> = { state: "known"; value: T } | { state: "unknown" };

const unknown = { state: "unknown" } as const;
const namespacedId = (number: number) => `native:${nativeStory}:${number}`;
// The base adapter identity predates this optional inspector module.
const inspectorBuild = createHash("sha256").update(readFileSync(new URL(import.meta.url))).digest("hex");

/**
 * Lookup is keyed to the running adapter's identity, not to a title, release
 * label, or a caller-supplied declaration of support.
 */
export function lookupFixtureCapability(identity: Identity, operation: string, boundary: string) {
  let current: ReturnType<typeof nativeIdentity>;
  try {
    current = nativeIdentity();
  } catch {
    return failure("CAPABILITY_MISSING", "The pinned native implementation cannot be verified.");
  }
  if (identity.story_sha256 !== nativeStory || identity.runtime_build !== current.runtime_build ||
      (!matchesCurrentNativeAdapter(identity.adapter_build) && identity.adapter_build !== priorFixtureAdapter &&
        identity.adapter_build !== priorInspectionAdapter && identity.adapter_build !== priorRelocationAdapter) ||
      identity.checkpoint_format !== current.checkpoint_format ||
      operation !== "inspect.visible_objects" || (boundary !== "line" && boundary !== "character")) {
    return failure("CAPABILITY_MISSING", "This native inspection is outside verified capability coverage.");
  }
  return ok({
    id: "capability:fixture-visible-object-inspection" as const,
    operation: "inspect.visible_objects" as const,
    identity: { ...current, adapter_build: identity.adapter_build },
    inspector_build: inspectorBuild,
    supported_boundaries: ["line", "character"] as ("line" | "character")[],
    preconditions: ["validated fixture checkpoint", "owner-authorized committed session", "exact current head", "current-scene visibility"],
    read_set: ["visible object identity and label", "visible structural parent", "authorized Editor mapped attributes"],
    write_set: [] as string[],
    dependent_effects: [] as string[],
    recovery: "unchanged checkpoint" as const,
    evidence: ["engine/tests/native-inspector.test.ts", "engine/tests/fixture-mcp.test.ts"],
  });
}

type VisibleObject = {
  id: string;
  legacy_id: string;
  name: string;
  qualifier: string | null;
  structural_parent: Knowledge<string | null>;
  mapped_attributes: Record<string, boolean>;
  semantic_role: typeof unknown;
  unmapped_attributes: typeof unknown;
  unmapped_properties: typeof unknown;
};

/**
 * This is an internal checkpoint projection. The service must first resolve an
 * authenticated owner and an authorized, current committed session. The output
 * deliberately uses the existing Play visibility projection.
 */
export function inspectFixtureObjects(identity: Identity, checkpoint: Json, selector?: string, editor = false) {
  try {
    // Reject an incompatible story or implementation before decoding its memory.
    const coverage = lookupFixtureCapability(identity, "inspect.visible_objects", "line");
    if (!coverage.ok) return coverage;
    validateCheckpoint(checkpoint, nativeStory);
    const view = checkpointView(checkpoint);
    const actualCoverage = lookupFixtureCapability(identity, "inspect.visible_objects", view.pending.kind);
    if (!actualCoverage.ok) return actualCoverage;
    const memory = checkpointMemory(checkpoint);
    const projection = publicProjection(view);
    const visible = [
      { id: entityId(objects.player), name: "player", qualifier: null },
      projection.room, ...projection.inventory, ...projection.visible,
    ];
    const byLegacyId = new Map(visible.map((entry) => [entry.id, entry]));
    const visibleIds = new Set(byLegacyId.keys());
    const results: VisibleObject[] = [];
    for (const entry of byLegacyId.values()) {
      const number = Number(entry.id.slice("native:object-".length));
      const parent = memory.parent(number);
      const parentId = entityId(parent);
      const structuralParent: Knowledge<string | null> = parent === 0
        ? { state: "known", value: null }
        : visibleIds.has(parentId) ? { state: "known", value: namespacedId(parent) } : unknown;
      const mappedAttributes = editor && number === objects.door ? { locked: view.locked, open: view.open } : {};
      results.push({
        id: namespacedId(number), legacy_id: entry.id, name: entry.name, qualifier: entry.qualifier,
        structural_parent: structuralParent, mapped_attributes: mappedAttributes,
        semantic_role: unknown, unmapped_attributes: unknown, unmapped_properties: unknown,
      });
    }
    if (selector === undefined) return ok({ capability: actualCoverage.value, objects: results });
    if (!selector.startsWith("native:")) {
      return failure("NEEDS_CLARIFICATION", "Select a visible native object by its exact ID.");
    }
    const selected = results.find(({ id, legacy_id }) => selector === id || selector === legacy_id);
    if (!selected) return failure("VALIDATION_FAILED", "Invalid or unavailable native object.");
    return ok({ capability: actualCoverage.value, objects: [selected] });
  } catch {
    return failure("VALIDATION_FAILED", "The native checkpoint cannot be inspected.");
  }
}
