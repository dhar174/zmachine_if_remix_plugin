import type { z } from "zod";
import { canonicalDigest, canonicalJson } from "../contracts.ts";
import type { Json } from "../contracts.ts";
import type { ActiveRule } from "../policy/resolver-contracts.ts";
import type { DurableReceipt, TurnImage } from "../turn/contracts.ts";
import { validWorld, worldView } from "../world/model.ts";
import type { World, WorldEvent, WorldFact } from "../world/model.ts";
import { contextLimits } from "./read-contracts.ts";
import type { ContextFact, ContextMemory, ContextRetrieval, FactSelection } from "./read-contracts.ts";
import type { fixtureContext } from "./session-contracts.ts";

type Fact = z.infer<typeof ContextFact>;
type Memory = z.infer<typeof ContextMemory>;
type Retrieval = z.infer<typeof ContextRetrieval>;
type View = z.infer<typeof fixtureContext>;
type Native = NonNullable<NonNullable<View["native"]>["projection"]>;

const indexWorld = (world: World) => {
  const activeFacts = new Map<string, WorldFact[]>();
  for (const fact of world.facts) {
    if (fact.until !== null) continue;
    const fields = activeFacts.get(fact.subject) ?? [];
    fields.push(fact);
    activeFacts.set(fact.subject, fields);
  }
  return { world, view: worldView(world), activeFacts, actorMemories: new Map<string, Memory[]>() };
};
type IndexedWorld = ReturnType<typeof indexWorld>;

/** One disposable index per cached branch. A new generation or checkpoint always replaces it. */
export class FixtureContextIndex {
  private readonly branches = new Map<string, { head: string; index: IndexedWorld }>();

  read(image: TurnImage): IndexedWorld | undefined {
    const { world, head } = image.snapshot;
    const branch = canonicalJson([head.owner_id, head.session_id, head.branch_id]);
    if (!world) { this.branches.delete(branch); return; }
    const key = canonicalJson([head, image.checkpoint.checkpoint_id, image.checkpoint.remix_state_ref]);
    const cached = this.branches.get(branch);
    if (cached?.head === key) return cached.index;
    if (!validWorld(world, image.checkpoint.revision, image.snapshot.regions, image.snapshot.entities.map(({ id }) => id))) {
      throw new Error("Invalid fixture world projection.");
    }
    const index = indexWorld(world);
    this.branches.delete(branch);
    this.branches.set(branch, { head: key, index });
    if (this.branches.size > 8) {
      const first = this.branches.keys().next().value;
      if (first !== undefined) this.branches.delete(first);
    }
    return index;
  }
}

export const publicReference = (kind: "rule" | "source" | "evidence", id: string) => kind + ":" + canonicalDigest([kind, id]);
export const redactPlayerWarnings = (warnings: readonly string[]) =>
  warnings.map((warning) => warning.startsWith("Best-effort judgment: ")
    ? "Best-effort judgment: " + publicReference("rule", warning.slice("Best-effort judgment: ".length))
    : warning);

export function ruleSummary(rule: ActiveRule, editor: boolean): View["rules"][number] {
  const ref = (value: string) => editor ? value : publicReference("rule", value);
  return { id: ref(rule.id), kind: rule.kind, source_id: editor ? rule.source.source_id : publicReference("source", rule.source.source_id),
    supersedes: rule.supersedes.map(ref) };
}

function projectedFact(entity_id: string, field: string, value: Json, source_id: string, from_revision: number, until_revision: number | null): Fact {
  return { id: "fact:" + canonicalDigest([entity_id, field, source_id]), entity_id, field, value,
    source_id, from_revision, until_revision };
}

function worldFact(fact: WorldFact): Fact {
  return projectedFact(fact.subject, fact.field, fact.value, fact.source, fact.from, fact.until);
}

function ancestryMemory(event: WorldEvent, actor: string, index: IndexedWorld): Memory | undefined {
  const provenance = { source_id: event.id, from_revision: event.revision, until_revision: null };
  if (event.kind === "speech" && (event.speaker === actor || event.listeners.includes(actor))) {
    return { ...provenance, kind: "speech", speaker_id: event.speaker, room_id: event.room, text: event.text };
  }
  if (event.kind === "observation" && event.observer === actor) {
    const fact = index.view.factBefore(event.subject, event.field, event.id);
    if (fact?.visibility === "player" && fact.source === event.fact_source) {
      return { ...provenance, kind: "observation", actor_id: actor, fact: worldFact(fact) };
    }
  }
}

