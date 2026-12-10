import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const domestic = 'https://www.codeiy.com'
const globalSite = 'https://story2u.xyz'
const forwarded = 'X-Reader-Site-Context'
const relayHeader = 'X-Global-Relay-Secret'
const versionHeader = 'X-Global-Reader-Version'
const secret = 'fixture-current-secret'
const oldSecret = 'fixture-previous-secret'
const proof = 'a'.repeat(64)
const token = 'b'.repeat(64)
const state = 'c'.repeat(64)

let vite, proxy, paths
before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  ;[{ authRequest: proxy }, paths] = await Promise.all([
    vite.ssrLoadModule('/src/features/reader/proxy.server.ts'),
    vite.ssrLoadModule('/src/features/reader/auth-path.server.ts'),
  ])
})
after(() => vite?.close())

function setup(t, fetcher) {
  const env = {
    GLOBAL_RELAY_SECRET: secret,
    GLOBAL_RELAY_PREVIOUS_SECRET: oldSecret,
    GLOBAL_SITE_URL: globalSite,
    KNOWLEDGE_API_URL: 'http://api:4311',
  }
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
  const saved = globalThis.fetch
  t.after(() => { globalThis.fetch = saved })
  globalThis.fetch = fetcher
}

function call(path, { method = 'GET', headers = {}, body, query = '', origin = domestic } = {}) {
  return proxy(new Request(domestic + '/reader-auth/' + path + query, {
    method,
    headers: { origin, 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), path)
}

const globalHeaders = { [relayHeader]: secret }
const signedIn = { ...globalHeaders, Cookie: 'folio_reader=' + token, 'X-Reader-ID': 'reader-id' }

test('authenticates global reads and preserves the ordinary domestic contracts', async t => {
  const calls = []
  setup(t, (url, init) => {
    const headers = new Headers(init.headers)
    calls.push({ path: url.pathname, headers })
    const global = headers.get(forwarded) === 'global-v1'
    const methods = url.pathname.endsWith('/methods')
    return Response.json(methods ? (global ? { wechat: false, google: true, wallet: true } : { wechat: true })
      : global ? { paymentAvailable: false, offers: [] } : { plans: [{ fen: 2000 }], orders: [] },
    { headers: global ? { [versionHeader]: '1' } : {} })
  })
  for (const headers of [{}, { [relayHeader]: 'incorrect', [forwarded]: 'global-v1' }]) {
    const response = await call('methods', { headers })
    assert.deepEqual(await response.json(), { wechat: true })
    assert.equal(response.headers.get(versionHeader), null)
  }
  for (const value of [secret, oldSecret]) {
    const response = await call('methods', { headers: { [relayHeader]: value } })
    assert.deepEqual(await response.json(), { wechat: false, google: true, wallet: true })
    assert.equal(response.headers.get(versionHeader), '1')
  }
  const domesticMembership = await call('membership', { headers: { Cookie: 'folio_reader=' + token, [forwarded]: 'global-v1' } })
  assert.deepEqual(await domesticMembership.json(), { plans: [{ fen: 2000 }], orders: [] })
  assert.equal(domesticMembership.headers.get(versionHeader), null)
  const globalMembership = await call('membership', { headers: signedIn })
  assert.deepEqual(await globalMembership.json(), { paymentAvailable: false, offers: [] })
  assert.equal(globalMembership.headers.get(versionHeader), '1')

  for (const { headers } of calls) assert.equal(headers.get(relayHeader), null)
  assert.equal(calls[1].headers.get(forwarded), null)
  assert.equal(calls[4].headers.get(forwarded), null)
  assert.equal(calls[5].headers.get('Authorization'), 'Bearer ' + token)
})

test('fails closed for encoded routes, missing credentials and mixed deployments', async t => {
  let fetchCount = 0
  setup(t, () => {
    fetchCount++
    return Response.json({ wechat: true })
  })
  const id = '12345678-abcd-4234-8901-123456789abc'
  for (const [path, method] of [
    ['google/start', 'GET'], ['google/callback', 'GET'], ['google/confirm-email', 'POST'],
    ['wallet/challenge', 'POST'], ['wallet/verify', 'POST'], ['wallet/link/challenge', 'POST'],
    ['wallet/link/verify', 'POST'], ['wallet/unlink', 'POST'], ['payment-orders', 'GET'],
    ['payment-orders', 'POST'], ['payment-orders/' + id, 'GET'], ['payment-orders/' + id + '/transactions', 'POST'],
  ]) {
    assert.equal((await call(path, { method, headers: { [relayHeader]: 'wrong' } })).status, 404)
  }
  for (const [path, method] of [
    ['wechat/start', 'POST'], ['wechat/link', 'POST'], ['callback/wechat', 'GET'],
    ['membership/checkout', 'POST'], ['google/%73tart', 'GET'], ['%67oogle/start', 'GET'],
    ['payment-orders/' + id + '%2ftransactions', 'POST'], ['payment-orders/not-a-uuid', 'GET'],
    ['wallet/challenge', 'GET'],
  ]) {
    assert.equal((await call(path, { method, headers: signedIn })).status, 404)
  }
  assert.equal((await call('wallet/challenge', { method: 'POST', headers: globalHeaders, origin: globalSite })).status, 403)
  assert.equal(fetchCount, 0)
  for (const path of ['methods', 'membership']) {
    const response = await call(path, { headers: signedIn })
    assert.equal(response.status, 502)
    assert.equal(response.headers.get(versionHeader), null)
  }
})

test('maps the Google navigation and proof cookies across the private adapter', async t => {
  let callbackReply = { locale: 'ja', returnTo: '/ja/me', token }
  setup(t, (url, init) => {
    const headers = new Headers(init.headers)
    assert.equal(headers.get(forwarded), 'global-v1')
    assert.equal(headers.get(relayHeader), null)
    assert.equal(headers.get('Cookie'), null)
    assert.equal(init.method, 'POST')
    const body = JSON.parse(init.body)
    switch (url.pathname) {
      case '/api/v1/reader/google/start':
        assert.deepEqual(body, { locale: 'ja', returnTo: '/ja/me' })
        return Response.json({ url: paths.googleAuthorization + '?redirect_uri=' +
          encodeURIComponent(paths.googleCallbackUrl(globalSite)), proof })
      case '/api/v1/reader/google/finish':
        assert.deepEqual(body, { proof, state, code: 'provider-code', denied: false })
        assert.equal(url.search, '')
        return Response.json(callbackReply)
      case '/api/v1/reader/google/confirm-email':
        assert.deepEqual(body, { proof, code: '123456' })
        return Response.json({ token })
      default:
        assert.fail(url.pathname)
    }
  })
  const start = await call('google/start', { headers: globalHeaders, query: '?locale=ja&returnTo=%2Fja%2Fme' })
  assert.equal(start.status, 302)
  assert.ok(start.headers.get('Location').startsWith(paths.googleAuthorization + '?'))
  assert.equal(start.headers.get('Referrer-Policy'), 'no-referrer')
  assert.deepEqual(start.headers.getSetCookie(), [
    `folio_google_flow=${proof}; Path=/api/auth/google/callback; Max-Age=600; HttpOnly; SameSite=Lax; Secure`,
  ])
  const callback = () => call('google/callback', {
    headers: { ...globalHeaders, Cookie: 'folio_google_flow=' + proof },
    query: '?code=provider-code&state=' + state,
  })
  const done = await callback()
  assert.equal(done.status, 303)
  assert.equal(done.headers.get('Location'), '/ja/login?returnTo=%2Fja%2Fme')
  assert.equal(await done.text(), '')
  assert.ok(done.headers.getSetCookie().some(c => c.startsWith(`folio_reader=${token};`)))
  assert.ok(done.headers.getSetCookie().some(c => c.startsWith('folio_google_flow=;')))
  callbackReply = { locale: 'en', returnTo: '/en/anime/tidepost#resume', continuation: proof }
  const pending = await callback()
  assert.equal(pending.headers.get('Location'), '/en/login?returnTo=%2Fen%2Fanime%2Ftidepost%23resume&google=confirm-email')
  assert.ok(pending.headers.getSetCookie().some(c => c.startsWith(`folio_google_continuation=${proof};`)))
  const confirm = await call('google/confirm-email', {
    method: 'POST', headers: { ...globalHeaders, Cookie: 'folio_google_continuation=' + proof },
    body: { code: '123456', proof: 'ignored', email: 'attacker@example.test' },
  })
  assert.equal(confirm.status, 204)
  assert.equal(confirm.headers.getSetCookie().length, 2)
  const duplicate = await call('google/callback', {
    headers: { ...globalHeaders, Cookie: 'folio_google_flow=' + proof },
    query: '?code=provider-code&state=' + state + '&state=' + state,
  })
  assert.equal(duplicate.status, 303)
  assert.match(duplicate.headers.get('Location'), /google=expired$/)
  assert.equal(duplicate.headers.getSetCookie().length, 1)
})

test('keeps SIWE guest and link proofs in separate cookies', async t => {
  setup(t, (url, init) => {
    const linking = url.pathname.includes('/link/')
    if (url.pathname.endsWith('/challenge')) return Response.json({ nonce: state, message: 'Sign in', proof }, { status: 201 })
    assert.equal(JSON.parse(init.body).proof, proof)
    return linking ? new Response(null, { status: 204 }) : Response.json({ token })
  })
  for (const [prefix, headers, name] of [
    ['wallet/', globalHeaders, 'folio_wallet_flow'],
    ['wallet/link/', signedIn, 'folio_wallet_link_flow'],
  ]) {
    const challenge = await call(prefix + 'challenge', { method: 'POST', headers, body: { chainId: 8453 } })
    assert.equal(challenge.status, 201)
    assert.deepEqual(await challenge.json(), { nonce: state, message: 'Sign in' })
    assert.ok(challenge.headers.getSetCookie()[0].startsWith(`${name}=${proof};`))
    const verify = await call(prefix + 'verify', {
      method: 'POST', headers: { ...headers, Cookie: [headers.Cookie, `${name}=${proof}`].filter(Boolean).join('; ') },
      body: { nonce: state, signature: 'signed', proof: 'ignored' },
    })
    assert.equal(verify.status, 204)
    assert.ok(verify.headers.getSetCookie().some(c => c.startsWith(`${name}=;`)))
  }
})
