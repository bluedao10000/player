import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

test('iOS scopes guest grants to domestic chat and sign-in, taking the IP only from the adapter', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { iosAccountRequest } = await vite.ssrLoadModule('/src/features/reader/ios-account.server.ts')
  const token = 'a'.repeat(64)
  const id = '60000000-0000-4000-a000-000000000001'
  const ip = '192.0.2.1'
  let sent
  t.mock.method(globalThis, 'fetch', async (_, { headers }) => {
    sent = headers
    return Response.json({ id, token })
  })
  function send(path, post = true, extra = {}) {
    sent = undefined
    const headers = { 'Content-Type': 'application/json', 'X-Reader-ID': id, 'X-Guest-Token': token,
      'X-Guest-IP': '192.0.2.123', cookie: 'folio_reader=' + token, ...extra }
    return iosAccountRequest(new Request('https://reader.example/ios-account/' + path,
      { headers, method: post ? 'POST' : 'GET', body: post ? '{}' : undefined }), path, ip)
  }
  assert.equal((await send('guest/session', false)).status, 404)
  const grant = await send('guest/session', true, { 'X-Guest-Token': '' })
  assert.deepEqual(await grant.json(), { id, token })
  assert.equal(grant.headers.get('set-cookie'), null)
  assert.match(grant.headers.get('cache-control'), /no-store/)
  assert.equal(sent['X-Guest-IP'], ip)
  for (const path of ['exploration/book', 'roleplay/book/one/confirm', 'roleplay/book/one/sessions/' + id]) {
    await send(path)
    assert.equal(sent['X-Guest-Token'], token)
    assert.equal(sent['X-Reader-ID'], id)
    assert.equal(sent['X-Guest-IP'], ip)
    assert.equal(sent.Authorization, '')
  }
  for (const path of ['verify', 'native/apple', 'native/wechat', 'exploration/book', 'roleplay/book/one']) {
    await send(path, !path.endsWith('book') && !path.endsWith('one'))
    assert.equal(sent['X-Guest-Token'], token)
    assert.equal(sent['X-Guest-IP'], undefined)
  }
  assert.equal((await send('exploration/book/branches', false)).status, 404)
  assert.equal(sent, undefined)
  for (const path of ['state', 'membership', 'roleplay/book/one/status']) {
    await send(path, false)
    assert.equal(sent['X-Guest-Token'], undefined)
  }
  for (const path of ['native/link/wechat', 'bookmark', 'native/store/receipt', 'code']) {
    await send(path)
    assert.equal(sent['X-Guest-Token'], undefined)
  }
  for (const path of ['weekly-follows', 'roleplay/book/one/guess', 'roleplay/book/one/reveal']) {
    assert.equal((await send(path, false)).status, 401)
    assert.equal(sent, undefined)
  }
  await send('exploration/book', true, { Authorization: 'Bearer ' + 'b'.repeat(64) })
  assert.equal(sent['X-Guest-Token'], undefined)
  await send('exploration/book', true, { 'X-Guest-Token': 'bad' })
  assert.equal(sent['X-Guest-Token'], undefined)
})

test('iOS event streams keep the session, reader and cancellation, including old-server fallback', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { iosAccountRequest } = await vite.ssrLoadModule('/src/features/reader/ios-account.server.ts')
  const id = '60000000-0000-4000-a000-000000000001'
  const path = 'exploration/book/turns/' + id + '/events'
  const token = 'a'.repeat(64)
  const req = new Request('https://reader.example/ios-account/' + path + '?session=' + id, {
    headers: { 'X-Reader-ID': id, 'X-Guest-Token': token, 'Last-Event-ID': '3' },
  })
  let status = 200
  const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('event: stage\ndata: {}\n\n')) } })
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.signal, req.signal)
    assert.equal(init.headers.Accept, 'text/event-stream')
    assert.equal(init.headers['Last-Event-ID'], '3')
    assert.equal(init.headers['X-Guest-Token'], token)
    assert.equal(url.searchParams.get('session'), id)
    return status === 200 ? new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
      : Response.json({}, {status})
  })
  const response = await iosAccountRequest(req, path)
  assert.match(response.headers.get('content-type'), /^text\/event-stream/)
  assert.equal(response.body, stream)
  assert.equal(response.headers.get('x-accel-buffering'), 'no')
  await response.body.cancel()
  status = 409
  assert.equal((await iosAccountRequest(req, path)).status, 409)
  status = 201
  assert.equal((await iosAccountRequest(req, path)).status, 502)
})

test('iOS activity forwards only the cursor and the current identity', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { iosAccountRequest } = await vite.ssrLoadModule('/src/features/reader/ios-account.server.ts')
  const id = '60000000-0000-4000-a000-000000000001'
  const guest = 'a'.repeat(64)
  const bearer = 'Bearer ' + 'b'.repeat(64)
  const payload = { conversations: [], guesses: [], nextCursor: 'c_abc-d' }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, init })
    return Response.json(payload, { headers: { 'Cache-Control': 'public, max-age=900', 'Set-Cookie': 'session=wrong' } })
  })
  const send = (path, query, method = 'GET', extra = {}) => iosAccountRequest(
    new Request(`https://reader.example/ios-account/${path}${query}`, {
      method, headers: { 'X-Reader-ID': id, 'X-Guest-Token': guest, 'X-Guest-IP': '192.0.2.9',
        cookie: 'folio_reader=other', 'Content-Type': 'application/json', ...extra },
      body: method === 'POST' ? '{}' : undefined,
    }), path, '192.0.2.1')

  const result = await send('activity', '?cursor=c_abc-d&reader=someone&limit=999&history=1')
  assert.deepEqual(await result.json(), payload)
  assert.equal(result.headers.get('cache-control'), 'private, no-store')
  assert.equal(result.headers.get('set-cookie'), null)
  const first = calls.at(-1)
  assert.equal(first.url.pathname, '/api/v1/reader/activity')
  assert.equal(first.url.search, '?cursor=c_abc-d')
  assert.deepEqual(first.init.headers, {
    'Content-Type': 'application/json', Authorization: '', 'X-Reader-ID': id, 'X-Guest-Token': guest,
  })

  await send('activity', '?cursor=a&cursor=b', 'GET', { Authorization: bearer })
  assert.deepEqual(calls.at(-1).url.searchParams.getAll('cursor'), ['a', 'b'])
  assert.equal(calls.at(-1).init.headers.Authorization, bearer)
  assert.equal(calls.at(-1).init.headers['X-Guest-Token'], undefined)
  assert.equal((await send('activity', '', 'POST')).status, 404)
  assert.equal(calls.length, 2)

  for (const path of ['roleplay/book/episode-1', `roleplay/book/episode-1/sessions/${id}`]) {
    await send(path, '?history=1&cursor=extra')
    assert.equal(calls.at(-1).url.search, '?history=1')
  }
  await send('roleplay/book/episode-1/reveal', '?history=1', 'GET', { Authorization: bearer })
  assert.equal(calls.at(-1).url.search, '')
})
