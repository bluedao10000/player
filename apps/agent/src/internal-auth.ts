import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { serviceTokenPattern, type AgentConfig, type ServiceScope } from './agent-config.ts'

const digest = (value: string) => createHash('sha256').update(value).digest()

export function createServiceGuard(config: AgentConfig) {
  const credentials = config.keys.map(({ scope, value }) => ({ scope, hash: digest(value) }))
  return (req: IncomingMessage, scope: ServiceScope): 401 | 403 | undefined => {
    const values = req.headersDistinct['x-folio-agent-token']
    if (values?.length !== 1 || !serviceTokenPattern.test(values[0])) return 401
    const hash = digest(values[0])
    let recognized: string | undefined
    for (const key of credentials) {
      if (timingSafeEqual(hash, key.hash)) recognized = key.scope
    }
    if (!recognized) return 401
    if (recognized !== scope) return 403
  }
}
