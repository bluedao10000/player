import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { isPrivateBind } from './agent-config.ts'
import { officialOpenAIConfig } from './content-config.ts'
import { readRequestText } from './request-body.ts'

export const countPath = '/internal/episode-vision-input-count'
export type VisionCountClient = (body: string, signal?: AbortSignal) => Promise<number | undefined>

function positiveCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function createVisionCountClient(address: AddressInfo, key?: string, transport: typeof fetch = fetch): VisionCountClient | undefined {
  const host = address.address === '0.0.0.0' ? '127.0.0.1' : address.address === '::' ? '::1' : address.address
  if (!key || !isPrivateBind(host)) return
  const url = 'http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + address.port + countPath
  return async (body, parent) => {
    const timeout = AbortSignal.timeout(22000)
    const response = await transport(url, {
      method: 'POST', body, redirect: 'error',
      headers: { 'X-Folio-Agent-Token': key, 'Content-Type': 'application/json' },
      signal: parent ? AbortSignal.any([parent, timeout]) : timeout,
    })
    if (!response.ok) return
    const { input_tokens } = await response.json()
    if (positiveCount(input_tokens)) return input_tokens
  }
}

export async function countVisionInput(req: IncomingMessage, res: ServerResponse, transport: typeof fetch = fetch) {
  const reply = (status: number, body: object) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
  const raw = await readRequestText(req, res, 4_000_000)
  if (raw === null) return
  let input: { model: string; input: unknown; text: unknown }
  try {
    const data = JSON.parse(raw)
    const message = data?.input?.[0]
    if (typeof data?.model !== 'string' || !/^[\w.-]{1,80}$/.test(data.model) ||
        !Array.isArray(data.input) || data.input.length !== 1 || message?.role !== 'user' ||
        !Array.isArray(message.content) || message.content.length > 12) throw Error('invalid')
    const content = message.content.map((item: { type: string; text?: string; image_url?: string }) => {
      if (item?.type === 'input_text' && typeof item.text === 'string') return { type: item.type, text: item.text }
      if (item?.type === 'input_image' && typeof item.image_url === 'string' &&
          /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(item.image_url)) return { type: item.type, image_url: item.image_url }
      throw Error('invalid')
    })
    input = { model: data.model, input: [{ role: 'user', content }], text: { format: { type: 'json_object' } } }
  } catch {
    reply(400, { error: 'invalid_request' })
    return
  }
  try {
    const api = officialOpenAIConfig()
    const response = await transport(api.base + '/responses/input_tokens', { method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer ' + api.key, 'Content-Type': 'application/json' },
      body: JSON.stringify(input), signal: AbortSignal.timeout(20000),
    })
    if (!response.ok) throw Error('count unavailable')
    const { input_tokens } = await response.json()
    if (!positiveCount(input_tokens)) throw Error('invalid count')
    reply(200, { input_tokens })
  } catch {
    reply(503, { error: 'unavailable' })
  }
}
