import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

const turnId = '00000000-0000-4000-8000-000000000001'
const sessionId = '00000000-0000-4000-8000-000000000002'
const path = 'exploration/example-work/turns/' + turnId
const events = path + '/events'
const browserUrl = 'https://reader.example.test/reader-auth/'
const initial = {
  id: turnId, question: '谁点亮了灯？', chapter: '', scene: '',
  status: 'running', streamVersion: 1, streamAttempt: 1, seq: '0', answer: '', cards: [],
}
const checkpoint = { answer: '灯亮了。', cards: [], bindings: [], media: [], followUps: [] }
const media = {
  id: 'person-one', kind: 'character_card', afterParagraph: 2, cardIds: ['source-one'],
  person: { slug: 'mio', name: '阿澪', href: '/work/example-work/character/mio', portrait: '' },
}
const encoder = new TextEncoder()
let vite, shared, proxy, stream, AnswerContent, AnswerMedia
before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  ;[shared, { authRequest: proxy }, stream, { AnswerContent }, { AnswerMedia }] = await Promise.all([
    vite.ssrLoadModule('/@fs' + fileURLToPath(new URL('../../../../../packages/global-shared/exploration.ts', import.meta.url))),
    vite.ssrLoadModule('/src/features/reader/proxy.server.ts'),
    vite.ssrLoadModule('/src/features/worlds/exploration-stream.ts'),
    vite.ssrLoadModule('/src/features/worlds/answer-research.tsx'),
    vite.ssrLoadModule('/src/features/worlds/answer-gallery.tsx'),
  ])
})
after(() => vite?.close())

test('allowlists read-only turn routes and forwards only valid session and cursor values', () => {
  for (const route of [path, events]) {
    assert.equal(shared.explorationRequestAllowed(route, false), true)
    assert.equal(shared.explorationRequestAllowed(route, true), false)
    const up = shared.explorationUpstream(route, browserUrl + route + '?session=' + sessionId + '&after=19&x=1',
      'https://upstream.example.test')
    assert.equal(up.pathname, '/api/v1/reader/' + route)
    assert.equal(up.searchParams.get('session'), sessionId)
    assert.equal(up.searchParams.get('after'), route === events ? '19' : null)
    assert.equal(up.searchParams.has('x'), false)
  }
  for (const route of [events.replace(turnId, 'not-a-uuid'), events.replace('-4000-', '-5000-'), events + '/extra'])
    assert.equal(shared.explorationRequestAllowed(route, false), false)
  for (const after of ['', '-1', '+1', '1.5', '1e3', '9223372036854775808']) {
    const params = new URLSearchParams({ session: 'bad-uuid', after })
    const url = shared.explorationUpstream(events, browserUrl + events + '?' + params, 'https://upstream.example.test')
    assert.equal(url.search, '')
  }
})

