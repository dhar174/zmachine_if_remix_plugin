import { nativePayload } from "../native/checkpoint.ts";
import { genericView } from "../native/generic.ts";
import type { GenericRemixState, RemixInteractAction } from "./generic-remix-contracts.ts";
import type { TurnImage } from "./contracts.ts";
import { canInspectVisibleAliasFixture, extractQuetzalUmem } from "./z5-inspector.ts";

// One owner-approved overlay feature for the exact Glass Atrium fixture.
// The native object table and the interpreter remain authoritative.
export const spoolThread = {
  anchor: "native:a7ae75020e58fe3d9c2ee6126c69f23c13231d40b417aab54a4ea8fe2974756a:room:27",
  id: "zirp-pin-spool-thread",
  field: "feature:zirp-pin-spool-thread",
  ready: "Use the copper lamp to weigh down the loose end of the spool’s thread.",
  pinned: "The copper lamp weighs down the loose end of the spool’s thread.",
} as const;

export function isSpoolThreadAction(action: RemixInteractAction):
  action is Extract<RemixInteractAction, { verb: "feature" }> & { feature: typeof spoolThread.id } {
  return action.verb === "feature" && action.feature === spoolThread.id;
}

export function spoolThreadFact(state: GenericRemixState | undefined) {
  return state?.facts.find(fact => fact.subject_id === spoolThread.anchor && fact.field === spoolThread.field &&
    fact.visibility === "player");
}

/** Read the actual direct floor locations from the qualified fixture's VM image. */
function fixtureObjects(image: Pick<TurnImage, "checkpoint" | "native">) {
  if (!canInspectVisibleAliasFixture(image.checkpoint)) return undefined;
  try {
    const { vm } = genericView(nativePayload.parse(image.native).checkpoint);
    const envelope = vm as { payload?: { quetzalB64?: string } };
    const encoded = envelope.payload?.quetzalB64;
    if (typeof encoded !== "string") return undefined;
    const memory = extractQuetzalUmem(encoded, 5204);
    if (!memory || memory.readUInt16BE(10) !== 266 || memory.readUInt16BE(12) !== 2723) return undefined;
    const objectEntry = (object: number) => 266 + 126 + 14 * (object - 1);
    const parent = (object: number) => memory.readUInt16BE(objectEntry(object) + 6);
    const concealed = (object: number) => (memory.readUInt8(objectEntry(object)) & 0x10) !== 0;
    return { floorPair: parent(28) === 27 && parent(30) === 27 && !concealed(28) && !concealed(30),
      inGallery: parent(21) === 27 && memory.readUInt16BE(2725) === 27 };
  } catch {
    return undefined;
  }
}

const spoolThreadFloorPair = (image: Pick<TurnImage, "checkpoint" | "native">) => fixtureObjects(image)?.floorPair;
export function canPinSpoolThread(image: Pick<TurnImage, "checkpoint" | "native">): boolean {
  if (image.checkpoint.native_state.pending_input.kind !== "line") return false;
  const facts = fixtureObjects(image);
  return facts?.inGallery === true && facts.floorPair;
}

/** Leaving the room preserves the pin. A verified relocation of either object releases it. */
export function releaseSpoolThreadAfterNative(state: GenericRemixState | undefined,
  result: Pick<TurnImage, "checkpoint" | "native">): GenericRemixState | undefined {
  const fact = spoolThreadFact(state);
  if (!state || fact?.value !== spoolThread.pinned || spoolThreadFloorPair(result) !== false) return state;
  return { ...state, facts: state.facts.map(entry => entry.id === fact.id ? { ...entry, value: spoolThread.ready } : entry) };
}
