import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const site = 'https://reader.example'
const bindings = {
  SITE_URL: site,
  KNOWLEDGE_API_URL: 'https://business.example',
  GLOBAL_CONTENT_API_URL: 'https://catalog.example',
  FOLIO_GLOBAL_PUBLIC_ONLY: 'true',
  FOLIO_GLOBAL_READER: 'true',
  WALLET_CHAIN_ID: '84532',
  GLOBAL_TEST_PAYMENT_ENABLED: 'true',
}
const webpPath = '/art/bebop/spike.webp'
const pngPath = '/brand/folio-plane.png'
const walletPath = '/en/account/wallet/'
const payments = '/en/account/test-payment-orders'
const reader = 'd42fd41a-90b6-46f0-9a2a-e0e0b24f5def'
const token = 'a'.repeat(64)
const nonce = 'b'.repeat(64)
const sessionCookie = '__Host-folio_global_reader=' + token
const challengeCookie = '__Host-folio_global_wallet=' + nonce
const rejectAsset = { fetch() { assert.fail('Unexpected asset lookup') } }
let vite
let worker

before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  const module = await vite.ssrLoadModule('/src/cloudflare-worker.ts')
  worker = module.default
})
after(() => vite?.close())

function send(path, init, overrides) {
  return worker.fetch(new Request(site + path, init), { ASSETS: rejectAsset, ...bindings, ...overrides })
}

test('www issues an exact bodyless 308 before all routing for GET, HEAD and POST', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected upstream request'))
  const asset = t.mock.fn(() => assert.fail('Unexpected asset lookup'))
  const env = { ...bindings, ASSETS: { fetch: asset } }
  for (const [method, path] of [
    ['GET', webpPath + '?x=a%2Fb&x=2&y=+'],
    ['HEAD', '//foreign.example/%2Fthing?x=a%2fb&x=2'],
    ['POST', '/en/account/%E6%98%9F%20%2F?x=%252F&x=2'],
  ]) {
    const request = new Request('http://www.reader.example:8080' + path, {
      method, body: method === 'POST' ? new URLSearchParams({ action: 'verify' }) : undefined,
    })
    const response = await worker.fetch(request, env)
    assert.equal(response.status, 308)
    assert.equal(response.headers.get('Location'), site + path)
    assert.equal(response.body, null)
    assert.equal(request.bodyUsed, false)
  }
  assert.equal(upstream.mock.callCount(), 0)
  assert.equal(asset.mock.callCount(), 0)
})