test('reader proxy clears the headers timeout and keeps the client signal for live SSE', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const clear = t.mock.method(globalThis, 'clearTimeout')
  const controller = new AbortController()
  const token = 'a'.repeat(64)
  const makeRequest = (route, options = {}) => new Request(browserUrl + route + '?session=' + sessionId + '&after=4', {
    signal: controller.signal,
    ...options,
    headers: { cookie: 'folio_reader=' + token, 'x-reader-id': 'reader-fixture', ...options.headers },
  })
  const request = makeRequest(events, { headers: { 'Last-Event-ID': '6' } })
  let writer
  let upstreamSignal
  const upstream = new ReadableStream({ start(c) { writer = c } })
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, '/api/v1/reader/' + events)
    assert.equal(url.search, '?after=4&session=' + sessionId)
    assert.equal(options.headers.Accept, 'text/event-stream')
    assert.equal(options.headers.Authorization, 'Bearer ' + token)
    assert.equal(options.headers['X-Reader-ID'], 'reader-fixture')
    assert.equal(options.headers['Last-Event-ID'], '6')
    upstreamSignal = options.signal
    assert.equal(upstreamSignal.aborted, false)
    return new Response(upstream, { headers: { 'Content-Type': 'text/event-stream', 'Set-Cookie': 'other=1' } })
  })
  const response = await proxy(request, events)
  assert.equal(clear.mock.callCount(), 1)
  t.mock.timers.tick(21000)
  assert.equal(upstreamSignal.aborted, false)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'text/event-stream; charset=utf-8')
  assert.equal(response.headers.get('cache-control'), 'private, no-store, no-transform')
  assert.equal(response.headers.get('x-accel-buffering'), 'no')
  assert.equal(response.headers.get('x-robots-tag'), 'noindex')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(response.headers.get('set-cookie'), null)
  const reader = response.body.getReader()
  writer.enqueue(encoder.encode('first\n'))
  assert.equal((await reader.read()).value.toString(), encoder.encode('first\n').toString())
  writer.enqueue(encoder.encode('second\n'))
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'second\n')
  controller.abort()
  assert.equal(upstreamSignal.aborted, true)
  writer.close()
  assert.equal((await reader.read()).done, true)
  assert.equal(fetch.mock.callCount(), 1)
})

test('reader proxy times out stalled SSE response headers after 15 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let upstreamSignal
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => {
    upstreamSignal = signal
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  })
  const request = new Request(browserUrl + events, { headers: { cookie: 'folio_reader=' + 'a'.repeat(64) } })
  const response = proxy(request, events)
  t.mock.timers.tick(14999)
  assert.equal(upstreamSignal.aborted, false)
  t.mock.timers.tick(1)
  assert.equal((await response).status, 503)
  assert.equal(request.signal.aborted, false)
})

test('reader proxy keeps stream errors in JSON and validates the method, cursor and MIME', async (t) => {
  let status = 409
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ code: status === 409 ? 'stream_unavailable' : 'fixture_error' }, { status, headers: { 'Retry-After': '4' } }))
  const makeRequest = (search = '', options = {}) => new Request(browserUrl + events + search, {
    ...options, headers: { cookie: 'folio_reader=' + 'a'.repeat(64), ...options.headers },
  })
  for (const code of [409, 404, 401, 429, 503]) {
    status = code
    const response = await proxy(makeRequest('?session=' + sessionId), events)
    assert.equal(response.status, code)
    assert.equal(response.headers.get('content-type'), 'application/json')
    assert.equal(response.headers.get('retry-after'), [429, 503].includes(code) ? '4' : null)
    assert.equal((await response.json()).code, code === 409 ? 'stream_unavailable' : 'fixture_error')
  }
  assert.equal((await proxy(makeRequest('?after=-1'), events)).status, 400)
  assert.equal((await proxy(makeRequest('', { headers: { 'Last-Event-ID': 'NaN' } }), events)).status, 400)
  assert.equal((await proxy(makeRequest('', { method: 'POST' }), events)).status, 404)
  assert.equal((await proxy(makeRequest('', { method: 'HEAD' }), events)).status, 405)
  assert.equal(fetch.mock.callCount(), 5)
  status = 200
  assert.equal((await proxy(makeRequest(), events)).status, 502)
})

