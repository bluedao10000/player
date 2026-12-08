import { createHash } from 'node:crypto'
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context'
import {
  defineDocFamily,
  defineExtension,
  defineTask,
  type Harness,
  type TaskId,
} from '@earendil-works/pi-durable'
import { collect, prepare, topics, type Work } from './growth-content.ts'

type Input = { run: string; work: Work; mode: 'rehearsal' | 'live' }
type Evidence = Awaited<ReturnType<typeof collect>>
type Packet = ReturnType<typeof prepare>
type Phase = { phase: 'research' } | { phase: 'draft'; evidence: Evidence }
const task = defineTask<Input, Phase, Packet>({
  name: 'folio.growth.prepare',
  version: 1,
  initial: () => ({ phase: 'research' }),
  phases: {
    research: async (t, runtime, context) => {
      let evidence: Evidence
      try {
        evidence = await collect(t.input.work, runtime.signal)
      } catch (error) {
        if (runtime.signal.aborted) throw error
        await runtime.commit(
          () => ({
            status: 'terminal',
            outcome: { status: 'failed', error: { message: String(error) } },
          }),
          context,
        )
        return
      }
      await runtime.commit(
        () => ({ status: 'running', checkpoint: { phase: 'draft', evidence } }),
        context,
      )
    },
    draft: async (t, runtime, context) => {
      const result = prepare(t.input.work, t.state.checkpoint.evidence)
      await runtime.commit(
        () => ({
          status: 'terminal',
          outcome: { status: 'completed', result },
        }),
        context,
      )
    },
  },
  abort: (_t, r, c) =>
    r.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), c),
})

type Counts = { views: number; reads: number }
// Two synthetic arrivals and one subsequent effective read. Reloading A must count once.
function rehearsalCounts(): Counts {
  const arrived = new Set<string>()
  const read = new Set<string>()
  for (const [session, event] of [
    ['A', 'view'],
    ['A', 'view'],
    ['B', 'view'],
    ['A', 'read'],
  ]) {
    if (event === 'view') arrived.add(session)
    else if (arrived.has(session)) read.add(session)
  }
  return { views: arrived.size, reads: read.size }
}

function summarize(counts: Counts) {
  return {
    ...counts,
    readingRate: counts.views ? counts.reads / counts.views : null,
    finding: !counts.views
      ? '窗口内没有可计算的到达会话。'
      : counts.reads < counts.views
        ? '部分到达会话未观察到有效阅读；复查入口与正文匹配度。'
        : '到达会话均观察到有效阅读，扩大样本前保留分母。',
  }
}
type Log = {
  attempts: number[]
  review: {
    decision: string
    reviewer: string
    digest: string
    at: string
  } | null
  distribution: { url: string; at: string } | null
  report: {
    source: string
    start: string
    end: string
    result: ReturnType<typeof summarize>
  } | null
}
const ledger = defineDocFamily<Log, null>({
  kind: 'folio.growth.run',
  version: 1,
  family: true,
  scope: 'session',
  initial: () => ({
    attempts: [],
    review: null,
    distribution: null,
    report: null,
  }),
  checkpointWhen: () => true,
})
export const growthExtension = defineExtension({
  name: 'folio-growth',
  tasks: [task],
})
export class GrowthInputError extends Error {}
function requireInput(valid: unknown, message: string): asserts valid {
  if (!valid) throw new GrowthInputError(message)
}
function validTime(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  )
}

