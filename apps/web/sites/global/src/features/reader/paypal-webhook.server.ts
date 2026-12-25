import { BodyTooLargeError, readBodyBytes } from '../../lib/request-body.server'

export const paypalWebhookAction = 'paypal/webhook'
const webhookLimit = 262_144
const signatureHeaders = [
  'PAYPAL-AUTH-ALGO', 'PAYPAL-CERT-URL', 'PAYPAL-TRANSMISSION-ID',
  'PAYPAL-TRANSMISSION-SIG', 'PAYPAL-TRANSMISSION-TIME',
]

export async function forwardPayPalWebhook(request: Request, options: {
  target: URL
  headers?: HeadersInit
  hasQuery?: boolean
  timeout: number
}) {
  const responseHeaders = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex',
    'X-Content-Type-Options': 'nosniff',
    'Content-Type': 'application/json',
  })
  const reply = (status: number, body: BodyInit | null = null) => new Response(body, { status, headers: responseHeaders })
  if (request.method !== 'POST') {
    responseHeaders.set('Allow', 'POST')
    return reply(405)
  }
  if (options.hasQuery || request.url.includes('?')) return reply(400)
  if (!options.headers) return reply(503)

  const type = request.headers.get('Content-Type') ?? ''
  const encoding = request.headers.get('Content-Encoding')?.toLowerCase()
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:[\w-]+|"[\w-]+"))?$/i.test(type) ||
    (encoding !== undefined && encoding !== 'identity')) return reply(415)
  const length = request.headers.get('Content-Length')
  if (length !== null && !/^\d+$/.test(length)) return reply(400)
  if (length !== null && Number(length) > webhookLimit) {
    void request.body?.cancel().catch(() => {})
    return reply(413)
  }

  const headers = new Headers(options.headers)
  headers.set('Content-Type', type)
  const encoder = new TextEncoder()
  for (const name of signatureHeaders) {
    const value = request.headers.get(name)
    if (!value || encoder.encode(value).byteLength > 4096 || /[,\x00-\x1f\x7f-\x9f]/.test(value)) return reply(400)
    headers.set(name, value)
  }

  let body
  try {
    body = await readBodyBytes(request, webhookLimit)
    const event: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body))
    if (!event || typeof event !== 'object' || Array.isArray(event)) return reply(400)
  } catch (error) {
    return reply(error instanceof BodyTooLargeError ? 413 : 400)
  }

  try {
    const upstream = await fetch(options.target, {
      method: 'POST', headers, body, cache: 'no-store', redirect: 'manual',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(options.timeout)]),
    })
    if (upstream.status >= 300 && upstream.status < 400) {
      void upstream.body?.cancel().catch(() => {})
      return reply(502)
    }
    return reply(upstream.status, upstream.body)
  } catch {
    return reply(503)
  }
}