test('reducer reconciles UTF-8 previews, checkpoints, milestones, media and terminal states', () => {
  const { applyExplorationStreamEvent: apply, explorationStreamState } = stream
  let state = explorationStreamState(initial)
  const send = event => { state = apply(state, event) }
  send({ type: 'stage', seq: '1', id: '2', stage: 'gather', attempt: 1 })
  const tool = { type: 'tool', id: '3', tool: 'search_web', query: '邮局', attempt: 1, cards: [] }
  send({ ...tool, seq: '2', status: 'searching', count: 0 })
  send({ ...tool, seq: '3', status: 'completed', count: 1 })
  assert.deepEqual(state.turn.process.map(step => [step.id, step.status]), [['2', undefined], ['3', 'completed']])
  assert.equal(state.turn.research.length, 1)
  assert.equal(state.turn.research[0].status, 'completed')
  send({ type: 'delta', delta: checkpoint.answer, fromByte: 0, attempt: 1 })
  assert.equal(state.previewSuffix, checkpoint.answer)
  assert.equal(state.turn.seq, '3')
  send({ type: 'checkpoint', seq: '4', ...checkpoint })
  assert.equal(state.turn.answer, checkpoint.answer)
  assert.equal(state.authoritativeAnswer, checkpoint.answer)
  assert.equal(state.previewSuffix, '')
  send({ type: 'delta', delta: '亮了。\n\n阿澪来了。', fromByte: 3, attempt: 1 })
  assert.equal(state.turn.answer, '灯亮了。\n\n阿澪来了。')
  send({ type: 'delta', delta: '同一段。', fromByte: 0, attempt: 2 })
  send({ type: 'delta', delta: '缺了一段。', fromByte: 99, attempt: 1 })
  assert.equal(state.previewSuffix, '\n\n阿澪来了。')
  send({ type: 'media', seq: '5', media: [media] })
  assert.deepEqual(state.turn.media, [media])
  assert.equal(apply(state, { type: 'media', seq: '5', media: [] }), state)
  assert.throws(() => apply(state, { type: 'media', seq: '7', media: [] }), /skipped an event/)
  for (const [type, status] of [['done', 'completed'], ['interrupted', 'interrupted'], ['failed', 'failed']]) {
    const next = apply(state, { type, status, seq: '6', ...checkpoint,
      outcome: status === 'failed' ? 'runtime_error' : undefined,
      errorCode: status === 'failed' ? 'worker_lost' : undefined,
      answerStatus: status === 'completed' ? 'full' : undefined })
    assert.equal(next.turn.seq, '6')
    assert.equal(next.turn.status, status)
    assert.equal(next.turn.answer, checkpoint.answer)
    assert.equal(next.previewSuffix, '')
    assert.equal(next.turn.errorCode, type === 'failed' ? 'worker_lost' : undefined)
    assert.equal(next.turn.answerStatus, type === 'done' ? 'full' : undefined)
    assert.equal(apply(next, { type: 'delta', delta: '迟到的文本', fromByte: 12, attempt: 1 }), next)
  }
  send({ type: 'stage', seq: '6', id: '4', stage: 'understand', attempt: 2 })
  assert.equal(state.previewSuffix, '')
  assert.deepEqual(state.turn.process.map(step => step.id), ['4'])
  assert.deepEqual(state.turn.research, [])
})

test('turn language only changes through accepted answer frames or an authoritative turn read', () => {
  const { applyExplorationStreamEvent: apply, explorationStreamState, retainExplorationTurnLocale } = stream
  const delta = { type: 'delta', delta: '灯', fromByte: 0, attempt: 1, response_locale: 'ja' }
  const queued = explorationStreamState({ ...initial, response_locale: 'JA' })
  assert.equal(queued.turn.response_locale, undefined)
  assert.equal(apply(queued, { ...delta, fromByte: 22 }), queued)
  assert.equal(apply(queued, { ...delta, attempt: 2 }), queued)
  const preview = apply(queued, delta)
  assert.equal(preview.turn.response_locale, 'ja')
  const durable = apply(preview, { type: 'checkpoint', seq: '1', ...checkpoint })
  assert.equal(durable.turn.response_locale, 'ja')
  assert.equal(apply(durable, { type: 'checkpoint', seq: '1', ...checkpoint, response_locale: 'ko' }), durable)
  assert.throws(() => apply(durable, { type: 'snapshot', seq: '1', turn: { ...initial, id: 'different', response_locale: 'ko' } }), /another turn/)
  assert.equal(apply(durable, { type: 'snapshot', seq: '1', turn: { ...initial, streamAttempt: 0, response_locale: 'ko' } }), durable)
  assert.equal(apply(durable, { type: 'snapshot', seq: '1', turn: { ...initial, streamAttempt: '2', response_locale: 'ko' } }), durable)
  const snapshot = apply(durable, { type: 'snapshot', seq: '1', turn: { ...initial, ...checkpoint, seq: '1' } })
  assert.equal(snapshot.turn.response_locale, 'ja')
  assert.equal(retainExplorationTurnLocale(initial, snapshot.turn).response_locale, 'ja')
  assert.equal(retainExplorationTurnLocale({ ...initial, id: 'different' }, snapshot.turn).response_locale, undefined)
  assert.equal(apply(snapshot, { type: 'done', status: 'completed', seq: '2', ...checkpoint }).turn.response_locale, 'ja')
})

