const origin = 'https://img.folio.example'
const digestPath = /^\/i\/([a-f0-9]{64})$/
const widths = new Set(['240', '360', '480', '640', '800', '1200', '1280', '1600'])

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const sha = digestPath.exec(url.pathname)?.[1]
    const width = url.searchParams.get('w')
    if (url.origin !== origin || !sha || !widths.has(width) ||
        url.searchParams.size !== 2 || url.searchParams.get('format') !== 'webp' ||
        !['GET', 'HEAD'].includes(request.method) ||
        ['authorization', 'cookie', 'range', 'if-range'].some(name => request.headers.has(name))) {
      return fetch(request)
    }

    const cacheKey = new Request(origin + url.pathname + '?published-webp-v1=' + width)
    const hit = await caches.default.match(cacheKey).catch(() => undefined)
    if (hit) return reply(hit, request, 'r2-HIT')

    const key = 'published/v1/' + sha + '-w' + width + '.webp'
    let object
    try {
      object = request.method === 'HEAD'
        ? await env.PUBLISHED.head(key)
        : await env.PUBLISHED.get(key)
    } catch {
      return fallback(request, url)
    }
    if (!object) return fallback(request, url)

    const response = new Response(object.body ?? null, {
      headers: {
        'Content-Type': 'image/webp',
        'Content-Length': String(object.size),
        'Cache-Control': 'public, max-age=86400',
        ETag: object.httpEtag,
        'Access-Control-Allow-Origin': 'https://www.folio.example',
        'Access-Control-Expose-Headers': 'ETag, X-Folio-Image',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'X-Content-Type-Options': 'nosniff',
      },
    })
    if (request.method === 'GET')
      ctx.waitUntil(caches.default.put(cacheKey, response.clone()).catch(() => {}))
    return reply(response, request, 'r2-MISS')
  },
}

async function fallback(request, url) {
  try {
    const sized = await fetch(request)
    if (sized.ok || sized.status === 304) return sized
    await sized.body?.cancel()
  } catch {
    // The bare URL can still be served even when the transform fails.
  }
  url.search = ''
  const headers = new Headers(request.headers)
  headers.delete('If-None-Match')
  headers.delete('If-Modified-Since')
  const response = await fetch(new Request(url, { method: request.method, headers }))
  const outgoing = new Headers(response.headers)
  outgoing.set('Cache-Control', 'private, no-store')
  outgoing.set('X-Folio-Image', 'origin-fallback')
  return new Response(response.body, { status: response.status, headers: outgoing })
}

function reply(response, request, cache) {
  const headers = new Headers(response.headers)
  headers.set('X-Folio-Image', cache)
  const wanted = request.headers.get('If-None-Match')?.split(',').map(s => s.trim().replace(/^W\//, ''))
  if (wanted?.some(value => value === '*' || value === headers.get('etag'))) {
    headers.delete('content-length')
    return new Response(null, { status: 304, headers })
  }
  return new Response(request.method === 'HEAD' ? null : response.body, { headers })
}