test('apex assets preserve bytes, conditional and range responses, MIME, and binding 404s', async t => {
  const [webp, png] = await Promise.all([
    readFile(new URL('../public' + webpPath, import.meta.url)),
    readFile(new URL('../public' + pngPath, import.meta.url)),
  ])
  const assets = t.mock.fn(async request => {
    const path = new URL(request.url).pathname
    if (path === '/art/bebop/ein.webp') return new Response('missing from asset storage', { status: 404 })
    const headers = { 'Content-Type': path === pngPath ? 'image/png' : 'image/webp', ETag: '"fixture"' }
    if (request.headers.get('If-None-Match') === headers.ETag) return new Response(null, { status: 304, headers })
    if (request.headers.get('Range') === 'bytes=0-3') return new Response(webp.subarray(0, 4), {
      status: 206, headers: { ...headers, 'Content-Range': 'bytes 0-3/' + webp.length },
    })
    return new Response(path === pngPath ? png : webp, { headers })
  })
  const env = { ...bindings, ASSETS: { fetch: assets } }
  const original = new Request(site + webpPath + '?r=1', { headers: { 'X-Fixture': 'original' } })
  const image = await worker.fetch(original, env)
  assert.equal(assets.mock.calls[0].arguments[0], original)
  assert.equal(image.status, 200)
  assert.equal(image.headers.get('Content-Type'), 'image/webp')
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), webp)

  const conditional = await send(webpPath, { headers: { 'If-None-Match': '"fixture"' } }, env)
  assert.equal(conditional.status, 304)
  assert.equal(conditional.headers.get('ETag'), '"fixture"')
  const partial = await send(webpPath, { headers: { Range: 'bytes=0-3' } }, env)
  assert.equal(partial.status, 206)
  assert.equal(partial.headers.get('Content-Range'), 'bytes 0-3/' + webp.length)
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), webp.subarray(0, 4))
  const head = await send(webpPath, { method: 'HEAD' }, env)
  assert.equal(assets.mock.calls.at(-1).arguments[0].method, 'HEAD')
  assert.equal(head.status, 200)
  assert.deepEqual([...head.headers], [...image.headers])
  assert.equal(head.body, null)

  const brand = await send(pngPath, undefined, env)
  assert.equal(brand.headers.get('Content-Type'), 'image/png')
  assert.deepEqual(Buffer.from(await brand.arrayBuffer()), png)
  const missing = await send('/art/bebop/ein.webp', undefined, env)
  assert.equal(missing.status, 404)
  assert.equal(await missing.text(), 'missing from asset storage')
  const calls = assets.mock.callCount()
  assert.equal((await send('/art/not-indexed.webp', undefined, env)).status, 404)
  assert.equal((await send('/brand/unlisted.svg', undefined, env)).status, 404)
  const forbidden = await send(webpPath, { method: 'POST' }, env)
  assert.equal(forbidden.status, 405)
  assert.equal(forbidden.headers.get('Allow'), 'GET, HEAD')
  assert.equal(await (await send('/healthz', undefined, env)).text(), 'ok\n')
  assert.equal((await send('/en/account', undefined, env)).status, 200)
  assert.equal(assets.mock.callCount(), calls)
})

