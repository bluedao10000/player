import { timingSafeEqual, createHash } from 'node:crypto'
import { growthCommand, growthExtension, GrowthInputError } from './growth.ts'
import { createServer } from 'node:http'
import { countVisionInput } from './episode-vision-count.ts'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { createRegistry, Harness } from '@earendil-works/pi-durable'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import { mediaExtension, mediaStatus } from './media.ts'
import { openUsage, pendingUsage, acknowledgeUsage } from './model-api.ts'
import { prepareEpisodeConfiguration } from './episode-configuration-task.ts'
import { runProductionModel } from './production-model.ts'
import { streamWorkbenchRun } from './workbench.ts'
import { research } from './research.ts'
import { ExecutionCounters, readAgentStatus } from './executions.ts'
import { readRequestText } from './request-body.ts'
import { health } from '@anime/shared'
import { handleExploration, openExploration } from './exploration.ts'
import { storySceneHandler } from './story-scene-service.ts'
import { registerDurableContent } from './content-provider.ts'
import { ensureWritableSqliteTempDir, summarizeRuntimeError } from './sqlite-runtime.ts'

const path = process.env.AGENT_DB_PATH ?? join(homedir(), '.local/share/folio/agent.sqlite')
await mkdir(dirname(path), { recursive: true })
const sqliteTmpDir = ensureWritableSqliteTempDir(dirname(path))
if (sqliteTmpDir !== '/tmp') {
  console.log('Agent SQLite temp dir configured', { sqliteTmpDir })
}
openUsage(dirname(path))
const storage = await openNodeSqliteStorage(path)
const registry = createRegistry()
registry.install(mediaExtension)
registry.install(growthExtension)
const harness = await Harness.open(storage, {
  models: createModels(),
  registry,
  onReport(report) {
    console.error('[agent] harness report', { kind: report.kind, ...summarizeRuntimeError(report.error) })
  },
}, BACKGROUND_CONTEXT)
harness.resume()
const appVersion = process.env.APP_VERSION ?? 'dev'
const startedAt = new Date().toISOString()
const executionCounters = new ExecutionCounters()

const legacyExplorationEnabled = !['0', 'false'].includes((process.env.FOLIO_LEGACY_EXPLORATION_ENABLED ?? '').trim().toLowerCase())
let exploration: ReturnType<typeof openExploration> | undefined
let explorationDegraded = false

function resetExplorationHarness(reason?: string) {
  if (exploration) {
    console.warn('[exploration] resetting harness after failure', { reason: reason ?? 'session_failed' })
    exploration = undefined
  }
}

function explorationHarness() {
  exploration ??= Promise.resolve().then(() => {
    const models = createModels()
    const refs = registerDurableContent(models, 'reader', 'answer', 'exploration')
    return openExploration(
      join(dirname(path), 'exploration.sqlite'),
      models,
      refs,
      process.env.EXPLORATION_API_URL || 'http://api:4311',
      {
        onStorageFailed(error) {
          explorationDegraded = true
          resetExplorationHarness(summarizeRuntimeError(error).message)
        },
      },
    )
  }).then((opened) => {
    explorationDegraded = false
    return opened
  }).catch((error) => {
    explorationDegraded = true
    exploration = undefined
    console.error('[exploration] open failed', summarizeRuntimeError(error))
    throw error
  })
  return exploration
}

if (legacyExplorationEnabled && process.env.FOLIO_EXPLORATION_TOKEN) {
  void explorationHarness().catch(() => console.error('探索运行环境暂不可用'))
}