function bodyFrom(text, chunkSize = 1) {
  const bytes = encoder.encode(text)
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += chunkSize) controller.enqueue(bytes.slice(i, i + chunkSize))
      controller.close()
    },
  })
}

test('parser handles split UTF-8, CRLF, comments, multiline data and partial EOF', async () => {
  const frames = []
  await stream.readExplorationSSE(bodyFrom(
    '\ufeff: keepalive\r\n\r\nid: 1\r\nevent: checkpoint\r\ndata: {"seq":"1",\r\ndata: "answer":"你好"}\r\n\r\n' +
    'event: delta\rdata: {"delta":"，世界"}\r\r' +
    'event: ignored\ndata: truncated\n',
  ), frame => { frames.push(frame); return true })
  assert.deepEqual(frames, [
    { id: '1', type: 'checkpoint', data: '{"seq":"1",\n"answer":"你好"}' },
    { type: 'delta', data: '{"delta":"，世界"}' },
  ])
})

function wire(type, data) {
  return (data.seq === undefined ? '' : 'id: ' + data.seq + '\r\n') +
    'event: ' + type + '\r\ndata: ' + JSON.stringify(data) + '\r\n\r\n'
}

test('client clears previews on EOF, resumes at the applied durable ID and closes on a terminal frame', async (t) => {
  const controller = new AbortController()
  t.after(() => controller.abort())
  const calls = []
  const status = []
  const turns = []
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([new URL(url, browserUrl), options.headers])
    const text = calls.length === 1
      ? wire('checkpoint', { seq: '1', ...checkpoint }) + wire('delta', { delta: '旧预览', fromByte: 12, attempt: 1 })
      : wire('done', { seq: '2', status: 'completed', answerStatus: 'limited', ...checkpoint })
    return new Response(bodyFrom(text, 3), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } })
  })
  const terminal = Promise.withResolvers()
  stream.openExplorationTurnStream({
    work: 'example-work', sessionId, readerId: 'reader-fixture', signal: controller.signal, turn: initial,
    onConnection: value => status.push(value), onTurn: turn => turns.push(turn), onTerminal: terminal.resolve,
  })
  const done = await terminal.promise
  assert.deepEqual(status, [true, false, true])
  assert.deepEqual(turns.map(turn => turn.answer), ['灯亮了。', '灯亮了。旧预览', '灯亮了。', '灯亮了。'])
  assert.deepEqual(calls.map(([url, headers]) => [url.searchParams.get('after'), headers['Last-Event-ID']]),
    [['0', '0'], ['1', '1']])
  assert.equal(calls[1][0].searchParams.get('session'), sessionId)
  assert.equal(calls[1][1]['X-Reader-ID'], 'reader-fixture')
  assert.equal(done.status, 'completed')
  assert.equal(done.answerStatus, 'limited')
  assert.equal(fetch.mock.callCount(), 2)
})