test('digest assets and English HTML keep their separate upstreams', async t => {
  const digestPath = '/i/' + '1'.repeat(64)
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(options.signal instanceof AbortSignal)
    if (url.pathname === digestPath) {
      assert.equal(url.origin, 'https://business.example')
      assert.equal(url.search, '')
      return new Response('fixture image', { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=999' } })
    }
    if (url.pathname === '/api/v1/knowledge/weekly-updates') {
      assert.equal(url.href, 'https://business.example/api/v1/knowledge/weekly-updates?region=global')
      return Response.json({ items: [] })
    }
    assert.equal(url.origin, 'https://catalog.example')
    if (url.pathname === '/api/v1/knowledge/discovery') return Response.json({ items: [] })
    assert.equal(url.pathname, '/api/v1/knowledge/worlds/fixture')
    assert.equal(url.search, '?locale=en')
    return Response.json({ work: { title: 'Fixture', hero_asset_key: digestPath + '?w=480' }, characters: [], scenes: [] })
  })
  const asset = await send(digestPath + '?w=480')
  assert.equal(asset.status, 200)
  assert.equal(asset.headers.get('Content-Type'), 'image/png')
  assert.equal(asset.headers.get('Cache-Control'), 'no-cache')
  assert.equal(await asset.text(), 'fixture image')
  assert.equal((await send('/i/01234567-89ab-cdef-0123-456789abcdef')).status, 404)
  const forbidden = await send(digestPath, { method: 'POST' })
  assert.equal(forbidden.status, 405)
  assert.equal(forbidden.headers.get('Allow'), 'GET, HEAD')

  const [home, detail] = await Promise.all([
    send('/en/'),
    send('/en/anime/fixture', undefined, { GLOBAL_IMAGE_ORIGIN: 'https://images.example' }),
  ])
  assert.equal(home.headers.get('Cache-Control'), 'public, max-age=60')
  const homeHtml = await home.text()
  assert.match(homeHtml, /rel="canonical" href="https:\/\/reader\.example\/en\/"/)
  assert.match(homeHtml, /<header>.*href="\/en\/account"/)
  for (const css of [/--page: #0b0e1a/, /@keyframes ui-fade-up/, /\.folio-feature \{/]) assert.match(homeHtml, css)
  assert.match(await detail.text(), /src="https:\/\/images\.example\/i\/1+\?w=480"/)
  assert.equal(upstream.mock.callCount(), 4)
})

test('Worker request bindings remain separate from process.env and each other', async t => {
  t.mock.property(process, 'env', { ...process.env, SITE_URL: 'https://unrelated.example' })
  const second = 'https://second.example'
  const body = new URLSearchParams({ action: 'verify', email: '' })
  const [first, next, forbidden] = await Promise.all([
    send('/en/account', { method: 'POST', headers: { Origin: site }, body }),
    worker.fetch(new Request(second + '/en/account', { method: 'POST', headers: { Origin: second }, body }), {
      ...bindings, SITE_URL: second, ASSETS: rejectAsset,
    }),
    send('/en/account', { method: 'POST', headers: { Origin: second }, body }),
  ])
  assert.deepEqual([first.status, next.status, forbidden.status], [400, 400, 403])
  assert.equal(process.env.SITE_URL, 'https://unrelated.example')
  await assert.rejects(send('/healthz', undefined, { KNOWLEDGE_API_URL: undefined }), /HTTPS KNOWLEDGE_API_URL/)
})

test('account HTML and the three browser modules are served with their original import paths', async () => {
  const account = await send('/en/account')
  assert.equal(account.headers.get('Cache-Control'), 'private, no-store')
  assert.equal(account.headers.get('Referrer-Policy'), 'no-referrer')
  const html = await account.text()
  assert.match(html, /id="wallet-sign-in" data-chain="84532"/)
  assert.match(html, /<script src="\/en\/account\/wallet\/client\.js" type="module"/)
  assert.match(html, /body:has\(\.account-layout\)/)
  assert.match(html, /<form method="post" action="\/en\/account"/)

  for (const [path, expected] of [
    [walletPath + 'client.js', /from '(\.\/discovery\.js)'/],
    [payments + '/client.js', /from '(\.\.\/wallet\/discovery\.js)'/],
    [walletPath + 'discovery.js', /export function chooseWallet\(/],
  ]) {
    const response = await send(path)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Type'), 'text/javascript; charset=utf-8')
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff')
    const found = expected.exec(await response.text())
    assert.ok(found)
    if (found[1]) assert.equal(new URL(found[1], site + path).pathname, walletPath + 'discovery.js')
    const head = await send(path, { method: 'HEAD' })
    assert.equal(head.body, null)
    assert.deepEqual([...head.headers], [...response.headers])
  }
})

function jsonPost(body, headers = {}) {
  return { method: 'POST', headers: { Origin: site, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }
}

test('Global forms and JSON endpoints reject cross-origin, wrong content type and oversized bodies', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected upstream request'))
  const form = new URLSearchParams({ action: 'verify', email: '' })
  for (const [headers, status] of [
    [{ Origin: site }, 400],
    [{ Origin: 'https://www.reader.example' }, 403],
    [{ Origin: site, 'Content-Type': 'text/plain' }, 403],
  ]) {
    const response = await send('/en/account', { method: 'POST', headers, body: form })
    assert.equal(response.status, status)
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
  }
  const method = await send('/en/account', { method: 'PUT' })
  assert.equal(method.status, 405)
  assert.equal(method.headers.get('Allow'), 'GET, HEAD, POST')
  const largeForm = new URLSearchParams({ action: 'code', email: 'x'.repeat(2049) })
  assert.equal((await send('/en/account', { method: 'POST', headers: { Origin: site }, body: largeForm })).status, 413)
  for (const headers of [{ Origin: 'https://foreign.example' }, { 'Content-Type': 'text/plain' }]) {
    assert.equal((await send(walletPath + 'challenge', jsonPost({}, headers))).status, 403)
  }
  assert.equal((await send(walletPath + 'challenge', jsonPost({ extra: 'é'.repeat(1024) }))).status, 400)
  const auth = { Cookie: sessionCookie, 'X-Reader-ID': reader }
  assert.equal((await send(payments, jsonPost({ extra: 'é'.repeat(1024) }, auth))).status, 413)
  assert.equal((await send(payments, jsonPost({}, { ...auth, Origin: 'https://foreign.example' }))).status, 403)
  assert.equal((await send(payments, jsonPost({}, { ...auth, 'X-Reader-ID': 'invalid' }))).status, 403)
  assert.equal((await send(payments + '/offer')).status, 401)
  assert.equal(upstream.mock.callCount(), 0)
})

test('wallet challenge and verify set distinct host-only cookies and pass only approved inputs', async t => {
  const address = '0x' + '1'.repeat(40)
  const message = 'reader.example wants you to sign in\nChain ID: 84532'
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, 'https://business.example')
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.deepEqual(options.headers, { 'Content-Type': 'application/json' })
    const opts = { headers: { 'Set-Cookie': 'upstream=forbidden' } }
    if (url.pathname === '/api/v1/global-reader/wallet/challenge') {
      assert.deepEqual(JSON.parse(options.body), { address, chainId: 84532 })
      return Response.json({ nonce, message }, { ...opts, status: 201 })
    }
    assert.equal(url.pathname, '/api/v1/global-reader/wallet/verify')
    assert.deepEqual(JSON.parse(options.body), { nonce, signature: 'fixture-signature' })
    return Response.json({ token }, opts)
  })
  const verify = { signature: 'fixture-signature', nonce: 'untrusted' }
  assert.equal((await send(walletPath + 'verify', jsonPost(verify))).status, 400)
  const challenge = await send(walletPath + 'challenge', jsonPost({ address, chainId: 84532, extra: 'untrusted' }))
  assert.equal(challenge.status, 201)
  assert.deepEqual(await challenge.json(), { message })
  assert.deepEqual(challenge.headers.getSetCookie(), [challengeCookie + '; Max-Age=300; Path=/; HttpOnly; Secure; SameSite=Lax'])
  const verified = await send(walletPath + 'verify', jsonPost(verify, { Cookie: challengeCookie }))
  assert.equal(verified.status, 204)
  assert.equal(verified.headers.get('Cache-Control'), 'private, no-store')
  assert.deepEqual(verified.headers.getSetCookie(), [
    '__Host-folio_global_wallet=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax',
    sessionCookie + '; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax',
  ])
  assert.equal(upstream.mock.callCount(), 2)
})