const originalScene = storySceneHandler(dirname(path))
const server = createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/internal/story/scene') {
    await originalScene(req, res, process.env.FOLIO_EXPLORATION_TOKEN)
    return
  }
  const pathname = req.url?.split('?', 1)[0]
  if (!legacyExplorationEnabled && (pathname === '/internal/exploration' || pathname?.startsWith('/internal/exploration/'))) {
    res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({
      code: 'legacy_exploration_disabled',
      error: 'legacy exploration worker is disabled',
    }))
    return
  }
  if (req.method === 'POST' && (req.url === '/internal/exploration' || req.url === '/internal/exploration/interrupt')) {
    await handleExploration(req, res, process.env.FOLIO_EXPLORATION_TOKEN, explorationHarness, () => {
      explorationDegraded = true
      resetExplorationHarness('session_failed')
    })
    return
  }
  if (req.method === 'POST' && req.url === '/internal/growth') {
    try {
      const body = await readRequestText(req, res, 8192)
      if (body === null) return
      const data = JSON.parse(body)
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new GrowthInputError('需要操作对象')
      if (data.mode === 'live') {
        const token = process.env.FOLIO_GROWTH_REVIEW_TOKEN
        const hash = (s: string) => createHash('sha256').update(s).digest()
        if (!token || !timingSafeEqual(hash(req.headers.authorization ?? ''), hash('Bearer ' + token))) {
          res.writeHead(403).end()
          return
        }
      }
      const result = await growthCommand(harness, data)
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(result))
    } catch (error) {
      if (error instanceof GrowthInputError || error instanceof SyntaxError) res.writeHead(400).end(error.message)
      else res.writeHead(503).end('增长任务暂不可用')
    }
    return
  }
  if (req.method === 'POST' && req.url === '/internal/episode-vision-input-count') {
    await countVisionInput(req, res)
    return
  }
  if (req.method === 'GET' && req.url === '/healthz') {
    if (legacyExplorationEnabled && process.env.FOLIO_EXPLORATION_TOKEN && explorationDegraded) {
      res.writeHead(503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ service: 'agent', status: 'degraded', reason: 'exploration_storage_failed' }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    const status = health('agent')
    res.end(JSON.stringify(legacyExplorationEnabled ? status : { ...status, exploration: 'disabled' }))
    return
  }
  if (req.method === 'GET' && req.url === '/internal/status') {
    try {
      const status = await readAgentStatus(
        harness,
        BACKGROUND_CONTEXT,
        appVersion,
        startedAt,
        executionCounters,
      )
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(status))
    } catch {
      res.writeHead(503).end('status unavailable')
    }
    return
  }
  if (req.url === '/internal/model-usage' && req.method === 'GET') {
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify(pendingUsage()))
    return
  }
  if (req.url === '/internal/model-usage/ack' && req.method === 'POST') {
    try {
      let body = ''
      for await (const chunk of req) {
        body += chunk
        if (body.length > 4096) {
          res.writeHead(413).end()
          return
        }
      }
      const ids = JSON.parse(body)
      if (
        !Array.isArray(ids) ||
        ids.length > 50 ||
        !ids.every((id) => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id))
      )
        throw Error()
      acknowledgeUsage(ids)
      res.writeHead(204).end()
    } catch {
      res.writeHead(400).end()
    }
    return
  }
  if (req.method === 'POST' && req.url === '/internal/media') {
    try {
      const body = await readRequestText(req, res, 4096)
      if (body === null) return
      const result = await mediaStatus(harness, JSON.parse(body))
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(result))
    } catch {
      res.writeHead(503).end('media task unavailable')
    }
    return
  }
  const workbenchRun = /^\/internal\/workbench\/runs\/([0-9a-f-]{36})$/.exec(req.url ?? '')
  if (req.method === 'POST' && workbenchRun) {
    await streamWorkbenchRun(req, res, workbenchRun[1])
    return
  }
  const configuration = /^\/internal\/episode-configuration\/([0-9a-f-]{36})$/.exec(req.url ?? '')
  if (req.method === 'POST' && configuration) {
    const stopExecution = executionCounters.start('configuration')
    try {
      let body = ''
      for await (const part of req) {
        body += part
        if (Buffer.byteLength(body) > 65536) { res.writeHead(413).end(); return }
      }
      const result = await prepareEpisodeConfiguration(dirname(path), configuration[1], JSON.parse(body))
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
    } catch {
      res.writeHead(502).end()
    } finally {
      stopExecution()
    }
    return
  }
  const planning = /^\/internal\/editor\/([0-9a-f-]{36})\/(\d+)\/(\d+)\/planning$/.exec(req.url ?? '')
  if (req.method === 'POST' && planning) {
    const stopExecution = executionCounters.start('planning')
    try {
      const body = await readRequestText(req, res, 100000)
      if (body === null) return
      const result = await runProductionModel(
        dirname(path),
        planning[1],
        Number(planning[2]),
        Number(planning[3]),
        'planning',
        body,
      )
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(result))
    } catch (e) {
      res
        .writeHead(502)
        .end(
          JSON.stringify({
            error:
              e instanceof Error ? e.message.slice(0, 240) : '规划模型调用失败',
          }),
        )
    } finally {
      stopExecution()
    }
    return
  }
  const route = /^\/internal\/research\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/(collect|write)$/.exec(req.url ?? '')
  if (req.method === 'POST' && route) {
    const stopExecution = executionCounters.start('research')
    try {
      const body = await readRequestText(req, res, 160 * 1024)
      if (body === null) return
      const result = await research(dirname(path), route[1], route[2], body)
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
    } catch (err) {
      const message = err instanceof Error ? err.message : '取证失败'
      res.writeHead(502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: message.slice(0, 200) }))
    } finally {
      stopExecution()
    }
    return
  }
  res.writeHead(404).end()
})
server.listen(Number(process.env.AGENT_PORT ?? 4312), process.env.AGENT_HOST ?? '127.0.0.1', () => {
  console.log('Agent listening', server.address())
})

function shutdown() {
  server.close(async () => {
    await harness.close(BACKGROUND_CONTEXT)
  })
  void exploration?.then((running) => running.close(BACKGROUND_CONTEXT), () => {})
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
