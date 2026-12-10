import { createHash, timingSafeEqual } from 'node:crypto'
import { globalRelayHeader } from './auth-path.server'

export function trustedGlobalRelay(headers: Headers) {
  const supplied = headers.get(globalRelayHeader)
  if (!supplied || supplied.includes(',') || supplied.length > 512) return false
  const digest = (secret: string) => createHash('sha256').update(secret).digest()
  const valid = [process.env.GLOBAL_RELAY_SECRET, process.env.GLOBAL_RELAY_PREVIOUS_SECRET]
    .map(secret => timingSafeEqual(digest(supplied), digest(secret ?? '')) && !!secret)
  return valid.includes(true)
}