test('email, authenticated session, offer and order use the business origin and allowlisted headers', async t => {
  const payer = '0x' + '1'.repeat(40)
  const denied = {
    Authorization: 'Bearer inbound',
    Cookie: sessionCookie + '; ignored=1',
    'CF-Connecting-IP': '192.0.2.2',
    'X-Forwarded-For': '192.0.2.3',
  }
  const order = { payer }
  const offer = { token_units: '50000', credits: '1' }
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, 'https://business.example')
    assert.equal(url.search, '')
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal instanceof AbortSignal)
    const action = url.pathname.replace(/^\/api\/v1\/global-reader\//, '')
    const authorized = { Authorization: 'Bearer ' + token }
    switch (action) {
      case 'code':
        assert.equal(options.method, 'POST')
        assert.deepEqual(options.headers, { 'Content-Type': 'application/json' })
        assert.deepEqual(JSON.parse(options.body), { email: 'reader@example.test' })
        return new Response(null, { status: 204 })
      case 'session':
        assert.equal(options.method, 'GET')
        assert.deepEqual(options.headers, authorized)
        return Response.json({ id: reader, membership: { tier: 'free', credits: '1000' } })
      case 'test-payment-orders/offer':
        assert.equal(options.method, 'GET')
        assert.deepEqual(options.headers, authorized)
        return Response.json(offer)
      case 'test-payment-orders':
        assert.equal(options.method, 'POST')
        assert.deepEqual(options.headers, { ...authorized, 'X-Reader-ID': reader, 'Content-Type': 'application/json' })
        assert.deepEqual(JSON.parse(options.body), order)
        return Response.json(order, { status: 201, headers: { 'Set-Cookie': 'upstream=forbidden' } })
      default: assert.fail('Unexpected upstream path ' + url.pathname)
    }
  })
  const email = await send('/en/account', {
    method: 'POST', headers: { Origin: site, Authorization: denied.Authorization, 'X-Forwarded-For': denied['X-Forwarded-For'] },
    body: new URLSearchParams({ action: 'code', email: 'reader@example.test' }),
  })
  assert.equal(email.status, 200)
  assert.match(await email.text(), /six-digit code/)
  const account = await send('/en/account', { headers: denied })
  const html = await account.text()
  assert.match(html, /<h2>Membership<\/h2>/)
  assert.ok(html.includes('id="test-payment" data-reader="' + reader + '"'))
  assert.match(html, /test-payment-orders\/client\.js" type="module"/)
  const price = await send(payments + '/offer?client=ignored', { headers: denied })
  assert.equal(price.headers.get('Cache-Control'), 'private, no-store')
  assert.deepEqual(await price.json(), offer)
  const head = await send(payments + '/offer', { method: 'HEAD', headers: denied })
  assert.equal(head.status, price.status)
  assert.deepEqual([...head.headers], [...price.headers])
  assert.equal(head.body, null)
  const created = await send(payments, jsonPost(order, { ...denied, 'X-Reader-ID': reader }))
  assert.equal(created.status, 201)
  assert.deepEqual(created.headers.getSetCookie(), [])
  assert.deepEqual(await created.json(), order)
  assert.equal(upstream.mock.callCount(), 5)
})

