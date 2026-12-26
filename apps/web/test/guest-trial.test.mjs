import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

test('guest credentials stay in the domestic chat proxy, including streaming and login', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { authRequest } = await vite.ssrLoadModule('/src/features/reader/proxy.server.ts')
  const origin = 'https://reader.example'
  const id = '60000000-0000-4000-a000-000000000001'
  const token = 'a'.repeat(64)
  const login = 'b'.repeat(64)
  const cookie = 'folio_guest=' + token
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    calls.push(headers)
    if (url.pathname.endsWith('/status')) {
      if (url.searchParams.has('characters')) {
        assert.equal(url.search, '?characters=sister%2Cfather')
        assert.equal(headers['X-Guest-Token'], undefined)
        return Response.json({ episode: 4, status: 'aired', revision: 2, characters: ['sister'] })
      }
      assert.equal(url.search, '?character=sister')
      assert.equal(headers['X-Guest-Token'], undefined)
      return Response.json({ episode: 4, status: 'aired', revision: 2, characterAvailable: true })
    }
    if (url.pathname.endsWith('/activity') && url.search) {
      assert.equal(url.search, '?kind=roleplay')
      return Response.json({ conversations: [] })
    }
    if (url.pathname.endsWith('/guest/session')) return Response.json({ id, token })
    if (url.pathname.endsWith('/events')) {
      assert.equal(url.searchParams.get('session'), id)
      return new Response('data: hello\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    }
    if (url.pathname.endsWith('/logout')) return new Response(null, { status: 204 })
    return Response.json({ token: login, returnTo: '/me' })
  })
  function send(path, post = false, cookies = cookie, suffix = '') {
    const headers = { origin, cookie: cookies, 'Content-Type': 'application/json', 'X-Reader-ID': id,
      'X-Guest-Token': 'c'.repeat(64), 'X-Guest-IP': '192.0.2.42', 'X-Forwarded-For': '192.0.2.42' }
    return authRequest(new Request(origin + '/reader-auth/' + path + suffix, {
      method: post ? 'POST' : 'GET', headers, body: post ? '{}' : undefined,
    }), path, '192.0.2.1')
  }
  assert.equal(await (await send('state')).json(), null)
  assert.equal((await send('membership')).status, 401)
  assert.equal((await send('exploration/example/branches')).status, 404)
  for (const path of ['weekly-follows', 'roleplay/serial/four/guess', 'roleplay/serial/four/reveal']) {
    assert.equal((await send(path)).status, 401)
    if (!path.endsWith('/reveal')) assert.equal((await send(path, true)).status, 401)
  }
  assert.equal((await send('guest/session')).status, 404)
  assert.equal((await send('guest/session', true, '')).headers.get('set-cookie'),
    cookie + '; Path=/reader-auth; Max-Age=604800; HttpOnly; SameSite=Lax; Secure')
  assert.equal(calls.length, 1)
  assert.equal(calls[0]['X-Guest-Token'], undefined)
  assert.equal(calls[0]['X-Guest-IP'], '192.0.2.1')
  assert.deepEqual(await (await send('guest/session', true)).json(), { id })
  assert.equal(calls.at(-1)['X-Guest-Token'], token)
  const visit = id + '/' + id
  const chat = cookies => authRequest(new Request(origin + '/reader-auth/exploration/example', {
    method: 'POST', body: '{}', headers: { origin, cookie: cookies, 'Content-Type': 'application/json', 'X-Pack-Visit': visit },
  }), 'exploration/example')
  await chat(cookie)
  assert.equal(calls.at(-1)['X-Pack-Visit'], visit)
  await chat(cookie + '; folio_pack_off=1')
  assert.equal(calls.at(-1)['X-Pack-Visit'], undefined)
  await chat(cookie + '; folio_reader=' + login)
  assert.equal(calls.at(-1)['X-Pack-Visit'], undefined)
  await send('verify', true, cookie + '; folio_pack_off=1')
  assert.equal(calls.at(-1)['X-Pack-Opt-Out'], '1')
  assert.equal(calls.at(-1)['X-Guest-Token'], token)
  const track = value => authRequest(new Request(origin + '/reader-auth/pack/visit', {
    method: 'POST', body: '{}', headers: { origin, 'Content-Type': 'application/json', 'X-Pack-Visit': value },
  }), 'pack/visit')
  assert.equal((await track('bad')).status, 400)
  await track(visit)
  assert.equal(calls.at(-1)['X-Pack-Visit'], visit)
  assert.equal(calls.at(-1)['X-Guest-Token'], undefined)
  await chat('folio_reader=' + login)
  assert.equal(calls.at(-1)['X-Pack-Visit'], undefined)
  const stream = await send('exploration/example/turns/' + id + '/events', false, cookie, '?session=' + id)
  assert.equal(calls.at(-1)['X-Guest-Token'], token)
  assert.equal(calls.at(-1).Authorization, '')
  assert.match(stream.headers.get('content-type'), /^text\/event-stream/)
  assert.equal(await stream.text(), 'data: hello\n\n')
  assert.equal((await send('activity')).status, 200)
  assert.equal(calls.at(-1)['X-Guest-Token'], token)
  assert.equal((await send('activity', false, '')).status, 401)
  assert.deepEqual(await (await send('activity', false, cookie, '?kind=roleplay&extra=omit')).json(), { conversations: [] })
  const cast = await send('roleplay/serial/four/status', false, cookie, '?characters=sister,father&unrelated=discarded')
  assert.deepEqual((await cast.json()).characters, ['sister'])
  const status = await send('roleplay/serial/four/status', false, cookie, '?character=sister&unrelated=discarded')
  assert.deepEqual(await status.json(), { episode: 4, status: 'aired', revision: 2, characterAvailable: true })
  for (const path of ['verify', 'callback/wechat', 'logout']) {
    const extra = path === 'logout' ? '; folio_reader=' + login : '; folio_flow=' + login
    const response = await send(path, path !== 'callback/wechat', cookie + extra)
    assert.equal(calls.at(-1)['X-Guest-Token'], path === 'logout' ? undefined : token)
    assert.ok(response.headers.getSetCookie().some(c => c.startsWith('folio_guest=; Path=/reader-auth; Max-Age=0;')))
    assert.ok(!(await response.text()).includes(token))
  }
})

