const origin = 'https://img.folio.example'
const digestPath = /^\/i\/([a-f0-9]{64})$/
const widths = new Set(['240', '360', '480', '640', '800', '1200', '1280', '1600'])
const pdfPath = '/pdf/folio-app.pdf'
const pdfKey = 'published/v1/pdf/folio-app.pdf'

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.origin === origin && url.pathname === pdfPath) {
      return servePdf(request, env.PUBLISHED)
    }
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

async function servePdf(request, bucket) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
  }
  const headers = new Headers({
    'Content-Type': 'application/pdf',
    'Content-Disposition': 'inline; filename="folio-app.pdf"',
    'Cache-Control': 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
  })
  try {
    const metadata = await bucket.head(pdfKey)
    if (!metadata) return new Response(null, { status: 404 })
    headers.set('ETag', metadata.httpEtag)
    const tags = request.headers.get('If-None-Match')?.split(',').map(tag => tag.trim().replace(/^W\//, ''))
    if (tags?.some(tag => tag === '*' || tag === metadata.httpEtag)) {
      return new Response(null, { status: 304, headers })
    }
    headers.set('Content-Length', metadata.size)
    if (request.method === 'HEAD') return new Response(null, { headers })

    const rangeHeader = request.headers.get('Range')
    const ifRange = request.headers.get('If-Range')
    const range = rangeHeader && (!ifRange || ifRange === metadata.httpEtag)
      ? /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader)
      : null
    let status = 200
    let options
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, metadata.size - Number(range[2]))
      const end = range[1] && range[2] ? Math.min(Number(range[2]), metadata.size - 1) : metadata.size - 1
      if (start > end) {
        return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + metadata.size } })
      }
      options = { range: { offset: start, length: end - start + 1 } }
      headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + metadata.size)
      headers.set('Content-Length', options.range.length)
      status = 206
    }
    const object = await bucket.get(pdfKey, options)
    if (!object) return new Response(null, { status: 404 })
    if (object.httpEtag !== metadata.httpEtag) {
      await object.body.cancel()
      return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } })
    }
    return new Response(object.body, { status, headers })
  } catch {
    return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }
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
