import { setTimeout as delay } from 'node:timers/promises'

export async function readSourcePair<A, B>(
  first: (signal: AbortSignal) => Promise<A>,
  second: (signal: AbortSignal) => Promise<B>,
  parent?: AbortSignal,
): Promise<[A, B]> {
  parent?.throwIfAborted()
  const controller = new AbortController()
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal
  const reads = [Promise.resolve().then(() => first(signal)), Promise.resolve().then(() => second(signal))] as const
  try {
    return await Promise.all(reads)
  } catch (error) {
    controller.abort(error)
    await Promise.allSettled(reads)
    throw error
  }
}

export async function fetchSourceText(url: string, signal?: AbortSignal) {
  const host = new URL(url).hostname
  const maxBytes = host === 'animin.jp' ? 3_000_000 : 2_000_000
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted()
    try {
      const timeout = AbortSignal.timeout(25000)
      const response = await fetch(url, {
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: { 'User-Agent': 'FolioKnowledge/1.0 (+https://www.folio.example/)' },
      })
      if (!response.ok || !response.body) throw Error('来源 HTTP ' + response.status)
      const chunks = []
      let size = 0
      for await (const bytes of response.body) {
        size += bytes.length
        if (size > maxBytes) throw Error('来源文档超出大小限制')
        chunks.push(bytes)
      }
      signal?.throwIfAborted()
      return Buffer.concat(chunks).toString('utf8')
    } catch (error) {
      signal?.throwIfAborted()
      const failure = error instanceof Error ? error : Error(String(error))
      const cause = failure.cause as { code?: string; message?: string } | undefined
      const network = failure.name === 'TimeoutError' || failure.message === 'terminated' ||
        (failure.message === 'fetch failed' && cause?.message !== 'unexpected redirect')
      if (!network || attempt >= 3)
        throw Error(host + ' · ' + failure.message + (cause?.code ? ' (' + cause.code + ')' : ''), { cause: failure })
      await delay(300 * attempt, undefined, { signal })
    }
  }
}
