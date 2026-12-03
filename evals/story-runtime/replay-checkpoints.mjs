// Capture the final D fixture without Pi conversations, credentials or token records.
// Offline verification only needs the gzip archive and the seven stage reducers.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { runStoryTask, STORY_TASK_TRANSITIONS } from '../../apps/agent/src/story-task-runtime.ts'
import { runtimeDelivery } from '../../apps/agent/src/story-runtime-pipeline.ts'
import { serializeStoryUnderstandingState } from '../../apps/agent/src/story-understanding-state.ts'

const [mode, archive, directory] = process.argv.slice(2)
const suites = ['golden', 'acceptance', 'regression-v21']
const digest = (text) => createHash('sha256').update(text).digest('hex')
let cases
if (mode === 'capture' && directory && archive) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(directory, 'exploration.sqlite'), { readOnly: true })
  const statement = db.prepare(`select r.content from documents d join document_revisions r
    on r.document_id=d.id where d.kind=? and d.key_value=? and r.kind='base' order by r.seq desc limit 1`)
  cases = []
  for (const suite of suites) {
    const fixture = JSON.parse(readFileSync(new URL('../story-v2/' + suite + '.json', import.meta.url), 'utf8'))
    for (const item of fixture) {
      const file = join(directory, suite, item.id + '.json')
      if (!existsSync(file)) {
        cases.push({ suite, id: item.id, status: 'missing' })
        continue
      }
      const turn = JSON.parse(readFileSync(file, 'utf8'))
      const taskId = turn.run + '/story-runtime-v2'
      const row = statement.get(JSON.stringify('folio.exploration.story-runtime'), JSON.stringify(taskId))
      // Public research questions use the public-research route with any story variant.
      cases.push({
        suite,
        id: item.id,
        taskId,
        status: turn.status,
        answer: turn.answer,
        citations: turn.citations,
        checkpoint: row ? JSON.parse(JSON.parse(row.content).encoded) : null,
      })
    }
  }
  db.close()
} else if (mode === 'verify' && archive) {
  cases = JSON.parse(gunzipSync(readFileSync(archive)).toString())
} else {
  throw Error('Usage: node replay-checkpoints.mjs capture ARCHIVE D_FIXTURE_DIR | verify ARCHIVE')
}
let modelCalls = 0
const stages = Object.fromEntries(
  Object.keys(STORY_TASK_TRANSITIONS).map((name) => [
    name,
    () => {
      modelCalls++
      throw Error('unexpected stage invocation')
    },
  ]),
)
const report = []
for (const entry of cases) {
  const { id, taskId, checkpoint, answer, citations } = entry
  if (!checkpoint || !checkpoint.journal.some((entry) => entry.stage === 'review' && entry.kind === 'output')) {
    report.push({ id, runtime: Boolean(checkpoint), replayed: false, status: entry.status })

    continue
  }
  const restored = await runStoryTask({
    taskId,
    mode: 'replay',
    stages,
    checkpointStore: {
      load: async () => checkpoint,
      save: async () => assert.fail('unexpected checkpoint write'),
    },
  })
  const result = runtimeDelivery(restored.understanding, restored.review)
  const text = result?.answer ?? ''
  const ids = new Set(result?.cardIds ?? [])
  const delivered = new Set(citations.map((c) => (typeof c === 'string' ? c : c.id)))
  const matchesAnswer = text === answer && ids.size === delivered.size && [...ids].every((id) => delivered.has(id))
  report.push({
    id,
    runtime: true,
    replayed: true,
    status: entry.status,
    snapshotSHA256: digest(serializeStoryUnderstandingState(restored.understanding)),
    limited: restored.review.limited,
    rounds: restored.review.rounds.length,
    fact: restored.review.rounds.at(-1)?.fact.pass ?? false,
    story: restored.review.rounds.at(-1)?.story.pass ?? false,
    returnedParts: result?.parts?.length ?? 0,
    delivery: result?.failure ?? (result ? (result.limited ? 'limited' : 'full') : 'evidence_gap'),
    readback: matchesAnswer
      ? 'exact'
      : !text && !delivered.size
        ? result?.failure === 'writing_failed'
          ? 'current delivery reports writing failure; archive contains a gap'
          : 'empty result routed to reader gap'
        : 'difference',
    answerSHA256: digest(answer),
  })
}
assert.equal(cases.length, 51)
assert.equal(
  new Set(cases.filter((x) => x.taskId).map((x) => x.taskId)).size,
  cases.filter((x) => x.taskId).length,
)
assert.equal(modelCalls, 0)
if (mode === 'capture') writeFileSync(archive, gzipSync(JSON.stringify(cases), { level: 9 }))
process.stdout.write(JSON.stringify({ mode, modelCalls, cases: report }, null, 2) + '\n')
