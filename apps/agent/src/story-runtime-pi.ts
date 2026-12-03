import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { defineDocFamily, type Harness } from '@earendil-works/pi-durable'
import type { StoryTaskCheckpoint, StoryTaskCheckpointStore } from './story-task-runtime.ts'

const checkpoints = defineDocFamily<{ encoded?: string }, null>({
  kind: 'folio.exploration.story-runtime',
  version: 1,
  family: true,
  scope: 'session',
  initial: () => ({}),
  checkpointWhen: () => true,
})

/** Each commit extends the same Pi checkpoint journal by one outcome. */
export function storyTaskCheckpointStore(harness: Harness): StoryTaskCheckpointStore {
  const context = BACKGROUND_CONTEXT
  return {
    async load(taskId) {
      const saved = await harness.snapshot(checkpoints, taskId, context)
      return saved?.encoded ? JSON.parse(saved.encoded) as StoryTaskCheckpoint : undefined
    },
    async save(taskId, checkpoint) {
      const serialized = JSON.stringify(checkpoint)
      await harness.commit(async tx => {
        const doc = await tx.doc(checkpoints, taskId, null)
        if (doc.encoded === serialized) return
        if (doc.encoded) {
          const existing = JSON.parse(doc.encoded) as StoryTaskCheckpoint
          const alreadyRecorded = {...existing, journal:existing.journal.slice(0,checkpoint.journal.length)}
          if (JSON.stringify(alreadyRecorded) === serialized) return
          const preceding = {...checkpoint, journal: checkpoint.journal.slice(0, -1)}
          if (JSON.stringify(existing) !== JSON.stringify(preceding)) throw Error('Story task checkpoint changed during execution')
        } else if (checkpoint.journal.length !== 1) {
          throw Error('Story task checkpoint is missing preceding stages')
        }
        doc.encoded = serialized
      }, context)
    },
  }
}
