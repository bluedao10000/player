import type { ServerResponse } from 'node:http'

// Send 413 before leaving the iterator: exiting a Node request iterator can close the stream.
export async function readRequestText(req: AsyncIterable<Buffer>, res: ServerResponse, maxBytes: number) {
  const parts: Buffer[] = []
  let size = 0
  for await (const part of req) {
    size += part.length
    if (size > maxBytes) {
      res.writeHead(413, { 'Content-Type': 'application/json' }).end('{"error":"payload_too_large"}')
      return null
    }
    parts.push(part)
  }
  return Buffer.concat(parts, size).toString('utf8')
}

export function jsonResponse(res: ServerResponse, status: number, value: unknown) {
  if (res.destroyed || res.writableEnded) return
  const body = JSON.stringify(value)
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(body)
}

export function agentError(res: ServerResponse, status: number, error: string) {
  if (res.destroyed || res.writableEnded) return
  if (status === 429) res.setHeader('Retry-After', '2')
  if (status === 401) res.setHeader('WWW-Authenticate', 'FolioAgent realm="folio-agent"')
  jsonResponse(res, status, { error })
}