test('a cancelled WeChat login retains the original session for retry or email login', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { authRequest } = await vite.ssrLoadModule('/src/features/reader/proxy.server.ts')
  const origin = 'https://www.codeiy.com'
  const returnTo = '/work/example/chapter/chapter_one?explore=1&session=60000000-0000-4000-a000-000000000001#exploration'
  const proof = 'a'.repeat(64)
  const guest = 'folio_guest=' + 'b'.repeat(64)
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    if (url.pathname.endsWith('/wechat/start')) {
      return Response.json({ proof, url: 'https://open.weixin.qq.com/connect/qrconnect' })
    }
    assert.equal(request.headers['X-Guest-Token'], 'b'.repeat(64))
    return Response.json({ error: 'cancelled' }, { status: 400 })
  })
  const start = await authRequest(new Request(origin + '/reader-auth/wechat/start', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ returnTo }),
  }), 'wechat/start')
  const cookies = start.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
  const response = await authRequest(new Request(origin + '/reader-auth/callback/wechat', {
    headers: { cookie: cookies + '; ' + guest },
  }), 'callback/wechat')
  const destination = new URL(response.headers.get('location'), origin)
  assert.equal(response.status, 303)
  assert.equal(destination.pathname, '/login')
  assert.equal(destination.searchParams.get('wechat'), 'cancelled')
  assert.equal(destination.searchParams.get('returnTo'), returnTo)
  assert.ok(response.headers.getSetCookie().every(value => value.includes('Max-Age=0') && !value.startsWith('folio_guest=')))
})
