import { z } from "zod";
const line = (n: number) =>
  z
    .string()
    .trim()
    .min(3)
    .max(n)
    .regex(/^(?!.*(?:https?:|www\.|[<>\r\n])).+$/i);
export const feature = z
  .object({
    title: line(30),
    intro: line(120),
    questions: z.array(line(60)).length(3),
    recap: z.array(line(300)).min(2).max(5),
    motiveTitle: line(40),
    motive: line(480),
    details: z.array(line(220)).min(1).max(3),
    connection: line(220).optional(),
    choices: z.array(line(50)).min(2).max(3),
    scenes: z.array(line(230)).length(3),
    pick: z.number().int().min(0).max(2),
    subject: line(120),
    alternative: line(30),
  })
  .refine(
    (x) =>
      !/^第\s*\d+\s*[集话]$/.test(x.title) && new Set(x.questions).size === 3,
  );
export const review = z.object({
  approved: z.boolean(),
  why: line(300),
  score: z.number().int().min(0).max(100),
});
export function passes(v: z.infer<typeof review>) {
  return v.approved && v.score >= 80;
}
export const pilotWork = "apothecary-diaries-s3-2026";
export function rolloutAllowed(
  rows: { episode: number; stage: string; work: string }[],
) {
  return [9, 10, 11].every((n) =>
    rows.some(
      (x) => x.work === pilotWork && x.episode === n && x.stage === "verified",
    ),
  );
}