test('client hands 400, 401, 403, 404 and 409 to polling without starting another stream', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let code
  let opens = 0
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 'stream_unavailable' }, { status: code }))
  for (code of [400, 401, 403, 404, 409]) {
    const controller = new AbortController()
    t.after(() => controller.abort())
    const fallback = Promise.withResolvers()
    const terminal = Promise.withResolvers()
    const client = stream.openExplorationTurnStream({
      work: 'example-work', sessionId, readerId: 'reader-fixture', signal: controller.signal, turn: initial,
      onConnection: (connected, status) => { if (status) fallback.resolve([connected, status]) },
      onTurn() {}, onTerminal: terminal.resolve,
    })
    assert.deepEqual(await fallback.promise, [false, code])
    t.mock.timers.tick(5500)
    await Promise.resolve()
    assert.equal(fetch.mock.callCount(), ++opens)
    client.acceptSnapshot({ ...initial, seq: '2' })
    client.acceptSnapshot({ ...initial, seq: '1', status: 'interrupted' })
    client.acceptSnapshot({ ...initial, seq: '3', status: 'interrupted' })
    assert.equal((await terminal.promise).seq, '3')
  }
})

test('client accepts the first attempt preview before receiving any durable stage', async (t) => {
  const controller = new AbortController()
  t.after(() => controller.abort())
  const terminal = Promise.withResolvers()
  const turns = []
  const text = wire('delta', { attempt: 1, fromByte: 0, delta: checkpoint.answer, response_locale: 'zh-CN' }) +
    wire('done', { seq: '1', status: 'completed', ...checkpoint })
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    new Response(bodyFrom(text), { headers: { 'Content-Type': 'text/event-stream' } }))
  stream.openExplorationTurnStream({
    work: 'example-work', sessionId: '', readerId: 'reader-fixture', signal: controller.signal,
    turn: { ...initial, streamAttempt: 0 }, onConnection() {}, onTurn: turn => turns.push(turn), onTerminal: terminal.resolve,
  })
  await terminal.promise
  assert.deepEqual(turns.map(turn => [turn.status, turn.streamAttempt, turn.answer]), [
    ['running', 1, checkpoint.answer], ['completed', 1, checkpoint.answer],
  ])
  assert.match(fetch.mock.calls[0].arguments[0], /\/events\?after=0$/)
  assert.deepEqual(turns.map(turn => turn.response_locale), ['zh-CN', 'zh-CN'])
})

test('valid conflicting locales pause the stream for an authoritative turn refetch', { timeout: 5000 }, async (t) => {
  const controller = new AbortController()
  t.after(() => controller.abort())
  const fallback = Promise.withResolvers()
  const terminal = Promise.withResolvers()
  const turns = []
  const text = wire('delta', { attempt: 1, fromByte: 0, delta: '灯', response_locale: 'ja' }) +
    wire('checkpoint', { seq: '1', ...checkpoint, response_locale: 'ko' })
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    new Response(bodyFrom(text), { headers: { 'Content-Type': 'text/event-stream' } }))
  const client = stream.openExplorationTurnStream({
    work: 'example-work', sessionId, readerId: 'reader-fixture', signal: controller.signal, turn: initial,
    onConnection(connected) { if (!connected) fallback.resolve() },
    onTurn: turn => turns.push(turn), onTerminal: terminal.resolve,
  })
  await fallback.promise
  client.reconnect()
  await Promise.resolve()
  assert.equal(fetch.mock.callCount(), 1)
  assert.deepEqual(turns.map(turn => [turn.response_locale, turn.answer]), [['ja', '灯'], ['ja', '']])
  client.acceptSnapshot({ ...initial, ...checkpoint, seq: '1', status: 'completed', response_locale: 'ko' })
  assert.equal((await terminal.promise).response_locale, 'ko')
})

