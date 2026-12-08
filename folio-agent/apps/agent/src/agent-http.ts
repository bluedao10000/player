import { createServer, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from 'node:http'
import { awaitWithContext } from '@earendil-works/chord/context'
import { health } from '@anime/shared'
import type { AgentConfig } from './agent-config.ts'
import { createAdmission, type Admission } from './admission.ts'
import type { ExecutionCounters, ExecutionKind } from './executions.ts'
import { GrowthInputError } from './growth.ts'
import { createServiceGuard, matchInternalRoute, uuid, validBearer } from './internal-auth.ts'
import { readRequestText, agentError, jsonResponse } from './request-body.ts'
import { stageDeadline, StageDeadlineError, type StageDeadline } from './stage-deadline.ts'
import { configureVisionCount } from './model-api.ts'
import type { prepareEpisodeConfiguration } from './episode-configuration-task.ts'
import type { mediaStatus } from './media.ts'
import type { growthCommand } from './growth.ts'

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>
type ConfigurationInput = Parameters<typeof prepareEpisodeConfiguration>[2]

export function createAgentServer(handler: RequestListener) {
  const server = createServer(handler)
  // Keep Node's header byte limit and retain every field inside it for credential checks.
  server.maxHeadersCount = 0
  return server
}

export async function closeAgentListener(server?: Server) {
  configureVisionCount(undefined)
  if (!server?.listening) return
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
}

type AgentDependencies = {
  admission?: Admission
  counters: ExecutionCounters
  scene(req: IncomingMessage, res: ServerResponse, token: string | undefined): Promise<void>
  status(): Promise<object>
  pendingUsage(): unknown
  acknowledgeUsage(ids: string[]): void
  growth(input: Parameters<typeof growthCommand>[1]): Promise<unknown>
  media(input: Parameters<typeof mediaStatus>[1]): Promise<unknown>
  count: Handler
  workbench(req: IncomingMessage, res: ServerResponse, id: string): Promise<void>
  configuration(id: string, input: ConfigurationInput, deadline: StageDeadline): Promise<unknown>
  planning(id: string, round: number, attempt: number, body: string, deadline: StageDeadline): Promise<unknown>
  research(id: string, phase: string, body: string, deadline: StageDeadline): Promise<unknown>
}

export function createAgentHandler(config: AgentConfig, deps: AgentDependencies): Handler {
  const authorize = createServiceGuard(config)
  const admission = deps.admission ?? createAdmission(config.maxScenes, config.maxProducerRequests)

  async function usage(req: IncomingMessage, res: ServerResponse, ack: boolean) {
    if (!ack) {
      try {
        jsonResponse(res, 200, deps.pendingUsage())
      } catch {
        agentError(res, 503, 'storage_unavailable')
      }
      return
    }
    const raw = await readRequestText(req, res, 4096)
    if (raw === null) return
    let ids: string[]
    try {
      const value = JSON.parse(raw)
      if (!Array.isArray(value) || value.length > 50 || !value.every(id => typeof id === 'string' && uuid.test(id))) {
        throw new SyntaxError()
      }
      ids = value
    } catch {
      agentError(res, 400, 'invalid_request')
      return
    }
    try {
      deps.acknowledgeUsage(ids)
      res.writeHead(204).end()
    } catch {
      agentError(res, 503, 'storage_unavailable')
    }
  }

  async function growth(req: IncomingMessage, res: ServerResponse) {
    const raw = await readRequestText(req, res, 8192)
    if (raw === null) return
    let input
    try {
      input = JSON.parse(raw)
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new SyntaxError()
    } catch {
      agentError(res, 400, 'invalid_request')
      return
    }
    if (input.mode === 'live' && !validBearer(req, config.growthToken)) {
      agentError(res, 403, 'forbidden')
      return
    }
    try {
      jsonResponse(res, 200, await deps.growth(input))
    } catch (error) {
      if (!(error instanceof GrowthInputError)) throw error
      res.writeHead(400).end(error.message)
    }
  }

  async function stage(
    req: IncomingMessage, res: ServerResponse, kind: ExecutionKind,
    maxBytes: number, operation: (body: string, deadline: StageDeadline) => Promise<unknown>,
  ) {
    const stop = deps.counters.start(kind)
    try {
      const raw = await readRequestText(req, res, maxBytes)
      if (raw === null) return
      const deadline = stageDeadline(kind === 'research' ? config.researchTimeoutMs : config.productionTimeoutMs)
      const running = Promise.resolve().then(() => {
        deadline.check()
        return operation(raw, deadline)
      })
      try {
        const result = await awaitWithContext(running, deadline.context)
        deadline.check()
        jsonResponse(res, 200, result)
      } catch (error) {
        if (deadline.signal.aborted || error instanceof StageDeadlineError) {
          agentError(res, 504, 'deadline_exceeded')
        } else if (kind === 'configuration') {
          res.writeHead(502).end()
        } else {
          const fallback = kind === 'planning' ? '规划模型调用失败' : '取证失败'
          const message = error instanceof Error ? error.message : fallback
          jsonResponse(res, 502, { error: message.slice(0, kind === 'planning' ? 240 : 200) })
        }
      } finally {
        // A response deadline ends the wait for the caller. The operation still owns its permit.
        await running.catch(() => {})
      }
    } finally {
      stop()
    }
  }

  return async (req, res) => {
    let release: (() => void) | undefined
    try {
      const target = req.url ?? ''
      if (req.method === 'GET' && target === '/healthz') {
        jsonResponse(res, 200, health('agent'))
        return
      }
      res.setHeader('Cache-Control', 'no-store')
      const route = matchInternalRoute(req.method, target, config.profile)
      if (!route) {
        agentError(res, 404, 'not_found')
        return
      }
      const { name, scope, args } = route
      const denial = authorize(req, scope, name === 'count')
      if (denial) {
        agentError(res, denial, denial === 401 ? 'unauthorized' : 'forbidden')
        return
      }
      if (scope === 'producer') {
        release = admission.tryAcquire(name === 'count' ? 'count' : 'producer')
        if (!release) {
          agentError(res, 429, 'busy')
          return
        }
      }
      switch (name) {
        case 'scene':
          await deps.scene(req, res, config.explorationToken)
          break
        case 'status':
          jsonResponse(res, 200, { ...await deps.status(), instanceId: config.instanceId, profile: config.profile })
          break
        case 'usage':
        case 'ack':
          await usage(req, res, name === 'ack')
          break
        case 'growth':
          await growth(req, res)
          break
        case 'count':
          await deps.count(req, res)
          break
        case 'media': {
          const raw = await readRequestText(req, res, 4096)
          if (raw !== null) jsonResponse(res, 200, await deps.media(JSON.parse(raw)))
          break
        }
        case 'workbench':
          await deps.workbench(req, res, args[0])
          break
        case 'configuration':
          await stage(req, res, name, 65536, (raw, deadline) => deps.configuration(args[0], JSON.parse(raw), deadline))
          break
        case 'planning':
          await stage(req, res, name, 100000, (raw, deadline) => deps.planning(args[0], Number(args[1]), Number(args[2]), raw, deadline))
          break
        case 'research':
          await stage(req, res, name, 160 * 1024, (raw, deadline) => deps.research(args[0], args[1], raw, deadline))
          break
      }
    } catch (error) {
      if (res.destroyed || res.writableEnded) return
      if (res.headersSent) {
        if (res.getHeader('Content-Type') === 'application/x-ndjson') res.end('{"type":"error"}\n')
        else res.destroy()
      } else if (error instanceof StageDeadlineError) {
        agentError(res, 504, 'deadline_exceeded')
      } else {
        agentError(res, 503, 'unavailable')
      }
    } finally {
      release?.()
    }
  }
}
