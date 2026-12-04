import { isRecord } from './record.ts'

const slots = {
  understanding: ['question', 'workVersion', 'receipts'],
  planning: ['question', 'snapshot', 'reasoning', 'strategy', 'roles', 'requirements'],
  composition: ['question', 'intent', 'snapshot', 'reasoning', 'plan', 'requirements', 'prior', 'issues'],
  review: ['question', 'mode', 'snapshot', 'sources', 'items', 'criteria'],
  proof: ['question', 'paragraphs'],
  compression: ['question', 'intent', 'snapshot', 'draft', 'maximumCodePoints', 'requirements'],
  ending: ['question', 'intent', 'snapshot', 'requirements', 'reasoning', 'plan', 'prior', 'feedback'],
  paragraph: ['question', 'intent', 'snapshot', 'requirements', 'paragraph', 'feedback', 'preceding', 'target', 'following'],
  limited: ['question', 'intent', 'snapshot', 'requirements', 'plan', 'prior', 'issues'],
  limitedRepair: ['question', 'intent', 'snapshot', 'previous', 'issues'],
} satisfies Record<string, readonly string[]>

export type StoryContextTask = keyof typeof slots

/** Gin owns reading progress and visibility. Only its selected receipts and the
 * reader projection of the frozen snapshot belong in model context. */
export function assembleStoryContext(task: StoryContextTask, payload: unknown, work: string) {
  if (!isRecord(payload)) throw Error('Story task requires a context object')
  const snapshot = payload.snapshot
  if (task !== 'proof' && task !== 'understanding') {
    if (!isRecord(snapshot) || typeof snapshot.work_version !== 'string' || snapshot.work_version.split('/')[0] !== work ||
      !Array.isArray(snapshot.evidence) || snapshot.evidence.some(row => !isRecord(row) ||
        row.reader_visibility !== 'visible' || row.work_version !== snapshot.work_version)) {
      throw Error('Story task snapshot exceeds its reader scope')
    }
  }
  if (task === 'understanding') {
    const version = payload.workVersion
    if (typeof version !== 'string' || version.split('/')[0] !== work || !Array.isArray(payload.receipts) ||
      payload.receipts.some(row => !isRecord(row) || typeof row.id !== 'string' || !row.id.startsWith(version + '/') ||
        !Array.isArray(row.sourceIds) || row.sourceIds.some(id => typeof id !== 'string' || !id.startsWith(version + '/')))) {
      throw Error('Story understanding receipts exceed their work version')
    }
  }
  return Object.fromEntries(Object.entries(payload).filter(([key]) => slots[task].includes(key)))
}
