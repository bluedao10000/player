import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { roleplayRequest } from '@anime/shared/exploration'

let vite, authRequest, iosAccountRequest, SceneChat, selectSuggestionDraft
before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  ;({ authRequest } = await vite.ssrLoadModule('/src/features/reader/proxy.server.ts'))
  ;({ iosAccountRequest } = await vite.ssrLoadModule('/src/features/reader/ios-account.server.ts'))
  ;({ SceneChat } = await vite.ssrLoadModule('/src/features/worlds/episode-roleplay.tsx'))
  ;({ selectSuggestionDraft } = await vite.ssrLoadModule('/src/features/worlds/suggestion-draft.ts'))
})
after(() => vite?.close())

test('roleplay suggestions route is allowed for domestic Web and iOS proxies (guest & account)', async () => {
  const session = '11111111-1111-4111-8111-111111111111'
  const path = `roleplay/lantern-ferry/ep-1/sessions/${session}/suggestions`
  assert.equal(roleplayRequest(path, true), 'suggestions')
  assert.equal(roleplayRequest(path, false), undefined)

  let upstreamCalls = 0, lastHeaders
  const upstream = createHttpServer((req, res) => {
    upstreamCalls++
    lastHeaders = req.headers
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ turnId: '22222222-2222-4222-8222-222222222222', suggestions: ['我坐这儿。'] }))
  })
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const prevApi = process.env.KNOWLEDGE_API_URL
  process.env.KNOWLEDGE_API_URL = `http://127.0.0.1:${upstream.address().port}`
  try {
    const token = 'a'.repeat(64)
    const body = JSON.stringify({ turnId: '22222222-2222-4222-8222-222222222222', locale: 'zh-CN' })

    const iosUrl = 'https://example.org/ios-account/' + path
    assert.equal((await iosAccountRequest(new Request(iosUrl), path)).status, 404)
    assert.equal(upstreamCalls, 0)

    // Web proxy rejects GET on /suggestions.
    const webGet = await authRequest(new Request('https://example.org/reader-auth/' + path, {
      method: 'GET',
      headers: { Cookie: 'folio_reader=' + token },
    }), path)
    assert.equal(webGet.status, 404)
    assert.equal(upstreamCalls, 0)

    // Web proxy forwards POST for signed-in reader.
    const webAccount = await authRequest(new Request('https://example.org/reader-auth/' + path, {
      method: 'POST',
      headers: {
        Origin: 'https://example.org',
        'Content-Type': 'application/json',
        Cookie: 'folio_reader=' + token,
      },
      body,
    }), path)
    assert.equal(webAccount.status, 200)
    assert.equal(webAccount.headers.get('cache-control'), 'private, no-store')
    assert.equal(upstreamCalls, 1)

    // Web proxy also forwards POST for guest reader.
    const webGuest = await authRequest(new Request('https://example.org/reader-auth/' + path, {
      method: 'POST',
      headers: {
        Origin: 'https://example.org',
        'Content-Type': 'application/json',
        Cookie: 'folio_guest=' + 'b'.repeat(64),
      },
      body,
    }), path)
    assert.equal(webGuest.status, 200)
    assert.equal(upstreamCalls, 2)

    const iosPost = headers => iosAccountRequest(new Request(iosUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body,
    }), path, '127.0.0.1')
    const guestHeaders = { 'X-Guest-Token': 'b'.repeat(64), 'X-Guest-IP': '192.0.2.1' }
    const iosGuest = await iosPost(guestHeaders)
    assert.equal(iosGuest.status, 200)
    assert.equal(iosGuest.headers.get('cache-control'), 'private, no-store')
    assert.equal(lastHeaders['x-guest-token'], 'b'.repeat(64))
    assert.equal(lastHeaders['x-guest-ip'], '127.0.0.1')
    const iosAccount = await iosPost({ ...guestHeaders, Authorization: 'Bearer ' + token })
    assert.equal(iosAccount.status, 200)
    assert.equal(lastHeaders.authorization, 'Bearer ' + token)
    assert.equal(lastHeaders['x-guest-token'], undefined)
    assert.equal(lastHeaders['x-guest-ip'], undefined)
    assert.equal(upstreamCalls, 4)
  } finally {
    process.env.KNOWLEDGE_API_URL = prevApi
    upstream.close()
  }
})

test('selectSuggestionDraft fills empty, slash, or sibling drafts and never overwrites user-typed text', () => {
  const siblings = ['扇子都收了，还要我猜？', '直接说吧。']
  assert.deepEqual(selectSuggestionDraft('', siblings[0], siblings), {
    nextDraft: siblings[0], applied: true, keptExisting: false,
  })
  assert.deepEqual(selectSuggestionDraft('/', siblings[0], siblings), {
    nextDraft: siblings[0], applied: true, keptExisting: false,
  })
  assert.deepEqual(selectSuggestionDraft(siblings[0], siblings[1], siblings), {
    nextDraft: siblings[1], applied: true, keptExisting: false,
  })
  assert.deepEqual(selectSuggestionDraft('我自己写的草稿', siblings[0], siblings), {
    nextDraft: '我自己写的草稿', applied: false, keptExisting: true,
  })
})

test('SceneChat shows 怎么接？ only after turn 1 on non-silence active replies', () => {
  const baseProps = {
    work: 'lantern-ferry',
    chapter: 'ep-1',
    storage: 'ssr-test',
    scene: {
      id: 'dock',
      character: 'courier',
      characterName: '沉舟',
      label: '渡口',
      prompt: '',
      opening: '他把信攥得起皱，低声说：“我还没敢拆。”',
      readerStarters: ['我坐这儿。你慢慢看。'],
    },
    reply: { message: '', begin: () => new AbortController().signal, stop: () => {}, finish: () => {} },
    busy: false,
    onBack: () => {},
    onTurn: async () => true,
    onDraftChange: () => {},
  }

  // Turn 0: opening starters visible, no "怎么接？" trigger.
  const turn0 = renderToStaticMarkup(createElement(SceneChat, baseProps))
  assert.match(turn0, /我坐这儿。你慢慢看。/)
  assert.doesNotMatch(turn0, /怎么接？/)

  // Turn 1 with spoken answer: opening starters collapsed, "怎么接？" trigger visible.
  const turn1 = renderToStaticMarkup(createElement(SceneChat, {
    ...baseProps,
    current: {
      id: '11111111-1111-4111-8111-111111111111',
      scene: 'dock',
      revision: 1,
      revisionChanged: false,
      state: {
        mode: 'acting',
        turns: [{ id: '22222222-2222-4222-8222-222222222222', mode: 'acting', text: '不着急拆。', answer: '你就不想知道里面写什么？' }],
      },
    },
  }))
  assert.doesNotMatch(turn1, /class="scene-options"/)
  assert.match(turn1, /怎么接？/)

  // Silence reply ("……"): "怎么接？" hidden to leave room for silence.
  const quiet = renderToStaticMarkup(createElement(SceneChat, {
    ...baseProps,
    current: {
      id: '11111111-1111-4111-8111-111111111111',
      scene: 'dock',
      revision: 1,
      revisionChanged: false,
      state: {
        mode: 'acting',
        turns: [{ id: '22222222-2222-4222-8222-222222222222', mode: 'acting', text: '先别说话，陪我待一会儿。', answer: '……' }],
      },
    },
  }))
  assert.doesNotMatch(quiet, /怎么接？/)
})
