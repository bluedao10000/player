import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { defineDocFamily, type Harness } from '@earendil-works/pi-durable'
import { assertStoryTaskCheckpoint, type StoryTaskCheckpoint, type StoryTaskCheckpointStore } from './story-task-runtime.ts'

const checkpoints = defineDocFamily<{ encoded?: string }, null>({
  kind: 'folio.exploration.story-runtime',
  version: 1,
  family: true,
  scope: 'session',
  initial: () => ({}),
  checkpointWhen: () => true,
})

function decode(encoded: string, taskId: string): StoryTaskCheckpoint {
  const stored: unknown = JSON.parse(encoded)
  assertStoryTaskCheckpoint(stored, taskId)
  return stored
}

function samePrefix(left: StoryTaskCheckpoint, right: StoryTaskCheckpoint, length: number) {
  const prefix = (checkpoint: StoryTaskCheckpoint) => JSON.stringify([
    checkpoint.version, checkpoint.taskId, checkpoint.version === 2 ? checkpoint.identity : null,
    checkpoint.policy, checkpoint.journal.slice(0, length),
  ])
  return prefix(left) === prefix(right)
}

/** Each commit extends the same Pi checkpoint journal by one outcome. */
export function storyTaskCheckpointStore(harness: Harness): StoryTaskCheckpointStore {
  const context = BACKGROUND_CONTEXT
  return {
    async load(taskId) {
      const saved = await harness.snapshot(checkpoints, taskId, context)
      return saved?.encoded === undefined ? undefined : decode(saved.encoded, taskId)
    },
    async save(taskId, checkpoint) {
      assertStoryTaskCheckpoint(checkpoint, taskId)
      const serialized = JSON.stringify(checkpoint)
      await harness.commit(async tx => {
        const doc = await tx.doc(checkpoints, taskId, null)
        if (doc.encoded === serialized) return
        if (doc.encoded !== undefined) {
          const existing = decode(doc.encoded, taskId)
          const length = existing.journal.length
          if (length >= checkpoint.journal.length && samePrefix(existing, checkpoint, checkpoint.journal.length)) {
            // An old executor must reload the newer journal before invoking another stage.
            if (checkpoint.version === 2 && length > checkpoint.journal.length) throw Error('Story task checkpoint advanced during execution')
            return
          }
          if (length + 1 !== checkpoint.journal.length || !samePrefix(existing, checkpoint, length)) {
            throw Error('Story task checkpoint changed during execution')
          }
        } else if (checkpoint.journal.length !== 1) {
          throw Error('Story task checkpoint is missing preceding stages')
        }
        doc.encoded = serialized
      }, context)
    },
  }
}
