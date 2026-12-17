import { createServer, type RequestListener } from 'node:http'
import type { AgentConfig } from './agent-config.ts'
import { createServiceGuard } from './internal-auth.ts'
import { isMediaJob, type MediaJob } from './media.ts'
import { readRequestText, agentError, jsonResponse } from './request-body.ts'

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const mediaRoute = 'POST /internal/media'
const usageRoute = 'GET /internal/model-usage'
const ackRoute = 'POST /internal/model-usage/ack'

export function createAgentServer(handler: RequestListener) {
  const server = createServer(handler)
  // Retain every field inside Node's header byte limit to detect duplicate credentials.
  server.maxHeadersCount = 0
  return server
}

type AgentDependencies = {
  pendingUsage(): unknown
  acknowledgeUsage(ids: string[]): void
  media(job: MediaJob): Promise<unknown>
}

export function createAgentHandler(config: AgentConfig, deps: AgentDependencies): RequestListener {
  const authorize = createServiceGuard(config)
  let active = 0
  return async (req, res) => {
    const route = req.method + ' ' + req.url
    if (route === 'GET /healthz') return jsonResponse(res, 200, { service: 'agent', status: 'ok' })
    res.setHeader('Cache-Control', 'no-store')
    if (route !== mediaRoute && route !== usageRoute && route !== ackRoute)
      return agentError(res, 404, 'not_found')
    const media = route === mediaRoute
    const denial = authorize(req, media ? 'producer' : 'usage')
    if (denial) return agentError(res, denial, denial === 401 ? 'unauthorized' : 'forbidden')
    if (media && active >= config.maxProducerRequests) return agentError(res, 429, 'busy')
    if (media) active++
    try {
      if (route === usageRoute) return jsonResponse(res, 200, deps.pendingUsage())
      const raw = await readRequestText(req, res, 4096)
      if (raw === null) return
      let input: unknown
      try {
        input = JSON.parse(raw)
      } catch {
        return agentError(res, 400, 'invalid_request')
      }
      if (media) {
        if (!isMediaJob(input)) return agentError(res, 400, 'invalid_request')
        return jsonResponse(res, 200, await deps.media(input))
      }
      if (!Array.isArray(input) || input.length > 50 || !input.every(id => typeof id === 'string' && uuid.test(id)))
        return agentError(res, 400, 'invalid_request')
      deps.acknowledgeUsage(input)
      res.writeHead(204).end()
    } catch {
      agentError(res, 503, media ? 'unavailable' : 'storage_unavailable')
    } finally {
      if (media) active--
    }
  }
}
