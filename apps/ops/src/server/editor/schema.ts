import { modelSelection } from "../../contracts/model-selection";
import { z } from "zod";
import { providers } from "../../contracts/ops-types";
import { sceneSlug, slug } from "../pi/validation";

export const taskId = z.string().max(180).regex(/^[a-z0-9:_-]+$/u);
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const text = (max: number) => z.string().max(max).refine(value => !value.includes("\0"));
const instant = z.iso.datetime({ offset: true });
export const secureURL = text(2000).refine((raw) => {
  if (!raw.startsWith("https://") || /[\\\u0000-\u0020]/u.test(raw)) return false;
  try {
    const url = new URL(raw);
    return Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
});
const evidence = z.looseObject({
  label: text(200), chapter: slug, scene: text(160).optional(), url: text(2000), quote: text(1600).optional(),
});
const sources = z.array(evidence).max(32).nullable();
const facts = z.array(z.looseObject({ text: text(4000), evidence: sources })).max(32).nullable();
const commentary = z.array(z.looseObject({
  text: text(4000), evidence: sources, kind: text(50).optional(),
  hook: text(1200).optional(), setup: text(4000).optional(), payoff: text(4000).optional(),
  question: text(1500).optional(), sceneId: text(160).optional(),
  setupEvidence: sources.optional(), payoffEvidence: sources.optional(),
})).max(32).nullable();
const scene = z.looseObject({
  id: text(160), character: text(160), characterName: text(120), label: text(300),
  prompt: text(600), opening: text(4000), disposition: text(4000), situation: text(4000),
  goal: text(4000), hesitation: text(4000), readerIdentity: text(400).optional(), interaction: text(50).optional(),
  evidence: sources, knowledge: z.array(z.looseObject({ kind: text(50), text: text(4000) })).max(32).nullable(),
});
export const draftBody = z.looseObject({
  episode: revision.min(1),
  regions: z.object({ cn: instant, global: instant.optional() }),
  reading: z.looseObject({ introduction: text(5000), paragraphs: z.array(text(6000)).max(32).nullable() }).nullable().optional(),
  scenes: z.array(scene).max(24).nullable(),
  editorial: z.looseObject({ facts: facts.optional(), commentary: commentary.optional() }),
});
export type DraftBody = z.infer<typeof draftBody>;
export type DraftScene = z.infer<typeof scene>;
export type Evidence = z.infer<typeof evidence>;
export type EditorialCommentary = NonNullable<DraftBody["editorial"]["commentary"]>[number];

const scope = { id: taskId, version: revision.min(1) };
export const actionRequest = z.discriminatedUnion("action", [
  z.strictObject({ ...scope, action: z.literal("claim") }),
  z.strictObject({ ...scope, action: z.literal("ignore") }),
  z.strictObject({
    ...scope, action: z.literal("bind"), work: slug.optional(),
    externalWorkId: z.string().regex(/^[1-9]\d{0,18}$/).optional(), evidenceUrl: secureURL.optional(), confirmed: z.literal(true),
  }),
  z.strictObject({ ...scope, action: z.literal("confirm"), airedAt: instant, evidenceUrl: secureURL, confirmed: z.literal(true) }),
  z.strictObject({ ...scope, action: z.literal("state") }),
  z.strictObject({ ...scope, action: z.literal("save"), draftRevision: revision, body: draftBody }),
  z.strictObject({
    ...scope, action: z.literal("preview"), draftRevision: revision.min(1),
    sceneId: sceneSlug.optional(), question: text(1500).trim().optional(),
  }),
  z.strictObject({
    ...scope, action: z.literal("assist"), models: modelSelection.optional(), provider: z.enum(providers), notes: text(10000).trim().min(1),
    body: draftBody,
  }),
  z.strictObject({
    ...scope, action: z.literal("publish"), draftRevision: revision.min(1), releaseRevision: revision, confirmed: z.literal(true),
  }),
  z.strictObject({ ...scope, action: z.literal("withdraw"), releaseRevision: revision.min(1), confirmed: z.literal(true) }),
  z.strictObject({ ...scope, action: z.literal("promotion") }),
]);
export type EditorAction = z.infer<typeof actionRequest>;

export const suggestionSchema = z.strictObject({
  introduction: text(5000).optional(),
  paragraphs: z.array(text(6000)).max(12).optional(),
  commentary: text(4000).optional(),
  label: text(300).optional(),
  prompt: text(600).optional(),
  opening: text(4000).optional(),
  disposition: text(4000).optional(),
  situation: text(4000).optional(),
  goal: text(4000).optional(),
  hesitation: text(4000).optional(),
});
export type DraftSuggestion = z.infer<typeof suggestionSchema>;