for (const status of ['running', 'completed']) {
  test(`a conflicting ${status} reset accepts a scoped read at its lower watermark`, { timeout: 5000 }, async (t) => {
    const controller = new AbortController()
    t.after(() => controller.abort())
    const fallback = Promise.withResolvers()
    const terminal = Promise.withResolvers()
    const reconnected = Promise.withResolvers()
    const turns = []
    const cached = { ...initial, seq: '5', streamAttempt: 2, response_locale: 'ja' }
    const reset = { ...cached, ...checkpoint, status, seq: '4', response_locale: 'ko' }
    const text = wire(status === 'running' ? 'snapshot' : 'done', { seq: reset.seq, turn: reset })
    const fetch = t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
      const after = new URL(url, browserUrl).searchParams.get('after')
      assert.equal(headers['Last-Event-ID'], after)
      if (after === '5') return new Response(bodyFrom(text), { headers: { 'Content-Type': 'text/event-stream' } })
      reconnected.resolve(after)
      return new Response(null, { status: 409 })
    })
    const client = stream.openExplorationTurnStream({
      work: 'example-work', sessionId, readerId: 'reader-fixture', signal: controller.signal, turn: cached,
      onConnection(connected) { if (!connected) fallback.resolve() },
      onTurn: turn => turns.push(turn), onTerminal: terminal.resolve,
    })
    assert.equal(client.acceptSnapshot(reset), undefined, 'ordinary polls cannot rewind the cursor')
    await fallback.promise
    for (const invalid of [{ seq: '3' }, { streamAttempt: 1 }, { id: sessionId }]) {
      assert.equal(client.acceptSnapshot({ ...reset, ...invalid }), undefined)
    }
    assert.deepEqual(turns, [])
    assert.equal(fetch.mock.callCount(), 1)
    assert.equal(client.acceptSnapshot(reset), true)
    assert.deepEqual(turns, [reset])
    if (status === 'running') assert.equal(await reconnected.promise, '4')
    else assert.deepEqual(await terminal.promise, reset)
  })
}

test('bulk session merges retain a conflicting turn until a fresh single-turn read can verify it', () => {
  const cached = { ...initial, ...checkpoint, status: 'completed', seq: '5', response_locale: 'ja' }
  const conflicting = { ...cached, seq: '4', answer: '다른 답변', response_locale: 'ko' }
  const current = { sessionId, turns: [cached] }
  const merged = stream.mergeExplorationSession(current, { ...current, turns: [conflicting] })
  assert.equal(merged.turns[0], cached)
  assert.deepEqual(merged.localeConflicts, [cached.id])
  const repeated = stream.mergeExplorationSession(merged, { ...current, turns: [{ ...conflicting, response_locale: undefined }] })
  assert.equal(repeated.turns[0], cached)
  assert.equal(repeated.localeConflicts, merged.localeConflicts)
  assert.equal(stream.authoritativeExplorationTurn(cached, conflicting), undefined)
  assert.deepEqual(stream.authoritativeExplorationTurn(cached, { ...conflicting, seq: '5' }), { ...conflicting, seq: '5' })
})

test('client rejects malformed media across event types and rejects attempt zero previews', async (t) => {
  const malformed = [
    ['media', { seq: '1', media: [{ ...media, person: undefined }] }],
    ['checkpoint', { seq: '1', ...checkpoint, media: [{ ...media, kind: 'cast_strip', people: [null] }] }],
    ['snapshot', { seq: '1', turn: { ...initial, seq: '1', media: [{ ...media, kind: 'still', image: {} }] } }],
    ['done', { seq: '1', status: 'completed', ...checkpoint, media: [{ ...media, person: { ...media.person, name: {} } }] }],
    ['delta', { attempt: 0, fromByte: 0, delta: '无效预览' }],
  ]
  for (const [type, data] of malformed) {
    const controller = new AbortController()
    const fallback = Promise.withResolvers()
    const turns = []
    const fetch = t.mock.method(globalThis, 'fetch', async () =>
      new Response(bodyFrom(wire(type, data)), { headers: { 'Content-Type': 'text/event-stream' } }))
    try {
      stream.openExplorationTurnStream({
        work: 'example-work', sessionId, readerId: 'reader-fixture', signal: controller.signal,
        turn: { ...initial, streamAttempt: 0 }, onTurn: turn => turns.push(turn),
        onConnection(connected) { if (!connected) fallback.resolve() }, onTerminal: fallback.resolve,
      })
      await fallback.promise
      assert.deepEqual(turns, [], type)
    } finally {
      controller.abort()
      fetch.mock.restore()
    }
  }
})

