export class BodyTooLargeError extends Error {}

export async function readBodyBytes(request: Request | Response, limit = 16_384) {
  const reader = request.body?.getReader()
  if (!reader) return new Uint8Array(0)
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        void reader.cancel().catch(() => {})
        throw new BodyTooLargeError('body too large')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

export async function readBody(request: Request | Response, limit = 16_384) {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await readBodyBytes(request, limit))
}
