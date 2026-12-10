import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context'
import { Harness, createRegistry } from '@earendil-works/pi-durable'
import { createModels } from '@earendil-works/pi-ai/models'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import { growthExtension, growthCommand } from '../src/growth.ts'

test('growth checkpoints, attempt identity, restart, review gate and measurement isolation', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'folio-growth-test-'))
  const work = 'takopi-ona-2025'
  const path = '/work/' + work + '/chapter/to-all-of-you'
  const scene = '/work/' + work + '/scene/stationery-shop'
  const anchor = 'passage-stationery-shop'
  let unavailable = true
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (unavailable) return new Response('', { status: 503 })
    const data = url.includes('/scenes/')
      ? {
          work: { title: '测试作品' },
          scene: { href: scene, text: '测试原段' },
          return_to: { href: path + '#' + anchor },
        }
      : {
          chapter: { href: path, title: '测试章节', label: '第 6 集' },
          blocks: [{ anchors: [anchor] }],
          scenes: [{ href: scene }],
        }
    return Response.json(data)
  })
  async function open() {
    const registry = createRegistry()
    registry.install(growthExtension)
    const h = await Harness.open(
      await openNodeSqliteStorage(join(dir, 'agent.sqlite')),
      { registry, models: createModels() },
      ctx,
    )
    h.resume()
    return h
  }
  let h = await open()
  t.after(async () => {
    await h.close(ctx)
    await rm(dir, { recursive: true, force: true })
  })
  const send = (mode, action, extra = {}) =>
    growthCommand(h, { mode, action, run: 'test', work, ...extra })
  const wait = async (mode, state) => {
    for (let i = 0; i < 100; i++) {
      const record = await send(mode, 'status')
      if (record.state === state) return record
      await delay(20)
    }
    assert.fail('未达到预期状态 ' + state)
  }
  const pair = await Promise.all([
    send('rehearsal', 'prepare'),
    send('rehearsal', 'prepare'),
  ])
  assert.equal(pair[0].taskId, pair[1].taskId)
  const failed = await wait('rehearsal', 'failed')
  unavailable = false
  const retry = await send('rehearsal', 'retry', { taskId: failed.taskId })
  assert.equal(
    (await send('rehearsal', 'retry', { taskId: failed.taskId })).taskId,
    retry.taskId,
  )
  const ready = await wait('rehearsal', 'completed')
  assert.match(ready.history[0].error, /503/)
  await h.close(ctx)
  h = await open()
  assert.equal((await send('rehearsal', 'prepare')).digest, ready.digest)
  await assert.rejects(send('rehearsal', 'measure', { views: 12 }))
  const rehearsal = await send('rehearsal', 'measure')
  assert.equal(rehearsal.report.source, 'synthetic-fixture')
  assert.equal(rehearsal.review, null)
  await assert.rejects(
    send('rehearsal', 'review', {
      decision: 'approved',
      digest: ready.digest,
      reviewer: 'fixture',
    }),
  )
  await send('live', 'prepare')
  const { digest } = await wait('live', 'completed')
  const receipt = { digest, url: 'https://example.org/test' }
  await assert.rejects(send('live', 'distributed', receipt))
  await assert.rejects(send('live', 'measure'))
  await assert.rejects(
    send('live', 'review', {
      decision: 'approved',
      digest: 'wrong',
      reviewer: 'fixture',
    }),
  )
  await send('live', 'review', {
    decision: 'approved',
    digest,
    reviewer: 'fixture',
  })
  await assert.rejects(
    send('live', 'review', {
      decision: 'rejected',
      digest,
      reviewer: 'fixture',
    }),
  )
  const published = await send('live', 'distributed', receipt)
  await delay(5)
  const counts = {
    start: published.distribution.at,
    end: new Date().toISOString(),
    source: 'growth_reader_activity',
    views: 0,
    reads: 0,
  }
  await assert.rejects(
    send('live', 'measure', { ...counts, source: 'synthetic-fixture' }),
  )
  await assert.rejects(send('live', 'measure', { ...counts, reads: 1 }))
  const report = await send('live', 'measure', counts)
  assert.equal(report.report.result.readingRate, null)
  assert.deepEqual(
    (await send('live', 'measure', counts)).report,
    report.report,
  )
  await assert.rejects(send('live', 'measure', { ...counts, views: 5 }))
})