test('client ignores invalid and unchanged polling snapshots and accepts a same-sequence takeover', async (t) => {
  const controller = new AbortController()
  t.after(() => controller.abort())
  const preview = Promise.withResolvers()
  const turns = []
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => new Response(new ReadableStream({
    start(writer) {
      writer.enqueue(encoder.encode(wire('delta', { attempt: 1, fromByte: 0, delta: checkpoint.answer })))
      signal.addEventListener('abort', () => writer.close(), { once: true })
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } }))
  const client = stream.openExplorationTurnStream({
    work: 'example-work', sessionId, readerId: 'reader-fixture', signal: controller.signal, turn: initial,
    onConnection() {}, onTurn(turn) { turns.push(turn); preview.resolve() }, onTerminal() {},
  })
  client.acceptSnapshot({ ...initial })
  for (const seq of [undefined, 'bad cursor', '9223372036854775808', 1]) client.acceptSnapshot({ ...initial, seq })
  assert.deepEqual(turns, [])
  await preview.promise
  client.acceptSnapshot({ ...initial })
  assert.equal(turns.length, 1)
  client.acceptSnapshot({ ...initial, streamAttempt: 2 })
  assert.equal(turns.length, 2)
  assert.equal(turns.at(-1).answer, '')
  assert.equal(turns.at(-1).streamAttempt, 2)
})

test('client pauses retries while offline and honors Retry-After when reconnect wakes it', { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 0, 1) })
  const controller = new AbortController()
  t.after(() => controller.abort())
  let online = true
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
  t.after(() => { delete navigator.onLine })
  const offline = Promise.withResolvers()
  const rateLimited = Promise.withResolvers()
  const unavailable = Promise.withResolvers()
  const terminal = Promise.withResolvers()
  let requests = 0
  t.mock.method(globalThis, 'fetch', async () => {
    switch (++requests) {
      case 1:
        online = false
        throw new TypeError('network unavailable')
      case 2:
        return new Response(null, { status: 429, headers: { 'Retry-After': '2' } })
      case 3:
        return new Response(null, { status: 503, headers: { 'Retry-After': new Date(Date.now() + 3000).toUTCString() } })
      default:
        return new Response(bodyFrom(wire('done', { seq: '1', status: 'completed', ...checkpoint })),
          { headers: { 'Content-Type': 'text/event-stream' } })
    }
  })
  const client = stream.openExplorationTurnStream({
    work: 'example-work', sessionId, readerId: 'reader-fixture', signal: controller.signal, turn: initial,
    onConnection(connected, status) {
      if (connected) return
      if (status === 429) rateLimited.resolve()
      else if (status === 503) unavailable.resolve()
      else offline.resolve()
    },
    onTurn() {}, onTerminal: terminal.resolve,
  })
  await offline.promise
  t.mock.timers.tick(10000)
  assert.equal(requests, 1)
  online = true
  client.reconnect()
  await rateLimited.promise
  client.reconnect()
  await Promise.resolve()
  t.mock.timers.tick(1999)
  assert.equal(requests, 2)
  t.mock.timers.tick(1)
  await unavailable.promise
  t.mock.timers.tick(2999)
  assert.equal(requests, 3)
  t.mock.timers.tick(1)
  assert.equal((await terminal.promise).status, 'completed')
  assert.equal(requests, 4)
})