function readMemories(index: IndexedWorld, actor: string, allowBeliefs: boolean): Memory[] {
  const key = canonicalJson([actor, allowBeliefs]);
  const cached = index.actorMemories.get(key);
  if (cached) return cached;
  const read = index.world.events.flatMap((event) => ancestryMemory(event, actor, index) ?? []);
  if (allowBeliefs) {
    for (const belief of index.world.beliefs) {
      if (belief.character !== actor || !index.view.events.has(belief.evidence) || !index.view.events.has(belief.source)) continue;
      read.push({ kind: "belief", actor_id: actor, source_id: belief.source, evidence_id: belief.evidence,
        from_revision: belief.from, until_revision: belief.until, ...("topic" in belief && belief.topic ? { topic: belief.topic } : {}) });
    }
  }
  read.sort((a, b) => index.view.position(b.source_id) - index.view.position(a.source_id));
  if (index.actorMemories.size < 8) index.actorMemories.set(key, read);
  return read;
}

export function recentKnowledge(index: IndexedWorld, actor: string, editor: boolean) {
  const memories = readMemories(index, actor, editor);
  const entries: Memory[] = [];
  let bytes = 2;
  for (const memory of memories) {
    const size = Buffer.byteLength(JSON.stringify(memory)) + (entries.length ? 1 : 0);
    if (entries.length >= contextLimits.memories || bytes + size > contextLimits.bytes) break;
    bytes += size;
    entries.push(memory);
  }
  return { entries: structuredClone(entries), limited: entries.length < memories.length };
}

export function activeRules(image: TurnImage, rules: ActiveRule[]): ActiveRule[] {
  const windows = new Map(image.snapshot.applicability.map((entry) => [entry.rule_id, entry]));
  const turn = image.checkpoint.clocks.overlay;
  return rules.filter(({ id }) => {
    const window = windows.get(id);
    return !window || (window.from_turn <= turn && (window.until_turn === null || turn < window.until_turn));
  });
}

export function readSources(image: TurnImage, draft: boolean, native: Native | null, index: IndexedWorld | undefined) {
  const revision = image.checkpoint.revision;
  const active = !draft && !native && image.checkpoint.bridge?.owner !== "native" ? index : undefined;
  const room = active?.view.roomOf(active.world.player, revision);
  const scene: Retrieval["scene"] = draft ? null : native ? { id: native.room.id, owner: "native" } :
    { id: room ?? "remix:room", owner: "remix" };
  const entities = active?.world.entities.filter(({ id }) => active.view.roomOf(id, revision) === room && room !== undefined) ?? [];
  const visible = new Set(entities.map(({ id }) => id));
  if (scene) visible.add(scene.id);
  const nativeEntities = native ? [native.room, ...native.visible, ...native.inventory] : [];
  nativeEntities.forEach(({ id }) => visible.add(id));
  const source = "evidence:" + canonicalDigest([image.snapshot.head, "projection"]);
  const nativeFacts = [...new Map(nativeEntities.map((entry) => [entry.id, entry])).values()].map(({ id, name }) =>
    projectedFact(id, "presentation:name", name, source, revision, null));
  const visibleEntities = image.snapshot.entities.filter(({ id }) => visible.has(id));
  const legacyFacts = visibleEntities.flatMap(({ id, surfaces }) =>
    surfaces.flatMap(({ field, coverage, domain, fact }) => coverage === "complete" && domain === "presentation" && fact.state === "present"
      ? [projectedFact(id, field, fact.value, fact.evidence_id, revision, null)] : []));
  const worldFacts = active && room ? entities.flatMap(({ id }) => active.activeFacts.get(id) ?? [])
    .filter((fact) => active.view.observable(fact, room, revision)).map(worldFact) : [];
  const exits = active && room ? active.world.exits.filter(({ from }) => from === room).map(({ id, from, to, source: event }) => {
    visible.add(id);
    return projectedFact(id, "topology:connection", { from, to }, event, active.view.events.get(event)!.revision, null);
  }) : [];
  const located = room && active?.view.entities.get(room);
  const regions = new Set(visibleEntities.flatMap(({ region_ids }) => region_ids ?? []));
  if (located && located.kind === "location") regions.add(located.region);
  const fields = new Set<string>();
  const facts = [...nativeFacts, ...worldFacts, ...exits, ...legacyFacts].filter(({ entity_id, field }) => {
    const key = canonicalJson([entity_id, field]);
    if (fields.has(key)) return false;
    fields.add(key);
    return true;
  });
  const evidence = new Set([...visibleEntities.map(({ evidence_id }) => evidence_id),
    ...entities.map((entity) => entity.source), ...facts.map(({ source_id }) => source_id)]);
  return { scene, active, index, room, entities, visible, regions, source, native, revision, facts, evidence };
}

