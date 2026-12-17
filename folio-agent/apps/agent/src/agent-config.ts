import { BlockList, isIP } from 'node:net'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'

const serviceScopes = {
  producer: 'FOLIO_AGENT_TOKEN_PRODUCER',
  usage: 'FOLIO_AGENT_TOKEN_USAGE',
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

function isPrivateBind(host: string) {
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

export function strictStateMode(env = process.env) {
  const production = env.NODE_ENV === 'production'
  const strict = boolean(env, 'FOLIO_AGENT_STRICT', production)
  if (!strict && production) invalid('FOLIO_AGENT_STRICT')
  return strict
}

export function parseStateConfig(env = process.env) {
  const strict = strictStateMode(env)
  const instanceId = env.FOLIO_AGENT_INSTANCE_ID ?? (strict ? undefined : 'dev')
  if (!instanceId || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(instanceId)) invalid('FOLIO_AGENT_INSTANCE_ID')
  const supplied = env.AGENT_DB_PATH
  if (supplied === '' || supplied?.includes('\0') || (strict &&
    (!supplied || !isAbsolute(supplied) || supplied.endsWith('/') || ['.', '..'].includes(basename(supplied))))) {
    invalid('AGENT_DB_PATH')
  }
  const path = resolve(supplied ?? join(homedir(), '.local/share/folio/agent.sqlite'))
  return { strict, instanceId, path, adoptState: boolean(env, 'FOLIO_AGENT_ADOPT_STATE', false) }
}

export function parseAgentConfig(env = process.env) {
  const state = parseStateConfig(env)
  const host = env.AGENT_HOST ?? '127.0.0.1'
  if (!host || (state.strict && !isPrivateBind(host))) invalid('AGENT_HOST')
  const port = integer(env, 'AGENT_PORT', 4312, state.strict ? 1 : 0, 65535)
  const used = new Set<string>()
  const keys = Object.entries(serviceScopes).flatMap(([scope, name]) => {
    const current = env[name]
    if (!current) invalid(name)
    const previous = name + '_PREVIOUS'
    return [name, previous].flatMap(variable => {
      const value = env[variable]
      if (value === undefined) return []
      if (!serviceTokenPattern.test(value) || used.has(value)) invalid(variable)
      used.add(value)
      return [{ scope, value }]
    })
  })
  return {
    ...state, host, port, keys,
    maxProducerRequests: integer(env, 'FOLIO_AGENT_MAX_PRODUCER_REQUESTS', 2, 1, 256),
  }
}

export type AgentConfig = ReturnType<typeof parseAgentConfig>
export type StateConfig = ReturnType<typeof parseStateConfig>
