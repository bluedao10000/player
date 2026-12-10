export class BodyTooLargeError extends Error {}

export async function readBodyBytes(request: Request, limit = 16_384) {
  const reader = request.body?.getReader()
  if (!reader) return Buffer.alloc(0)
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) {
        void reader.cancel().catch(() => {})
        throw new BodyTooLargeError('body too large')
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks, size)
  } finally {
    reader.releaseLock()
  }
}

export async function readBody(request: Request, limit = 16_384) {
  return (await readBodyBytes(request, limit)).toString('utf8')
}
