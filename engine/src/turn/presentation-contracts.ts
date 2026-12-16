import { z } from "zod";

const version = z.literal("1.0.0");
const trimmed = (max: number) => z.string().min(1).max(max).refine((value) => value === value.trim());

export const openingPresentationCapability = "capability:generic-opening-presentation-v1";
export const openingPresentationEntity = "remix:opening";
export const openingPresentationNameLimit = 256;
export const openingPresentationDescriptionLimit = 2048;

const name = trimmed(openingPresentationNameLimit);
const description = trimmed(openingPresentationDescriptionLimit);
const hasText = (value: { name?: string | undefined; description?: string | undefined }) =>
  value.name !== undefined || value.description !== undefined;

/** The model supplies only text. The server derives the target opening from the branch and checkpoint. */
export const OpeningPresentationAction = z.strictObject({
  kind: z.literal("presentation.opening"), name: name.optional(), description: description.optional(),
}).refine(hasText, { message: "Provide a trimmed opening name, description, or both." });
export type OpeningPresentationAction = z.infer<typeof OpeningPresentationAction>;

/** Optional remix state in the combined turn image. `active` is true only until the first native input. */
export const OpeningPresentationState = z.strictObject({
  version, active: z.boolean(), name: name.optional(), description: description.optional(),
}).refine(hasText, { message: "Opening presentation requires a name, description, or both." });
export type OpeningPresentationState = z.infer<typeof OpeningPresentationState>;

export const OpeningPresentationContext = z.strictObject({
  owner: z.literal("remix"), active: z.literal(true), name: name.optional(), description: description.optional(),
}).refine(hasText);
export type OpeningPresentationContext = z.infer<typeof OpeningPresentationContext>;

export const OpeningPresentationEvent = z.strictObject({
  kind: z.literal("presentation.opening"), name: name.optional(), description: description.optional(),
}).refine(hasText);
export type OpeningPresentationEvent = z.infer<typeof OpeningPresentationEvent>;

type Fields = { name?: string | undefined; description?: string | undefined };
const fields = ({ name, description }: Fields) => ({
  ...(name !== undefined ? { name } : {}), ...(description !== undefined ? { description } : {}),
});

/** An omitted field keeps its current value. Returns undefined for a no-op edit. */
export function mergeOpeningPresentation(current: OpeningPresentationState | undefined,
  action: OpeningPresentationAction): OpeningPresentationState | undefined {
  const nextName = action.name ?? current?.name;
  const nextDescription = action.description ?? current?.description;
  if (nextName === undefined && nextDescription === undefined) return undefined;
  if (current?.active && nextName === current.name && nextDescription === current.description) return undefined;
  return OpeningPresentationState.parse({ version: "1.0.0", active: true, ...fields({ name: nextName, description: nextDescription }) });
}

export function openingPresentationEffects(action: OpeningPresentationAction) {
  return [
    ...(action.name !== undefined ? [{ entity_id: openingPresentationEntity, field: "presentation:name", change: "write" as const }] : []),
    ...(action.description !== undefined ? [{ entity_id: openingPresentationEntity, field: "presentation:description", change: "write" as const }] : []),
  ];
}

/** Effects of the resulting edit, as declared by the proposal. */
export const openingPresentationFields = fields;

export function openingPresentationContext(state: OpeningPresentationState | undefined): OpeningPresentationContext | undefined {
  return state?.active ? { owner: "remix", active: true, ...fields(state) } : undefined;
}
