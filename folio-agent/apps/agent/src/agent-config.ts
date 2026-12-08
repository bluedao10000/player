import { realpathSync } from 'node:fs'
import { BlockList, isIP } from 'node:net'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

export type AgentProfile = 'reader' | 'producer'
export const serviceScopes = {
  'reader-scene': 'FOLIO_AGENT_TOKEN_READER_SCENE',
  usage: 'FOLIO_AGENT_TOKEN_USAGE',
  status: 'FOLIO_AGENT_TOKEN_STATUS',
  producer: 'FOLIO_AGENT_TOKEN_PRODUCER',
} as const
export type ServiceScope = keyof typeof serviceScopes
export const serviceTokenPattern = /^[A-Za-z0-9_-]{32,128}$/

const ipv4 = new BlockList()
for (const [network, bits] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10]] as const) {
  ipv4.addSubnet(network, bits)
}
const ipv6 = new BlockList()
ipv6.addAddress('::1', 'ipv6')
ipv6.addSubnet('fc00::', 7, 'ipv6')

export function isPrivateBind(host: string) {
  if (host.includes('%')) return false
  const family = isIP(host)
  return family === 4 ? ipv4.check(host) : family === 6 && ipv6.check(host, 'ipv6')
}

function invalid(name: string): never {
  throw new Error('Invalid or missing ' + name)
}

function boolean(env: NodeJS.ProcessEnv, name: string, fallback: boolean) {
  const value = env[name]
  if (value === undefined) return fallback
  if (value !== '0' && value !== '1') invalid(name)
  return value === '1'
}

function integer(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number) {
  const value = env[name]
  if (value === undefined) return fallback
  if (!/^\d+$/.test(value)) invalid(name)
  const number = Number(value)
  if (number < min || number > max) invalid(name)
  return number
}

export const sceneTimeout = (env = process.env) => integer(env, 'FOLIO_AGENT_SCENE_TIMEOUT_MS', 420000, 1, 2147483647)
export const productionTimeout = (env = process.env) => integer(env, 'FOLIO_AGENT_PRODUCTION_TIMEOUT_MS', 150000, 1, 2147483647)
export const researchTimeout = (env = process.env) => integer(env, 'FOLIO_AGENT_RESEARCH_TIMEOUT_MS', 420000, 1, 2147483647)

export function strictStateMode(env = process.env) {
  const production = env.NODE_ENV === 'production'
  const strict = boolean(env, 'FOLIO_AGENT_STRICT', production)
  if (!strict && production) invalid('FOLIO_AGENT_STRICT')
  return strict
}

export function parseStateConfig(env = process.env, directoryOverride?: string, legacyDefaultDirectory?: string) {
  const strict = strictStateMode(env)
  const profile = env.FOLIO_AGENT_PROFILE ?? (strict ? undefined : 'producer')
  if (profile !== 'reader' && profile !== 'producer') invalid('FOLIO_AGENT_PROFILE')
  const instanceId = env.FOLIO_AGENT_INSTANCE_ID ?? (strict ? undefined : 'dev')
  if (!instanceId || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(instanceId)) invalid('FOLIO_AGENT_INSTANCE_ID')
  const supplied = env.AGENT_DB_PATH
  if (supplied === '' || supplied?.includes('\0') || (strict &&
    (!supplied || !isAbsolute(supplied) || supplied.endsWith('/') || ['.', '..'].includes(basename(supplied))))) {
    invalid('AGENT_DB_PATH')
  }
  const path = strict && supplied ? supplied
    : directoryOverride !== undefined ? resolve(directoryOverride, 'agent.sqlite')
    : resolve(supplied ?? join(legacyDefaultDirectory ?? join(homedir(), '.local/share/folio'), 'agent.sqlite'))
  if (strict && directoryOverride !== undefined) {
    if (!isAbsolute(directoryOverride) || directoryOverride.includes('\0')) invalid('AGENT_DB_PATH')
    const configuredDir = dirname(path)
    if (directoryOverride !== configuredDir) {
      let matches = false
      try { matches = realpathSync.native(directoryOverride) === realpathSync.native(configuredDir) } catch { /* Unresolvable alias. */ }
      if (!matches) throw new Error('Positional state directory does not match AGENT_DB_PATH')
    }
  }
  return { strict, profile: profile as AgentProfile, instanceId, path, adoptState: boolean(env, 'FOLIO_AGENT_ADOPT_STATE', false) }
}

export function parseAgentConfig(env = process.env) {
  const state = parseStateConfig(env)
  const { strict, profile } = state
  const host = env.AGENT_HOST ?? '127.0.0.1'
  if (!host || (strict && !isPrivateBind(host))) invalid('AGENT_HOST')
  const port = integer(env, 'AGENT_PORT', 4312, strict ? 1 : 0, 65535)
  const explorationToken = env.FOLIO_EXPLORATION_TOKEN || undefined
  const growthToken = env.FOLIO_GROWTH_REVIEW_TOKEN || undefined
  const validBearer = (value: string | undefined) => value !== undefined && /^[!-~]{32,}$/.test(value) && !value.includes(',')
  if (strict && !validBearer(explorationToken)) invalid('FOLIO_EXPLORATION_TOKEN')
  if (strict && profile === 'producer' && env.FOLIO_GROWTH_REVIEW_TOKEN !== undefined && !validBearer(growthToken)) {
    invalid('FOLIO_GROWTH_REVIEW_TOKEN')
  }
  const keys: Partial<Record<ServiceScope, { current: string; previous?: string }>> = {}
  const used = new Set([explorationToken, growthToken])
  for (const [scope, name] of Object.entries(serviceScopes) as [ServiceScope, string][]) {
    const current = env[name]
    const previousName = name + '_PREVIOUS'
    const previous = env[previousName]
    if (current === undefined) {
      if (previous !== undefined) invalid(previousName)
      if (strict && (scope !== 'producer' || profile === 'producer')) invalid(name)
      continue
    }
    for (const [value, variable] of [[current, name], [previous, previousName]] as const) {
      if (value === undefined) continue
      if (!serviceTokenPattern.test(value) || used.has(value)) invalid(variable)
      used.add(value)
    }
    keys[scope] = { current, previous }
  }
  return {
    ...state, host, port, keys, scoped: Object.keys(keys).length > 0, explorationToken, growthToken,
    maxScenes: integer(env, 'FOLIO_AGENT_MAX_SCENES', 2, 1, 256),
    maxProducerRequests: integer(env, 'FOLIO_AGENT_MAX_PRODUCER_REQUESTS', 2, 1, 256),
    sceneTimeoutMs: sceneTimeout(env), productionTimeoutMs: productionTimeout(env), researchTimeoutMs: researchTimeout(env),
    version: env.APP_VERSION ?? 'dev',
  }
}

export type AgentConfig = ReturnType<typeof parseAgentConfig>
export type StateConfig = ReturnType<typeof parseStateConfig>
