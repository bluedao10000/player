export function rawQuery(url: URL) {
  const [href] = url.href.split('#', 1)
  return /\?.*/.exec(href)?.[0] ?? ''
}

export function upstreamUrl(origin: string, source: URL) {
  const url = new URL(origin)
  url.pathname = source.pathname
  url.search = rawQuery(source)
  return url
}

export const validators = [
  'If-Match', 'If-None-Match', 'If-Modified-Since', 'If-Unmodified-Since',
]

export function pickHeaders(source: Headers, names: string[]) {
  const headers = new Headers()
  for (const name of names) {
    const value = source.get(name)
    if (value !== null) headers.set(name, value)
  }
  return headers
}

export function mediaType(headers: Headers) {
  return headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() ?? ''
}

export function discardBody(response: Response) {
  void response.body?.cancel().catch(() => {})
}