export type ReadSources = ReturnType<typeof readSources>;

export function visibleRules({ visible, regions }: ReadSources, rules: ActiveRule[]): ActiveRule[] {
  return rules.filter(({ scope }) => (!scope.entity_ids.length || scope.entity_ids.some((id) => visible.has(id))) &&
    (!scope.region_ids.length || scope.region_ids.some((id) => regions.has(id))));
}

export function selectFact(sources: ReadSources, entity: string, field: string, editor: boolean): z.infer<typeof FactSelection> {
  const allowed = sources.facts.find((entry) => entry.entity_id === entity && entry.field === field);
  if (allowed) return { status: "PRESENT", fact: allowed };
  const privateFact = editor && sources.index?.activeFacts.get(entity)?.find((entry) => entry.field === field);
  if (privateFact) return { status: "PRESENT", fact: worldFact(privateFact) };
  if (sources.native && field === "inventory:held" && sources.visible.has(entity) && entity !== sources.native.room.id) {
    if (sources.native.inventory.some(({ id }) => id === entity)) return { status: "PRESENT",
      fact: projectedFact(entity, field, true, sources.source, sources.revision, null) };
    return { status: "ABSENT", evidence_id: sources.source };
  }
  return { status: "UNRESOLVED" };
}

function memorySubject(memory: Memory): string {
  return memory.kind === "speech" ? memory.speaker_id : memory.kind === "observation" ? memory.fact.entity_id : memory.actor_id;
}

export function buildRetrieval(sources: ReadSources, rules: ActiveRule[], capabilities: string[], recent: DurableReceipt[],
  { focus, includeDetails }: { focus: string | undefined; includeDetails: boolean }): Retrieval {
  const { active, room, visible } = sources;
  const witnessed = active && (includeDetails || focus !== undefined) ? readMemories(active, active.world.player, false) : [];
  const eligibleFocus = focus !== undefined && (visible.has(focus) || witnessed.some((entry) => memorySubject(entry) === focus));
  const protectedRules = rules.filter((rule) => rule.kind === "invariant" && rule.protected);
  const relevant = visibleRules(sources, protectedRules);
  const result: Retrieval = { version: "1.0.0", scene: sources.scene, capability_ids: capabilities,
    ...(focus === undefined ? {} : { focus: eligibleFocus ? "VISIBLE" : "UNRESOLVED" }), facts: [], memories: [], recent: [],
    protections: [], protections_withheld: relevant.length < protectedRules.length, limited: false };
  let remaining = contextLimits.bytes - Buffer.byteLength(JSON.stringify(result));
  function add<T>(target: T[], items: readonly T[], limit: number) {
    for (const entry of items) {
      const bytes = Buffer.byteLength(JSON.stringify(entry)) + (target.length ? 1 : 0);
      if (target.length >= limit || bytes > remaining) { result.limited = true; break; }
      remaining -= bytes;
      target.push(entry);
    }
  }

  add(result.protections, relevant.map(({ id }) => publicReference("rule", id)), contextLimits.protections);
  if (result.protections.length < relevant.length) result.protections_withheld = true;
  const priority = [eligibleFocus ? focus : undefined, sources.scene?.id];
  const selectedFirst = <T>(entries: T[], key: (entry: T) => string) => entries.sort((a, b) => {
    const rank = (item: T) => key(item) === priority[0] ? 0 : key(item) === priority[1] ? 1 : 2;
    return rank(a) - rank(b);
  });
  if (includeDetails) add(result.facts, selectedFirst([...sources.facts], ({ entity_id }) => entity_id), contextLimits.facts);
  add(result.recent, recent.map(({ receipt }) => {
    if (receipt.event_ids.length > contextLimits.recentEvents) result.limited = true;
    return { generation_id: receipt.generation_id, request_id: receipt.request_id, revision: receipt.revision,
      event_ids: receipt.event_ids.slice(0, contextLimits.recentEvents) };
  }), contextLimits.recent);
  if (includeDetails) {
    add(result.memories, selectedFirst(witnessed.filter((entry) => (eligibleFocus && memorySubject(entry) === focus) ||
      (entry.kind === "speech" ? entry.room_id === room : visible.has(memorySubject(entry)))), memorySubject), contextLimits.memories);
  }
  return result;
}
