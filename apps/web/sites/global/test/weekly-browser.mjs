import assert from 'node:assert/strict'
import { createServer as httpServer } from 'node:http'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { createServer as viteServer } from 'vite'

const { chromium } = await import(process.env.FOLIO_BROWSER_PLAYWRIGHT ?? 'playwright-core')
const root = fileURLToPath(new URL('..', import.meta.url))
const vite = await viteServer({
  root, configFile: false, server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
})
const fixtureSite = 'https://reader.example'
const readerOrigin = 'https://business.example'
const token = 'b'.repeat(64)
const id = '20000000-0000-4000-8000-000000000001'
const room = '10000000-0000-4000-8000-000000000001'
const serial = 'relay-team'
const four = serial + '/four'
const five = serial + '/five'
const prompt = 'Coach, did you make it onto the train?'
const hook = 'The empty seat'
const nextHook = 'One last lift'
const note = 'He kept the ticket in his hand.'
const title = 'He will catch the next train'
const reason = 'The team doctor gave him a lift.'
const scene = { id: 'coach', characterName: 'Coach', label: 'The station', prompt }
const prediction = { title, support: note, counterpoint: 'The station is closing.', watch: 'Look for him at the stadium.' }
const evidence = [{ url: '/en/anime/relay-team/chapter/four#pull-away', label: 'The departing train' }]
const watched = new Set()
const follows = new Set()
const calls = []
let guess = null
let roomOpened = false
const turns = []
const originalFetch = globalThis.fetch

function status(episode) {
  return { status: 'aired', episode, title: 'Relay Team' }
}

function chapter(number, key) {
  const unlocked = watched.has(key)
  return {
    ...status(number), watched: unlocked,
    ...(unlocked && {
      revision: number, entries: [scene], sessions: key === four && roomOpened ? [{ id: room, scene: scene.id }] : [],
      editorial: {
        commentary: [{ kind: 'heartbreak', hook: number === 4 ? hook : nextHook, text: 'He ran beside the platform.',
          setup: 'He had promised to come.', payoff: 'The doors closed.', question: prompt, sceneId: scene.id, payoffEvidence: evidence }],
        predictions: number === 4 ? [prediction] : [],
      },
    }),
  }
}

globalThis.fetch = async (input, init) => {
  const url = new URL(input)
  if (url.origin !== readerOrigin) return originalFetch(input, init)
  const path = url.pathname
  if (path === '/api/v1/knowledge/discovery') return Response.json({ items: [] })
  if (path === '/api/v1/knowledge/weekly-updates') return Response.json({ items: [
    { work: 'first-series', workName: 'First Series', chapter: 'one', status: 'aired', episode: 1, airedAt: '2026-12-08T10:20:00Z' },
    { work: serial, workName: 'Relay Team', chapter: 'four', status: 'aired', episode: 4, airedAt: '2026-12-09T10:20:00Z' },
    { work: serial, workName: 'Relay Team', chapter: 'five', status: 'aired', episode: 5, airedAt: '2026-12-10T10:20:00Z' },
  ] })
  const action = path.replace('/api/v1/global-reader/', '')
  if (action === 'roleplay/' + four + '/status') return Response.json(status(4))
  if (action === 'roleplay/' + five + '/status') return Response.json(status(5))
  const headers = new Headers(init.headers)
  assert.equal(headers.get('Authorization'), 'Bearer ' + token, action)
  calls.push(action)
  if (action === 'session') return Response.json({ id })
  assert.equal(headers.get('X-Reader-ID'), id, action)
  const body = init.body ? JSON.parse(init.body) : undefined
  if (action === 'weekly-follows') {
    if (body) body.following ? follows.add(body.work) : follows.delete(body.work)
    return Response.json({ works: [...follows] })
  }
  if (action === 'weekly-watches') return Response.json({
    watched: url.searchParams.getAll('episode').filter(key => watched.has(key)), chatted: turns.length ? [four] : [],
  })
  const route = /^roleplay\/(relay-team\/(four|five))(?:\/(.*))?$/.exec(action)
  assert.ok(route, action)
  const [, key, slug, kind] = route
  const number = slug === 'four' ? 4 : 5
  if (kind === 'confirm') {
    assert.deepEqual(body, { watched: true })
    watched.add(key)
    return Response.json(chapter(number, key))
  }
  if (!kind) return Response.json(chapter(number, key))
  assert.ok(watched.has(key), 'private data requested before the reader confirms')
  if (kind === 'guess') {
    if (body) {
      assert.deepEqual(body, { revision: 4, predictionIndex: 0, note })
      guess = body
    }
    return Response.json({ guess })
  }
  if (kind === 'reveal') return Response.json({ items: key === five && guess ? [{
    sourceChapter: 'four', sourceRevision: 4, predictionIndex: 0, title, myNote: guess.note,
    outcome: 'refuted', reason, evidence,
  }] : [] })
  if (kind === 'sessions') {
    assert.equal(body.scene, scene.id)
    roomOpened = true
  } else {
    assert.equal(kind, 'sessions/' + room)
    if (body) turns.push({ id: body.id, mode: 'acting', text: body.text, answer: 'I ran until the platform ended.', locale: 'en' })
  }
  return Response.json({ id: room, entry: scene, state: { mode: 'acting', turns }, revisionChanged: false })
}