test('public-only, reader, wallet chain and payment flags gate their respective routes', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname.endsWith('/discovery')) return Response.json({ items: [] })
    if (url.pathname.endsWith('/weekly-updates')) {
      assert.equal(url.search, '?region=global')
      return Response.json({ items: [] })
    }
    assert.equal(url.pathname, '/api/v1/global-reader/session')
    return Response.json({ id: reader })
  })
  const noReader = { FOLIO_GLOBAL_READER: 'false' }
  for (const path of ['/en/account', walletPath + 'client.js', payments + '/offer']) {
    assert.equal((await send(path, undefined, noReader)).status, 404)
  }
  assert.doesNotMatch(await (await send('/en/', undefined, noReader)).text(), /<header>.*href="\/en\/account"/)
  const mixed = { ...noReader, FOLIO_GLOBAL_PUBLIC_ONLY: 'false' }
  for (const path of ['/', '/robots.txt', webpPath, '/works']) {
    assert.equal((await send(path, undefined, mixed)).status, 404)
  }
  assert.equal((await send('/en/', undefined, mixed)).status, 200)
  const noWallet = { WALLET_CHAIN_ID: '1' }
  assert.equal((await send(walletPath + 'client.js', undefined, noWallet)).status, 404)
  assert.equal((await send(payments + '/client.js', undefined, noWallet)).status, 404)
  const request = { headers: { Cookie: sessionCookie } }
  assert.doesNotMatch(await (await send('/en/account', request, noWallet)).text(), /id="(?:wallet-sign-in|test-payment)"/)
  const noPayments = { GLOBAL_TEST_PAYMENT_ENABLED: 'TRUE' }
  assert.equal((await send(payments + '/offer', undefined, noPayments)).status, 404)
  assert.equal((await send(walletPath + 'client.js', undefined, noPayments)).status, 200)
  assert.doesNotMatch(await (await send('/en/account', request, noPayments)).text(), /id="test-payment"/)
  assert.equal(upstream.mock.callCount(), 6)
})