test('answer media skips malformed polling media and renders valid portraits', () => {
  const valid = { ...media, person: { ...media.person, portrait: '/i/' + 'a'.repeat(64) } }
  const still = { ...media, kind: 'still', origin: 'scene', chapter: 'night-courier',
    image: '/i/' + 'a'.repeat(64), href: '/work/tidepost/chapter/night-courier', caption: '本章' }
  const invalid = [null, { ...media, person: undefined }, { ...media, kind: 'cast_strip', people: [] },
    { ...media, kind: 'cast_strip', people: [null] }, { ...still, image: {} },
    { ...still, origin: 'unknown' }, { ...still, chapter: '' }]
  const render = items => renderToStaticMarkup(createElement(AnswerMedia, { media: items, linkTo: href => href }))
  assert.equal(render(invalid), '')
  const html = render([...invalid, valid])
  assert.match(html, /阿澪/)
  assert.match(html, /<img[^>]+sizes="88px"/)
})

test('new answers keep the prose and place streamed media only after its paragraph exists', () => {
  const render = turn => renderToStaticMarkup(createElement(AnswerContent, { turn, linkTo: href => href }))
  const first = { ...initial, answer: '灯亮了。', media: [media] }
  assert.doesNotMatch(render(first), /阿澪/)
  const answer = '灯亮了。\r\n继续。\r\n\u0085\u2003\r\n她走进邮局。'
  const prose = render({ ...initial, answer })
  assert.equal(prose, '<p data-streaming="true"><span lang="zh-CN">灯亮了。\n继续。</span></p><p data-streaming="true" data-cursor="true"><span lang="zh-CN">她走进邮局。</span></p>')
  const complete = render({ ...first, answer, media: [null, media] })
  assert.ok(complete.startsWith(prose))
  assert.match(complete, /她走进邮局。.*阿澪/)
  const artifact = { kind: 'answer', title: '测试摘要', items: [{ label: '依据', text: first.answer, cardIds: ['source-one'] }] }
  const cards = [{ id: 'source-one', kind: 'scene', title: '邮局', href: '/work/example-work/scene/post' }]
  const withArtifact = render({ ...first, status: 'completed', artifact, cards, media: [] })
  assert.match(withArtifact, /^<p><span lang="zh-CN">灯亮了。<\/span><\/p>/)
})

test('explicit work position survives an underlying chapter, and old positions are inferred', () => {
  assert.deepEqual(shared.explorationPosition('first', '', 'work'), { chapter: 'first', scene: '', contextKind: 'work' })
  assert.deepEqual(shared.explorationPosition('first', 'bar'), { chapter: 'first', scene: 'bar', contextKind: 'scene' })
  assert.deepEqual(shared.explorationPosition('first'), { chapter: 'first', scene: '', contextKind: 'chapter' })
})

test('replayed terminal frames carry an optional artifact after interleaved prose and stills', async () => {
  const still = {
    id: 'still-one', kind: 'still', origin: 'scene', image: '/art/scene.webp',
    chapter: 'chapter-one', href: '/work/example-work/scene/scene-one', caption: '第 1 集 · 红邮筒',
    afterParagraph: 1, cardIds: ['source-one'],
  }
  const artifact = { kind: 'timeline', title: '那天的时间线',
    items: [{ label: '红邮筒', text: '灯亮了。', cardIds: ['source-one'] }] }
  const done = {
    ...checkpoint, type: 'done', seq: '1', status: 'completed', answer: '灯亮了。\n\n邮差走过来。', outcome: 'local_answer',
    media: [still], artifact, cards: [{ id: 'source-one', kind: 'scene', title: '红邮筒', text: '灯亮了。', href: still.href }],
  }
  const state = stream.applyExplorationStreamEvent(stream.explorationStreamState(initial), done)
  assert.deepEqual(state.turn.artifact, artifact)
  const html = renderToStaticMarkup(createElement(AnswerContent, { turn: state.turn, linkTo: href => href }))
  assert.match(html, /灯亮了。<\/span><\/p><div class="wc-plates"[\s\S]*第 1 集 · 红邮筒[\s\S]*邮差走过来。[\s\S]*那天的时间线/)
})