export async function growthCommand(
  harness: Harness,
  data: Record<string, unknown>,
) {
  const { run, mode, action } = data
  requireInput(
    typeof run === 'string' &&
      /^[a-z0-9][a-z0-9-]{0,63}$/.test(run) &&
      (mode === 'rehearsal' || mode === 'live') &&
      typeof data.work === 'string' &&
      Object.hasOwn(topics, data.work),
    '无效运行身份',
  )
  requireInput(
    typeof action === 'string' && ['prepare', 'status', 'retry', 'review', 'distributed', 'measure'].includes(action),
    '无效操作',
  )
  const work = data.work as Work
  const root = await harness.root(ctx)
  return root.commit(async (tx) => {
    const record = await tx.doc(ledger, [mode, run, work].join('/'), null)
    const last = record.attempts.at(-1)
    const history = []
    for (const id of record.attempts) {
      const attempt = await tx.task(id as TaskId)
      if (attempt) history.push(attempt)
    }
    const current = history.at(-1)
    if (
      (!last && action === 'prepare') ||
      (action === 'retry' &&
        last === data.taskId &&
        current?.state.status === 'terminal' &&
        current.state.outcome.status !== 'completed')
    ) {
      const id = await tx.createTask(
        task,
        { work, run, mode } satisfies Input,
        { ownership: { kind: 'conversation' } },
      )
      record.attempts.push(id)
      return { run, work, mode, taskId: id, state: 'pending' }
    }
    requireInput(current, '运行不存在，请先 prepare')
    if (action === 'retry')
      requireInput(
        typeof data.taskId === 'number' &&
          record.attempts.indexOf(data.taskId) >= 0 &&
          record.attempts.indexOf(data.taskId) < record.attempts.length - 1,
        '只有失败的尝试可重试',
      )
    const state = current.state
    const outcome = state.status === 'terminal' ? state.outcome : null
    const packet =
      outcome?.status === 'completed' ? (outcome.result as Packet) : null
    const digest = packet
      ? createHash('sha256').update(JSON.stringify(packet)).digest('hex')
      : null
    const now = new Date().toISOString()
    if (action === 'review') {
      requireInput(
        mode === 'live' &&
          digest &&
          digest === data.digest &&
          (data.decision === 'approved' || data.decision === 'rejected') &&
          typeof data.reviewer === 'string' &&
          data.reviewer.trim() &&
          data.reviewer.length <= 80,
        '审核须绑定正式稿件摘要和审核人',
      )
      requireInput(
        !record.review ||
          (record.review.decision === data.decision &&
            record.review.reviewer === data.reviewer),
        '本版本已有审核决定',
      )
      record.review ??= {
        decision: data.decision,
        reviewer: data.reviewer,
        digest,
        at: now,
      }
    }
    if (action === 'distributed') {
      requireInput(
        mode === 'live' &&
          record.review?.decision === 'approved' &&
          digest === data.digest,
        '需要已通过的同版审核',
      )
      requireInput(
        typeof data.url === 'string' &&
          /^https:\/\/[^\s]+$/.test(data.url) &&
          data.url.length <= 1500,
        '缺少人工分发链接',
      )
      requireInput(
        !record.distribution || record.distribution.url === data.url,
        '已有另一条分发回执',
      )
      record.distribution ??= { url: data.url, at: now }
    }
    if (action === 'measure') {
      requireInput(packet, '稿件准备尚未完成')
      if (mode === 'rehearsal') {
        requireInput(
          Object.keys(data).every((k) =>
            ['run', 'work', 'mode', 'action'].includes(k),
          ),
          '演练只接受内置夹具',
        )
        record.report ??= {
          source: 'synthetic-fixture',
          start: now,
          end: now,
          result: summarize(rehearsalCounts()),
        }
      } else {
        requireInput(
          record.distribution &&
            data.source === 'growth_reader_activity' &&
            validTime(data.start) &&
            validTime(data.end) &&
            data.start >= record.distribution.at &&
            data.end > data.start &&
            data.end <= now,
          '正式复盘须提供分发后已结束窗口的生产只读汇总',
        )
        const { views, reads } = data
        requireInput(
          typeof views === 'number' &&
            Number.isSafeInteger(views) &&
            views >= 0 &&
            typeof reads === 'number' &&
            Number.isSafeInteger(reads) &&
            reads >= 0 &&
            reads <= views,
          '会话分子分母无效',
        )
        const report = {
          source: data.source,
          start: data.start,
          end: data.end,
          result: summarize({ views, reads }),
        }
        requireInput(
          !record.report ||
            JSON.stringify(record.report) === JSON.stringify(report),
          '本实验已有不同复盘',
        )
        record.report ??= report
      }
    }
    let workflow: string = outcome?.status ?? state.status
    if (packet) {
      workflow = 'awaiting_review'
      if (record.review) workflow = record.review.decision
      if (record.distribution) workflow = 'distributed'
      if (record.report && mode === 'live') workflow = 'measured'
    }
    return {
      run,
      work,
      mode,
      workflow,
      taskId: current.id,
      state: outcome?.status ?? state.status,
      error: outcome?.status === 'failed' ? outcome.error.message : null,
      history: history.map((t) => ({
        taskId: t.id,
        startedAt: t.startedAt,
        endedAt: t.endedAt,
        state:
          t.state.status === 'terminal'
            ? t.state.outcome.status
            : t.state.status,
        error:
          t.state.outcome?.status === 'failed'
            ? t.state.outcome.error.message
            : null,
      })),
      packet,
      digest,
      ...JSON.parse(JSON.stringify(record)),
    }
  }, ctx)
}
