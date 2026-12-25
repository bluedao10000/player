import { z } from "zod";

export const modelId = z.string().max(128).regex(/^[\w.-]+\/[\w.-]+$/);
const choice = z.object({ id: modelId, label: z.string().min(1).max(90) });
export const modelSelection = z.strictObject({ text: modelId, image: modelId });
export const modelCatalog = z.object({
  text: z.array(choice).min(1), image: z.array(choice).min(1), defaults: modelSelection,
});
export type ModelSelection = z.infer<typeof modelSelection>;
export type ModelCatalog = z.infer<typeof modelCatalog>;
