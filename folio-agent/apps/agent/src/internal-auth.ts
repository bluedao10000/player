import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { serviceTokenPattern, type AgentConfig, type AgentProfile, type ServiceScope } from './agent-config.ts'

export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const routes = [
  ['scene', 'POST', /^\/internal\/story\/scene$/, 'reader-scene'],
  ['status', 'GET', /^\/internal\/status$/, 'status'],
  ['usage', 'GET', /^\/internal\/model-usage$/, 'usage'],
  ['ack', 'POST', /^\/internal\/model-usage\/ack$/, 'usage'],
  ['growth', 'POST', /^\/internal\/growth$/, 'producer'],
  ['count', 'POST', /^\/internal\/episode-vision-input-count$/, 'producer'],
  ['media', 'POST', /^\/internal\/media$/, 'producer'],
  ['workbench', 'POST', /^\/internal\/workbench\/runs\/([0-9a-f-]{36})$/, 'producer'],
  ['configuration', 'POST', /^\/internal\/episode-configuration\/([0-9a-f-]{36})$/, 'producer'],
  ['planning', 'POST', /^\/internal\/editor\/([0-9a-f-]{36})\/(\d+)\/(\d+)\/planning$/, 'producer'],
  ['research', 'POST', /^\/internal\/research\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/(collect|write)$/, 'producer'],
] as const

export function matchInternalRoute(method: string | undefined, path: string, profile: AgentProfile) {
  for (const [name, verb, pattern, scope] of routes) {
    if (method !== verb || (profile === 'reader' && scope === 'producer')) continue
    const match = pattern.exec(path)
    if (match && match[0] === path) return { name, scope, args: match.slice(1) }
  }
}

function singleHeader(req: IncomingMessage, name: string) {
  const values = req.headersDistinct?.[name]
  if (values?.length === 1 && !values[0].includes(',')) return values[0]
}

const digest = (value: string) => createHash('sha256').update(value).digest()

export function createServiceGuard(config: AgentConfig) {
  const credentials = Object.entries(config.keys).flatMap(([scope, key]) =>
    [key.current, key.previous].flatMap(value => value ? [{ scope, hash: digest(value) }] : []))
  return (req: IncomingMessage, scope: ServiceScope, required: boolean): 401 | 403 | undefined => {
    if (!config.scoped && !required) return
    const token = singleHeader(req, 'x-folio-agent-token')
    if (!token || !serviceTokenPattern.test(token)) return 401
    const hash = digest(token)
    let recognized: string | undefined
    for (const key of credentials) {
      if (timingSafeEqual(hash, key.hash)) recognized = key.scope
    }
    if (!recognized) return 401
    if (recognized !== scope) return 403
  }
}

export function validBearer(req: IncomingMessage, token: string | undefined) {
  const header = singleHeader(req, 'authorization')
  return Boolean(token && header && timingSafeEqual(digest(header), digest('Bearer ' + token)))
}