let server
let browser
try {
  const { createReaderApiHandler } = await vite.ssrLoadModule('/src/reader-api-handler.ts')
  const { parseReaderApiSettings } = await vite.ssrLoadModule('/src/features/global/site.server.ts')
  const handle = createReaderApiHandler({
    settings: parseReaderApiSettings({
      SITE_URL: fixtureSite, KNOWLEDGE_API_URL: readerOrigin, FOLIO_GLOBAL_PUBLIC_ONLY: 'true', FOLIO_GLOBAL_READER: 'true',
    }),
    bundledAsset: () => new Response(null, { status: 404 }),
  })
  server = httpServer(async (request, response) => {
    try {
      const headers = new Headers(request.headers)
      if (headers.get('Origin')?.startsWith('http://localhost:')) headers.set('Origin', fixtureSite)
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const result = await handle(new Request(fixtureSite + request.url, {
        method: request.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined,
      }))
      response.writeHead(result.status, Object.fromEntries(result.headers))
      if (result.body) Readable.fromWeb(result.body).pipe(response)
      else response.end()
    } catch (error) {
      response.writeHead(500).end(String(error))
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://localhost:' + server.address().port
  const episodeUrl = key => origin + '/en/anime/' + key.replace('/', '/chapter/') + '?roleplay=1#episode-roleplay'
  browser = await chromium.launch({ executablePath: process.env.FOLIO_BROWSER_CHROME, args: ['--no-sandbox'] })
  const guest = await browser.newPage()
  await guest.context().addCookies([{ name: 'folio_guest', value: token, url: origin }])
  for (const path of ['weekly-follows', 'roleplay/' + four + '/guess', 'roleplay/' + five + '/reveal']) {
    assert.equal((await guest.request.get(origin + '/en/' + path)).status(), 401)
  }
  assert.deepEqual(calls, [])
  await guest.close()

  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  await context.addCookies([{ name: '__Host-folio_global_reader', value: token, url: origin.replace('http:', 'https:'), secure: true }])
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  await page.goto(origin + '/en/')
  const rows = page.locator('.folio-weekly-row')
  assert.match(await rows.first().innerText(), /First Series/)
  await Promise.all([page.waitForEvent('load'), page.locator('[data-weekly-follow="' + serial + '"]').first().click()])
  assert.match(await rows.first().innerText(), /Relay Team/)
  assert.equal(await page.locator('[data-weekly-follow="' + serial + '"]').first().getAttribute('aria-pressed'), 'true')

  await page.goto(episodeUrl(four))
  const confirm = page.getByRole('button', { name: 'I’ve watched this episode' })
  await confirm.waitFor()
  assert.equal(await page.getByText(hook, { exact: true }).count(), 0)
  assert.equal(await page.getByText(title, { exact: true }).count(), 0)
  await confirm.click()
  await page.getByRole('heading', { name: hook }).waitFor()
  const source = page.getByRole('link', { name: 'The departing train' })
  assert.equal(await source.isVisible(), false)
  await page.getByText('Revisit this scene', { exact: true }).click()
  assert.equal(await source.getAttribute('href'), new URL(evidence[0].url, origin).href)
  await page.getByRole('radio', { name: title }).check()
  await page.getByRole('textbox', { name: 'Anything you want to remember? (Optional)' }).fill(note)
  await page.getByRole('button', { name: 'Save prediction' }).click()
  await page.getByText('Your prediction is saved').waitFor()
  await page.reload()
  assert.equal(await page.getByRole('radio', { name: title }).isChecked(), true)
  await page.getByRole('button', { name: 'Talk to Coach' }).click()
  const composer = page.getByRole('textbox', { name: 'What do you want to say to Coach?' })
  assert.equal(await composer.inputValue(), prompt)
  assert.deepEqual(turns, [])
  await composer.fill('Are you on your way?')
  await page.getByRole('button', { name: 'Send' }).click()
  await page.getByText('I ran until the platform ended.', { exact: false }).waitFor()

  await page.goto(episodeUrl(five))
  await confirm.waitFor()
  assert.equal(await page.getByText(reason).count(), 0)
  await confirm.click()
  await page.getByRole('heading', { name: 'My prediction from last episode' }).waitFor()
  assert.equal(await page.getByText(reason).count(), 1)
  assert.equal(await page.getByText(note, { exact: true }).count(), 1)
  assert.equal(await page.getByText('That guess was off').count(), 1)

  await page.goto(origin + '/en/')
  assert.match(await rows.first().getAttribute('href'), /\/chapter\/four\?roleplay=1/)
  await page.getByRole('link', { name: 'Continue chatting' }).click()
  await page.getByRole('heading', { name: 'Your chats' }).waitFor()
  await page.getByRole('button', { name: 'Open previous chat' }).first().click()
  await page.getByText('I ran until the platform ended.', { exact: false }).waitFor()
  assert.equal(turns.length, 1)
  console.log('PASS standalone weekly follows, watch gate, editable first line, prediction, reveal, and history')
} finally {
  await browser?.close()
  if (server) await new Promise(resolve => server.close(resolve))
  globalThis.fetch = originalFetch
  await vite.close()
}
