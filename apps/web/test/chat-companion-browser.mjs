import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const webRoot = fileURLToPath(new URL('..', import.meta.url))
const siteDir = join(webRoot, 'dist', 'site')
const readerApiEntry = join(webRoot, 'dist', 'reader-api', 'reader-api.js')
const mockPackDir = join(webRoot, 'test', 'fixtures', 'companion-mock-pack')

if (!existsSync(join(siteDir, 'folio-assets.html')) || !existsSync(readerApiEntry)) {
  throw new Error('Build apps/web/dist/site and apps/web/dist/reader-api before running chat-companion-browser.mjs')
}

const folioAssetsHtml = readFileSync(join(siteDir, 'folio-assets.html'), 'utf8')
const mockConfig = JSON.parse(readFileSync(join(mockPackDir, 'character.json'), 'utf8'))
const mockAtlas = JSON.parse(readFileSync(join(mockPackDir, 'atlas.json'), 'utf8'))
const mockAtlasPng = readFileSync(join(mockPackDir, 'atlas.png'))
const mockFallbackPng = readFileSync(join(mockPackDir, 'fallback.png'))

const maomaoCast = 'cast-941326814856'
const jinshiCast = 'cast-a2bb4d05cccf'
const chouCast = 'cast-551cd3a18668'
const guestToken = 'a'.repeat(64)
const accountToken = 'b'.repeat(64)

const apothecaryWorld = {
  work: {
    work_id: '11111111-1111-4111-8111-111111111111',
    revision: 1,
    slug: 'apothecary-diaries-s3-2026',
    title: '药屋少女的呢喃',
    href: '/work/apothecary-diaries-s3-2026',
    intro: '后宫试毒与推理。',
    hero_asset_key: '/i/' + 'a'.repeat(64),
  },
  characters: [
    { slug: 'maomao', name: '猫猫', href: '/work/apothecary-diaries-s3-2026/character/maomao', role: '药师' },
    { slug: 'jinshi', name: '壬氏', href: '/work/apothecary-diaries-s3-2026/character/jinshi', role: '宦官' },
    { slug: 'chou-u', name: '赵迂', href: '/work/apothecary-diaries-s3-2026/character/chou-u', role: '学徒' },
  ],
  chapters: [
    { slug: 'episode-11', episode: 11, label: '第 11 集', title: '草药纸条', href: '/work/apothecary-diaries-s3-2026/chapter/episode-11', intro: '纸条上的墨迹。' },
    { slug: 'episode-12', episode: 12, label: '第 12 集', title: '大广间余波', href: '/work/apothecary-diaries-s3-2026/chapter/episode-12', intro: '散席之后。' },
  ],
  storylines: [],
  scenes: [],
}

const otherWorld = {
  work: {
    work_id: '22222222-2222-4222-8222-222222222222',
    revision: 1,
    slug: 'other-anime-2026',
    title: '另一部同名作品',
    href: '/work/other-anime-2026',
    intro: '用来验证不同作品同名不串包。',
    hero_asset_key: '/i/' + 'b'.repeat(64),
  },
  characters: [
    { slug: 'maomao', name: '猫猫', href: '/work/other-anime-2026/character/maomao', role: '同名异作角色' },
  ],
  chapters: [
    { slug: 'episode-1', episode: 1, label: '第 1 集', title: '初见', href: '/work/other-anime-2026/chapter/episode-1', intro: '测试集。' },
  ],
  storylines: [],
  scenes: [],
}

const entriesByChapter = {
  'apothecary-diaries-s3-2026/episode-11': [
    { id: 'herb-note', character: 'maomao', characterName: '猫猫', label: '草药纸条', prompt: '这张纸条上有草药味。', opening: '猫猫把纸条对着灯火照了照。' },
  ],
  'apothecary-diaries-s3-2026/episode-12': [
    { id: 'after-banquet', character: maomaoCast, characterName: '猫猫', label: '散席之后', prompt: '刚才那道茶你闻出什么了吗？', opening: '猫猫把袖口抚平，指尖还沾着一点药粉。' },
    { id: 'corridor-talk', character: 'jinshi', characterName: '壬氏', label: '回廊对谈', prompt: '你觉得猫猫在查什么？', opening: '壬氏合上折扇，目光转向走廊尽头。' },
    { id: 'shop-errand', character: 'chou-u', characterName: '赵迂', label: '药铺跑腿', prompt: '今天的药材清单点完了吗？', opening: '赵迂抱着一摞药包探出头来。' },
  ],
  'other-anime-2026/episode-1': [
    { id: 'other-scene', character: 'maomao', characterName: '猫猫', label: '异作开场', prompt: '你好呀', opening: '同名但属于另一部作品。' },
  ],
}

const serverState = {
  watched: new Set(),
  sessions: new Map(),
  writes: [],
  apiLog: [],
  phase: 'init',
  nextReplyOverride: null,
  replyDelayMs: 0,
  turnStatusCode: 200,
  turnErrorCode: '',
  injectNewerTurnOnSpeak: false,
}

function resetServerState() {
  serverState.watched.clear()
  serverState.sessions.clear()
  serverState.writes.length = 0
  serverState.apiLog.length = 0
  serverState.phase = 'init'
  serverState.nextReplyOverride = null
  serverState.replyDelayMs = 0
  serverState.turnStatusCode = 200
  serverState.turnErrorCode = ''
  serverState.injectNewerTurnOnSpeak = false
}

function buildReply(text, character, priorTurns) {
  if (serverState.nextReplyOverride) {
    const out = serverState.nextReplyOverride
    serverState.nextReplyOverride = null
    return out
  }
  if (text.includes('别打滚')) return { answer: '好，我老实站着不动。', mood: 'calm', cue: '' }
  if (text.includes('打个滚')) return { answer: '好吧，就这一次，看好了。', mood: 'warm', cue: '蜷身顺势往前一滚' }
  if (text.includes('夸') || text.includes('害羞') || text.includes('厉害')) {
    return { answer: '别突然说这种话……只是寻常试毒罢了。', mood: 'flustered', cue: '移开视线理了理衣袖' }
  }
  if (text.includes('稀有种子')) return { answer: '哦？从哪儿寻来的？', mood: 'calm', cue: '' }
  if (text.includes('嘲笑我')) return { answer: '……纸条上写什么了？', mood: 'calm', cue: '' }
  if (text.includes('你想看看吗')) {
    const prior = priorTurns.map(t => t.text || '').join(' ')
    if (prior.includes('嘲笑')) {
      return { answer: '拿给我看看吧，别把那些话放在心上。', mood: 'warm', cue: '' }
    }
    return { answer: '稀有种子？快拿来看看是什么品种。', mood: 'warm', cue: '眼睛一亮凑近半步' }
  }
  if (text.includes('壬氏')) {
    return { answer: '壬氏大人整天忙着政务，少提他也好。', mood: 'calm', cue: '' }
  }
  return { answer: `嗯，${character === 'jinshi' ? '本官' : '我'}听到了：${text}`, mood: 'calm', cue: '' }
}

const apiServer = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  let body = ''
  req.on('data', chunk => { body += chunk })
  req.on('end', async () => {
    const input = body ? JSON.parse(body) : undefined
    const json = (value, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    serverState.apiLog.push({ phase: serverState.phase, method: req.method, path: url.pathname + url.search })
    if (input) serverState.writes.push({ phase: serverState.phase, path: url.pathname, input })

    if (url.pathname === '/api/v1/knowledge/worlds/apothecary-diaries-s3-2026') return json(apothecaryWorld)
    if (url.pathname === '/api/v1/knowledge/worlds/other-anime-2026') return json(otherWorld)
    if (url.pathname === '/api/v1/reader/state') {
      const auth = req.headers.authorization || ''
      if (auth === 'Bearer ' + accountToken) return json({ id: 'b9da87c0-cf15-4b86-814f-ef08a16a0c49', pending: false })
      return json(null)
    }
    if (url.pathname === '/api/v1/reader/guest/session') {
      return json({ id: '530b47f6-275d-4db6-9fc4-d62ef2669685', token: guestToken })
    }
    if (url.pathname.startsWith('/api/v1/reader/exploration/')) {
      return json({ sessionId: input?.id || '11111111-1111-4111-8111-111111111111', work: 'apothecary-diaries-s3-2026', contextKind: 'work', turns: [] })
    }

    const m = url.pathname.match(/^\/api\/v1\/reader\/roleplay\/([^/]+)\/([^/]+)(\/.*)?$/)
    if (m) {
      const [, workSlug, chapterSlug, rest = ''] = m
      const key = `${workSlug}/${chapterSlug}`
      const entries = entriesByChapter[key]
      if (!entries) return json({}, 404)
      const episodeNum = chapterSlug === 'episode-11' ? 11 : chapterSlug === 'episode-12' ? 12 : 1
      const statusPayload = {
        title: chapterSlug,
        workTitle: workSlug === 'other-anime-2026' ? otherWorld.work.title : apothecaryWorld.work.title,
        episode: episodeNum,
        status: 'aired',
        revision: 1,
        characters: entries.map(e => e.character),
      }
      if (rest === '/status') return json(statusPayload)

      const hasCred = req.headers['x-guest-token'] === guestToken || req.headers.authorization === 'Bearer ' + accountToken
      if (!hasCred) return json({}, 401)
      const watched = serverState.watched.has(key)
      const sessions = [...serverState.sessions.values()]
        .filter(s => s._key === key)
        .map(s => ({ id: s.id, scene: s.scene, resumable: true }))
      const catalog = { ...statusPayload, watched, entries: watched ? entries : undefined, sessions }
      if (rest === '') return json(catalog)
      if (rest === '/confirm') {
        serverState.watched.add(key)
        return json({ ...statusPayload, watched: true, entries, sessions })
      }
      if (rest === '/sessions') {
        const entry = entries.find(e => e.id === input.scene)
        if (!entry) return json({ code: 'revision_changed' }, 409)
        const rec = {
          _key: key,
          id: input.id,
          scene: entry.id,
          revision: 1,
          entry,
          opening: entry.opening,
          state: { mode: 'acting', turns: [] },
          rerollAvailable: false,
          revisionChanged: false,
        }
        serverState.sessions.set(rec.id, rec)
        const { _key, ...pub } = rec
        return json(pub)
      }
      if (rest.startsWith('/sessions/')) {
        const id = rest.split('/').at(-1)
        const rec = serverState.sessions.get(id)
        if (!rec) return json({}, 404)
        if (!input) {
          const { _key, ...pub } = rec
          return json(pub)
        }
        if (serverState.replyDelayMs > 0) {
          await new Promise(r => setTimeout(r, serverState.replyDelayMs))
        }
        if (serverState.turnStatusCode !== 200) {
          return json({ code: serverState.turnErrorCode || 'error', error: 'simulated failure' }, serverState.turnStatusCode)
        }
        if (input.action === 'speak') {
          const reply = buildReply(input.text, rec.entry.character, rec.state.turns)
          rec.state.turns.push({
            id: input.id,
            text: input.text,
            answer: reply.answer,
            mode: 'acting',
            mood: reply.mood,
            cue: reply.cue,
          })
          if (serverState.injectNewerTurnOnSpeak) {
            serverState.injectNewerTurnOnSpeak = false
            rec.state.turns.push({
              id: 'newer-turn-b-id',
              text: '另一端新消息',
              answer: '后一条回复 B 已提交。',
              mode: 'acting',
              mood: 'flustered',
            })
          }
          rec.rerollAvailable = true
        } else if (input.action === 'reroll') {
          const last = rec.state.turns.at(-1)
          const override = serverState.nextReplyOverride
          serverState.nextReplyOverride = null
          last.answer = override?.answer ?? '换个角度说：茶末里的草乌味很淡，但我确实闻出来了。'
          last.mood = override?.mood ?? 'flustered'
          last.cue = override?.cue ?? '微微偏过头'
          last.rerollId = input.id
          rec.rerollAvailable = false
        }
        const { _key, ...pub } = rec
        return json(pub)
      }
      if (rest === '/guess') return json({ guess: null })
      if (rest === '/reveal') return json({ items: [] })
    }
    res.writeHead(404).end()
  })
})
await new Promise(r => apiServer.listen(0, '127.0.0.1', r))
const apiPort = apiServer.address().port
const readerPort = apiPort + 200

const ssr = spawn(process.execPath, [readerApiEntry], {
  env: {
    ...process.env,
    READER_API_HOST: '127.0.0.1',
    READER_API_PORT: String(readerPort),
    KNOWLEDGE_API_URL: `http://127.0.0.1:${apiPort}`,
    FOLIO_SITE_DOMAIN: 'example.org',
    IMAGE_PUBLIC_ORIGIN: 'https://img.example.org',
    MEDIA_PUBLIC_ORIGIN: 'https://media.example.org',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('reader-api start timeout')), 10000)
  const poll = async () => {
    try {
      const r = await fetch(`http://127.0.0.1:${readerPort}/healthz`)
      if (r.ok) { clearTimeout(timer); resolve(); return }
    } catch {}
    setTimeout(poll, 100)
  }
  poll()
})

const mime = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.json': 'application/json',
}

let remoteManifestEnabled = true
const remoteJinshiPrefix = '/published/v1/companions/packs/apothecary-diaries-s3-2026/jinshi/2026.12.26-cdn-aabbccddeeff'
const remoteJinshiBundle = {
  schemaVersion: 1,
  assetKey: 'apothecary-diaries-s3-2026/jinshi',
  assetVersion: mockConfig.assetVersion,
  packSha256: 'a'.repeat(64),
  atlasUrl: `${remoteJinshiPrefix}/atlas.png`,
  fallbackUrl: `${remoteJinshiPrefix}/fallback.png`,
  config: mockConfig,
  atlas: mockAtlas,
}

const proxyServer = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (url.pathname === '/published/v1/companions/manifest.json') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({
      schemaVersion: 1,
      manifestVersion: remoteManifestEnabled ? 1 : 2,
      updatedAt: '2026-12-26T00:00:00Z',
      enabled: remoteManifestEnabled,
      packs: {
        'apothecary-diaries-s3-2026/jinshi': {
          workId: 'apothecary-diaries-s3-2026',
          characterId: 'jinshi',
          displayName: mockConfig.displayName,
          assetVersion: mockConfig.assetVersion,
          packSha256: 'a'.repeat(64),
          packUrl: `${remoteJinshiPrefix}/pack.json`,
          atlasUrl: `${remoteJinshiPrefix}/atlas.png`,
          fallbackUrl: `${remoteJinshiPrefix}/fallback.png`,
        },
      },
    }))
    return
  }
  if (url.pathname === `${remoteJinshiPrefix}/pack.json`) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(remoteJinshiBundle))
    return
  }
  if (url.pathname === `${remoteJinshiPrefix}/atlas.png`) {
    res.writeHead(200, { 'Content-Type': 'image/png' }).end(mockAtlasPng)
    return
  }
  if (url.pathname === `${remoteJinshiPrefix}/fallback.png`) {
    res.writeHead(200, { 'Content-Type': 'image/png' }).end(mockFallbackPng)
    return
  }
  if (url.pathname === '/__test-mock-pack/atlas.png') {
    res.writeHead(200, { 'Content-Type': 'image/png' }).end(mockAtlasPng)
    return
  }
  if (url.pathname === '/__test-mock-pack/fallback.png') {
    res.writeHead(200, { 'Content-Type': 'image/png' }).end(mockFallbackPng)
    return
  }
  if (url.pathname.startsWith('/assets/') || url.pathname === '/folio-assets.html') {
    const file = join(siteDir, url.pathname)
    if (existsSync(file)) {
      res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream' })
      res.end(readFileSync(file))
      return
    }
  }
  if (url.pathname.startsWith('/api/v1/knowledge/')) {
    const upstream = await fetch(`http://127.0.0.1:${apiPort}${req.url}`)
    res.writeHead(upstream.status, Object.fromEntries(upstream.headers))
    res.end(Buffer.from(await upstream.arrayBuffer()))
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const headersIn = {
    'x-forwarded-host': req.headers.host || '',
    'x-forwarded-proto': 'http',
  }
  if (req.headers['content-type']) headersIn['content-type'] = req.headers['content-type']
  if (req.headers.cookie) headersIn['cookie'] = req.headers.cookie
  if (req.headers['x-reader-id']) headersIn['x-reader-id'] = req.headers['x-reader-id']
  if (req.headers.origin) headersIn['origin'] = req.headers.origin
  const upstream = await fetch(`http://127.0.0.1:${readerPort}${req.url}`, {
    method: req.method,
    headers: headersIn,
    body: chunks.length ? Buffer.concat(chunks) : undefined,
  })
  const setCookies = upstream.headers.getSetCookie?.() ?? []
  const headers = Object.fromEntries(upstream.headers)
  delete headers['set-cookie']
  let body = Buffer.from(await upstream.arrayBuffer())
  if ((headers['content-type'] || '').includes('text/html')) {
    const html = body.toString('utf8').replace('<!--# include virtual="/folio-assets.html" -->', folioAssetsHtml)
    body = Buffer.from(html)
    delete headers['content-length']
  }
  if (setCookies.length) headers['set-cookie'] = setCookies
  res.writeHead(upstream.status, headers)
  res.end(body)
})
await new Promise(r => proxyServer.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${proxyServer.address().port}`

const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {})

async function inspectCanvasPixels(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('.chat-companion-canvas')
    if (!(canvas instanceof HTMLCanvasElement)) return { found: false, nonZeroAlpha: 0, width: 0, height: 0 }
    const ctx = canvas.getContext('2d')
    if (!ctx || !canvas.width || !canvas.height) return { found: true, nonZeroAlpha: 0, width: canvas.width, height: canvas.height }
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let nonZeroAlpha = 0
    for (let i = 3; i < data.length; i += 4) if (data[i] > 20) nonZeroAlpha++
    return { found: true, nonZeroAlpha, width: canvas.width, height: canvas.height }
  })
}

async function openContext(options = {}) {
  const { viewport = { width: 390, height: 844 }, reducedMotion = false, initOverrides = null, extraMockPack = false } = options
  const context = await browser.newContext({
    viewport,
    reducedMotion: reducedMotion ? 'reduce' : 'no-preference',
  })
  if (initOverrides || extraMockPack) {
    await context.addInitScript(({ overrides, mockCfg, mockAtl, origin }) => {
      const merged = { ...(overrides || {}) }
      if (mockCfg && mockAtl) {
        merged.extraPacks = {
          ...(merged.extraPacks || {}),
          'apothecary-diaries-s3-2026/jinshi': async () => ({
            assetKey: 'apothecary-diaries-s3-2026/jinshi',
            config: mockCfg,
            atlas: mockAtl,
            atlasUrl: `${origin}/__test-mock-pack/atlas.png`,
            fallbackUrl: `${origin}/__test-mock-pack/fallback.png`,
          }),
        }
      }
      window.__FOLIO_COMPANION_TEST_OVERRIDES__ = merged
    }, {
      overrides: initOverrides,
      mockCfg: extraMockPack ? mockConfig : null,
      mockAtl: extraMockPack ? mockAtlas : null,
      origin: base,
    })
  }
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  const assetResponses = []
  await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort())
  page.on('response', res => {
    const u = new URL(res.url())
    if (
      u.pathname.startsWith('/assets/') ||
      u.pathname.startsWith('/__test-mock-pack/') ||
      u.pathname.startsWith('/published/v1/companions/')
    ) {
      assetResponses.push({
        path: u.pathname,
        status: res.status(),
        contentType: res.headers()['content-type'] || '',
        bytes: Number(res.headers()['content-length'] || 0),
      })
    }
  })
  return { context, page, assetResponses }
}

const metricsReport = {}

try {
  // =========================================================================
  // 1. Default-OFF production build: zero companion assets, clocks, or extra requests
  // =========================================================================
  {
    resetServerState()
    const { context, page, assetResponses } = await openContext()
    serverState.phase = 'off-open'
    await page.goto(`${base}/work/apothecary-diaries-s3-2026/chapter/episode-12?roleplay=1&latestRevision=1&roleCharacter=${maomaoCast}#episode-roleplay`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: '看完了，开始聊' }).click()
    const box = page.getByRole('textbox', { name: '想对猫猫说什么？' })
    await box.waitFor()
    await page.waitForTimeout(250)

    assert.equal(await page.locator('[data-companion-stage]').count(), 0)
    assert.equal(assetResponses.some(r => r.path.includes('atlas-') || r.path.includes('fallback-') || r.path.includes('maomao-')), false)
    const clocks = await page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.activeClocks ?? 0)
    assert.equal(clocks, 0)

    serverState.phase = 'off-first-send'
    const t0 = performance.now()
    await box.fill('茶里有什么异常？')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('听到了：茶里有什么异常？').waitFor()
    const offFirstReplyMs = Math.round(performance.now() - t0)

    serverState.phase = 'off-reroll'
    await page.getByRole('button', { name: '换个回答' }).click()
    await page.getByText('茶末里的草乌味很淡').waitFor()

    const offSendWrites = serverState.writes.filter(w => w.phase === 'off-first-send').length
    const offRerollWrites = serverState.writes.filter(w => w.phase === 'off-reroll').length
    assert.equal(offSendWrites, 2) // POST /sessions + POST /sessions/:id
    assert.equal(offRerollWrites, 1) // POST /sessions/:id (reroll)
    metricsReport.off = { offFirstReplyMs, offSendWrites, offRerollWrites, downloadedCompanionAssets: 0 }
    await context.close()
    console.log('PASS 1: default-off prod build downloads zero companion packs, zero clocks, zero extra writes')
  }

  // =========================================================================
  // 2. Enabled prod build: Maomao ep12 (cast-*) & ep11 (maomao), guest promotion,
  //    reroll, reload restore, mention guard, cross-work isolation, ask-mode pause
  // =========================================================================
  {
    resetServerState()
    const { context, page, assetResponses } = await openContext({
      initOverrides: { enabled: true, allowlist: ['apothecary-diaries-s3-2026/maomao'], speedScale: 2 },
    })

    // Unconfirmed gate MUST NOT preload Maomao pack
    await page.goto(`${base}/work/apothecary-diaries-s3-2026/chapter/episode-12?roleplay=1&latestRevision=1&roleCharacter=${maomaoCast}#episode-roleplay`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: '看完了，开始聊' }).waitFor()
    await page.waitForTimeout(200)
    assert.equal(assetResponses.some(r => r.path.includes('atlas-')), false)

    // Confirm watch -> Maomao enters cleanly once
    await page.getByRole('button', { name: '看完了，开始聊' }).click()
    const box = page.getByRole('textbox', { name: '想对猫猫说什么？' })
    await box.waitFor()
    const stage = page.locator('[data-companion-stage="1"]')
    await stage.waitFor()
    await page.waitForFunction(() => (window.__FOLIO_COMPANION_METRICS__?.renderedFrames ?? 0) >= 2)

    // Verify atlas MIME type, real rendered RGBA pixels on canvas, and activeClocks === 1
    const atlasRes = assetResponses.find(r => r.path.includes('atlas-'))
    assert.ok(atlasRes && atlasRes.status === 200 && atlasRes.contentType.includes('image/png'))
    const px = await inspectCanvasPixels(page)
    assert.ok(px.found && px.nonZeroAlpha > 300, `expected drawn sprite pixels, got ${JSON.stringify(px)}`)
    const convBeforeSend = await stage.getAttribute('data-conversation')
    assert.equal(await stage.getAttribute('data-character'), 'apothecary-diaries-s3-2026/maomao')
    assert.equal(await page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.activeClocks), 1)

    // Wait for entrance walk to settle to idle
    await page.waitForFunction(() => document.querySelector('[data-companion-stage="1"]')?.dataset.phase === 'idle')

    // First-time guest send: promotes guest session, MUST NOT re-enter or change conversationId,
    // preserves original `cast-*` expectedCharacter, and mentioning 壬氏 keeps Maomao!
    serverState.phase = 'on-first-send'
    const t0 = performance.now()
    await box.fill('壬氏刚才是不是在看这边？')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('壬氏大人整天忙着政务').waitFor()
    const onFirstReplyMs = Math.round(performance.now() - t0)
    await page.waitForTimeout(150)

    assert.equal(await stage.getAttribute('data-conversation'), convBeforeSend)
    assert.equal(await stage.getAttribute('data-character'), 'apothecary-diaries-s3-2026/maomao')
    assert.notEqual(await stage.getAttribute('data-phase'), 'entrance')
    const sessionWrite = serverState.writes.find(w => w.path.endsWith('/sessions'))
    assert.equal(sessionWrite?.input?.expectedCharacter, maomaoCast)
    assert.equal(serverState.writes.filter(w => w.phase === 'on-first-send').length, 2) // Zero extra chat requests!

    // Reroll: reuses turn.id, sets rerollId === requestId -> plays bashful_react (`shy`) once
    serverState.phase = 'on-reroll'
    await page.getByRole('button', { name: '换个回答' }).click()
    await page.getByText('茶末里的草乌味很淡').waitFor()
    await page.waitForFunction(() => window.__FOLIO_COMPANION_METRICS__?.lastIntent === 'bashful_react')
    assert.equal(await page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.lastAction), 'shy')
    assert.equal(serverState.writes.filter(w => w.phase === 'on-reroll').length, 1)

    // Switch to 剧情问答 (ask=true) -> activeClocks MUST drop to 0!
    await page.getByRole('button', { name: '剧情问答' }).click()
    await page.waitForFunction(() => (window.__FOLIO_COMPANION_METRICS__?.activeClocks ?? -1) === 0)
    // Return to Maomao chat -> clock resumes cleanly at 1 without replaying shy
    await page.getByRole('button', { name: '和猫猫聊' }).click()
    await page.waitForFunction(() => (window.__FOLIO_COMPANION_METRICS__?.activeClocks ?? -1) === 1)

    // Reload -> restores existing session, skips entrance, does NOT replay prior flustered turn!
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.getByText('茶末里的草乌味很淡').waitFor()
    await stage.waitFor()
    await page.waitForTimeout(200)
    assert.equal(await stage.getAttribute('data-phase'), 'idle')
    assert.equal(await page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.eventHistory.length ?? 0), 0)

    // "开始新对话" resets conversationId
    const convBeforeRestart = await stage.getAttribute('data-conversation')
    await page.getByRole('button', { name: '开始新对话' }).click()
    await page.waitForFunction(prev => document.querySelector('[data-companion-stage="1"]')?.dataset.conversation !== prev, convBeforeRestart)

    // Same question under two different priors + "别打滚" + 2x consecutive flustered
    await box.fill('我找到了稀有种子')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('哦？从哪儿寻来的？').waitFor()
    await box.fill('你想看看吗')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('稀有种子？快拿来看看是什么品种。').waitFor()
    await page.waitForFunction(() => window.__FOLIO_COMPANION_METRICS__?.lastIntent === 'curious_step')

    // Restart -> distressed prior -> same question stays quiet!
    await page.getByRole('button', { name: '开始新对话' }).click()
    await box.fill('有人写纸条嘲笑我')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('纸条上写什么了？').waitFor()
    await box.fill('你想看看吗')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('别把那些话放在心上').waitFor()
    await page.waitForFunction(() => window.__FOLIO_COMPANION_METRICS__?.lastIntent === 'quiet_companion')

    // "别打滚" -> quiet_companion, never roll
    await box.fill('别打滚')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('我老实站着不动').waitFor()
    await page.waitForFunction(() => window.__FOLIO_COMPANION_METRICS__?.lastIntent === 'quiet_companion')

    // 2x consecutive flustered -> BOTH fire bashful_react once each
    await page.getByRole('button', { name: '开始新对话' }).click()
    await box.fill('你真的很厉害')
    await page.getByRole('button', { name: '发送' }).click()
    await page.waitForFunction(() => (window.__FOLIO_COMPANION_METRICS__?.eventHistory.filter(e => e.intent === 'bashful_react').length ?? 0) === 1)
    await box.fill('真的再夸你一次')
    await page.getByRole('button', { name: '发送' }).click()
    await page.waitForFunction(() => (window.__FOLIO_COMPANION_METRICS__?.eventHistory.filter(e => e.intent === 'bashful_react').length ?? 0) === 2)

    // Wait-retry returning session that already includes newer turn B -> neither A nor B triggers!
    const countBeforeStale = await page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.eventHistory.length ?? 0)
    serverState.injectNewerTurnOnSpeak = true
    await box.fill('这条会遇到晚返回')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('后一条回复 B 已提交。').waitFor()
    await page.waitForTimeout(200)
    assert.equal(await page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.eventHistory.length ?? 0), countBeforeStale)

    // 429 error -> zero extra events
    serverState.turnStatusCode = 429
    await box.fill('触发限流')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('今天的对话次数已用完').waitFor()
    assert.equal(await page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.eventHistory.length ?? 0), countBeforeStale)
    serverState.turnStatusCode = 200

    // Episode 11 canonical `maomao` uses the same pack and sends `expectedCharacter: 'maomao'`
    serverState.watched.add('apothecary-diaries-s3-2026/episode-11')
    await page.goto(`${base}/work/apothecary-diaries-s3-2026/chapter/episode-11?roleplay=1&latestRevision=1&roleCharacter=maomao#episode-roleplay`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('textbox', { name: '想对猫猫说什么？' }).waitFor()
    await stage.waitFor()
    assert.equal(await stage.getAttribute('data-character'), 'apothecary-diaries-s3-2026/maomao')
    await page.getByRole('textbox', { name: '想对猫猫说什么？' }).fill('纸条写什么？')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('听到了：纸条写什么？').waitFor()
    assert.equal(serverState.writes.filter(w => w.path.includes('episode-11/sessions')).at(0)?.input?.expectedCharacter, 'maomao')

    // Cross-work same slug (`other-anime-2026/maomao`) MUST NOT load Maomao's pack!
    serverState.watched.add('other-anime-2026/episode-1')
    await page.goto(`${base}/work/other-anime-2026/chapter/episode-1?roleplay=1&latestRevision=1&roleCharacter=maomao#episode-roleplay`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('textbox', { name: '想对猫猫说什么？' }).waitFor()
    await page.waitForTimeout(250)
    assert.equal(await page.locator('[data-companion-stage]').count(), 0)

    metricsReport.on = {
      onFirstReplyMs,
      atlasBytes: atlasRes.bytes || readFileSync(join(siteDir, atlasRes.path)).length,
      canvasPx: `${px.width}x${px.height}`,
      nonZeroAlphaPixels: px.nonZeroAlpha,
    }
    await context.close()
    console.log('PASS 2: ep11/ep12 cast-* sharing, guest promotion, reroll, priors, stale retry, cross-work isolation, ask pause')
  }

  // =========================================================================
  // 3. Embedded WorkChat (fan toggle) + Ops poster invitation deep link
  // =========================================================================
  {
    resetServerState()
    serverState.watched.add('apothecary-diaries-s3-2026/episode-12')
    const { context, page, assetResponses } = await openContext({
      initOverrides: { enabled: true, allowlist: ['apothecary-diaries-s3-2026/maomao'] },
    })
    // Pre-seed guest cookie via normal page hit
    await page.context().addCookies([{ name: 'folio_guest', value: guestToken, domain: '127.0.0.1', path: '/reader-auth' }])

    // Embedded WorkChat starts in plot Q&A (`fan === false`) -> ZERO companion pack downloaded, ZERO clocks!
    await page.goto(`${base}/work/apothecary-diaries-s3-2026?explore=1&chapter=episode-12`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('tab', { name: '角色演绎' }).waitFor()
    await page.waitForTimeout(250)
    assert.equal(assetResponses.some(r => r.path.includes('atlas-')), false)
    assert.equal(await page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.activeClocks ?? 0), 0)

    // Switch to 角色演绎 (`fan === true`) and enter Maomao scene -> renders inside `.wc-fan-dock .scene-compose`
    await page.getByRole('tab', { name: '角色演绎' }).click()
    await page.getByRole('button', { name: '找猫猫聊聊' }).click()
    await page.locator('.wc-fan-dock .scene-compose [data-companion-stage="1"]').waitFor()
    await page.waitForFunction(() => (window.__FOLIO_COMPANION_METRICS__?.activeClocks ?? 0) === 1)

    // Switch back to 剧情问答 (`fan === false`) -> clock immediately drops to 0!
    await page.locator('.wc-fan-dock').getByRole('tab', { name: '剧情问答' }).click()
    await page.waitForFunction(() => (window.__FOLIO_COMPANION_METRICS__?.activeClocks ?? -1) === 0)

    // Ops poster deep link (`roleScene=after-banquet`) -> enters Maomao SceneChat directly when watched,
    // using invitation.cast with zero duplicate work fetches; plain `?prompt=...` plot Q&A NEVER loads companion!
    await page.goto(`${base}/work/apothecary-diaries-s3-2026?prompt=普通剧情问答`, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(250)
    assert.equal(await page.locator('[data-companion-stage]').count(), 0)
    assert.equal(await page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.activeClocks ?? 0), 0)

    await page.goto(`${base}/work/apothecary-diaries-s3-2026?chapter=episode-12&roleScene=after-banquet&prompt=测试邀请`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('textbox', { name: '想对猫猫说什么？' }).waitFor()
    await page.locator('[data-companion-stage="1"]').waitFor()
    assert.equal(await page.locator('[data-companion-stage="1"]').getAttribute('data-character'), 'apothecary-diaries-s3-2026/maomao')

    await context.close()
    console.log('PASS 3: embedded WorkChat fan-visibility pause/resume & Ops poster invitation deep link')
  }

  // =========================================================================
  // 4. Multi-character rapid switch + 3s delayed decode race (A -> B -> A)
  //    + same intent different action + no-pack 3rd character (`chou-u`)
  // =========================================================================
  {
    resetServerState()
    serverState.watched.add('apothecary-diaries-s3-2026/episode-12')
    const { context, page } = await openContext({
      initOverrides: {
        enabled: true,
        allowlist: ['apothecary-diaries-s3-2026/*'],
        decodeDelayMs: { 'apothecary-diaries-s3-2026/maomao': 3000 },
        speedScale: 2,
      },
      extraMockPack: true,
    })
    await page.context().addCookies([{ name: 'folio_guest', value: guestToken, domain: '127.0.0.1', path: '/reader-auth' }])

    // Enter episode 12 scene picker -> choose Maomao (3s decode delay starts!)
    await page.goto(`${base}/work/apothecary-diaries-s3-2026/chapter/episode-12?roleplay=1#episode-roleplay`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: '找猫猫聊聊' }).click()
    await page.getByRole('textbox', { name: '想对猫猫说什么？' }).waitFor()
    await page.waitForTimeout(250) // Maomao decode still pending (3000ms)

    // Switch immediately to Jinshi (10f non-Maomao local test pack, instant decode!)
    await page.getByRole('button', { name: '换一幕聊聊' }).click()
    await page.getByRole('button', { name: '找壬氏聊聊' }).click()
    const stage = page.locator('[data-companion-stage="1"]')
    await stage.waitFor()
    assert.equal(await stage.getAttribute('data-character'), 'apothecary-diaries-s3-2026/jinshi')
    assert.equal(await page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.activeClocks), 1)

    // Same intent `bashful_react` triggers `bow` on Jinshi (NOT Maomao's `shy`)!
    await page.getByRole('textbox', { name: '想对壬氏说什么？' }).fill('夸你一句真厉害')
    await page.getByRole('button', { name: '发送' }).click()
    await page.waitForFunction(() => window.__FOLIO_COMPANION_METRICS__?.lastAction === 'bow')

    // Wait past the original 3s Maomao decode timer -> Maomao MUST NEVER flash back over Jinshi!
    await page.waitForTimeout(3100)
    assert.equal(await stage.getAttribute('data-character'), 'apothecary-diaries-s3-2026/jinshi')
    assert.equal(await page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.activeClocks), 1)

    // Switch to 3rd character without a pack (`chou-u` 赵迂) -> zero companion bar, normal chat works!
    await page.getByRole('button', { name: '换一幕聊聊' }).click()
    await page.getByRole('button', { name: '找赵迂聊聊' }).click()
    await page.getByRole('textbox', { name: '想对赵迂说什么？' }).waitFor()
    await page.waitForTimeout(250)
    assert.equal(await page.locator('[data-companion-stage]').count(), 0)
    assert.equal(await page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.activeClocks), 0)

    await context.close()
    console.log('PASS 4: 3s delayed decode A->B race (no flash-back), same-intent different-action (bow vs shy), no-pack 3rd character fallback')
  }

  // =========================================================================
  // 5. Degradation: atlas 404 -> static fallback PNG drawn, broken config,
  //    reduced motion, user hide persistence
  // =========================================================================
  {
    resetServerState()
    serverState.watched.add('apothecary-diaries-s3-2026/episode-12')

    // 5a. Atlas 404 -> static fallback.png drawn, activeClocks === 0, chat still sends!
    const fbCtx = await openContext({
      initOverrides: { enabled: true, allowlist: ['apothecary-diaries-s3-2026/maomao'], forceAtlasFail: true },
    })
    await fbCtx.page.context().addCookies([{ name: 'folio_guest', value: guestToken, domain: '127.0.0.1', path: '/reader-auth' }])
    await fbCtx.page.goto(`${base}/work/apothecary-diaries-s3-2026/chapter/episode-12?roleplay=1&latestRevision=1&roleCharacter=${maomaoCast}#episode-roleplay`, { waitUntil: 'domcontentloaded' })
    const fbStage = fbCtx.page.locator('[data-companion-stage="1"]')
    await fbStage.waitFor()
    assert.equal(await fbStage.getAttribute('data-fallback'), '1')
    assert.equal(await fbCtx.page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.activeClocks), 0)
    const fbPx = await inspectCanvasPixels(fbCtx.page)
    assert.ok(fbPx.nonZeroAlpha > 300, 'fallback.png must draw real non-empty pixels')
    await fbCtx.page.getByRole('textbox', { name: '想对猫猫说什么？' }).fill('图集断网还能聊')
    await fbCtx.page.getByRole('button', { name: '发送' }).click()
    await fbCtx.page.getByText('听到了：图集断网还能聊').waitFor()
    await fbCtx.context.close()

    // 5b. Invalid config -> hides gracefully without crashing chat or clearing draft
    const badCtx = await openContext({
      initOverrides: { enabled: true, allowlist: ['apothecary-diaries-s3-2026/maomao'], forceConfigInvalid: true },
    })
    await badCtx.page.context().addCookies([{ name: 'folio_guest', value: guestToken, domain: '127.0.0.1', path: '/reader-auth' }])
    await badCtx.page.goto(`${base}/work/apothecary-diaries-s3-2026/chapter/episode-12?roleplay=1&latestRevision=1&roleCharacter=${maomaoCast}#episode-roleplay`, { waitUntil: 'domcontentloaded' })
    await badCtx.page.getByRole('textbox', { name: '想对猫猫说什么？' }).fill('配置损坏草稿保留')
    await badCtx.page.waitForTimeout(250)
    assert.equal(await badCtx.page.locator('[data-companion-stage]').count(), 0)
    assert.equal(await badCtx.page.getByRole('textbox', { name: '想对猫猫说什么？' }).inputValue(), '配置损坏草稿保留')
    await badCtx.context.close()

    // 5b2. Missing/disabled actions -> falls back to default idle cleanly while chat works
    const missCtx = await openContext({
      initOverrides: { enabled: true, allowlist: ['apothecary-diaries-s3-2026/maomao'], disabledActions: ['shy', 'roll'] },
    })
    await missCtx.page.context().addCookies([{ name: 'folio_guest', value: guestToken, domain: '127.0.0.1', path: '/reader-auth' }])
    await missCtx.page.goto(`${base}/work/apothecary-diaries-s3-2026/chapter/episode-12?roleplay=1&latestRevision=1&roleCharacter=${maomaoCast}#episode-roleplay`, { waitUntil: 'domcontentloaded' })
    await missCtx.page.locator('[data-companion-stage="1"]').waitFor()
    await missCtx.page.getByRole('textbox', { name: '想对猫猫说什么？' }).fill('夸你一句真厉害')
    await missCtx.page.getByRole('button', { name: '发送' }).click()
    await missCtx.page.waitForFunction(() => window.__FOLIO_COMPANION_METRICS__?.lastIntent === 'bashful_react')
    assert.equal(await missCtx.page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.lastAction), 'idle')
    await missCtx.context.close()

    // 5c. prefers-reduced-motion: reduce -> renders static frame, activeClocks === 0
    const rmCtx = await openContext({
      reducedMotion: true,
      initOverrides: { enabled: true, allowlist: ['apothecary-diaries-s3-2026/maomao'] },
    })
    await rmCtx.page.context().addCookies([{ name: 'folio_guest', value: guestToken, domain: '127.0.0.1', path: '/reader-auth' }])
    await rmCtx.page.goto(`${base}/work/apothecary-diaries-s3-2026/chapter/episode-12?roleplay=1&latestRevision=1&roleCharacter=${maomaoCast}#episode-roleplay`, { waitUntil: 'domcontentloaded' })
    await rmCtx.page.locator('[data-companion-stage="1"]').waitFor()
    assert.equal(await rmCtx.page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.activeClocks), 0)

    // User hide button persists across reload & can be restored
    await rmCtx.page.getByRole('button', { name: '隐藏小人' }).click()
    await rmCtx.page.locator('[data-companion-hidden="1"]').waitFor()
    await rmCtx.page.reload({ waitUntil: 'domcontentloaded' })
    await rmCtx.page.locator('[data-companion-hidden="1"]').waitFor()
    await rmCtx.page.getByRole('button', { name: '显示小人' }).click()
    await rmCtx.page.locator('[data-companion-stage="1"]').waitFor()
    await rmCtx.context.close()
    console.log('PASS 5: atlas 404 fallback draw, broken config isolation, reduced-motion zero clocks, user hide persistence')
  }

  // =========================================================================
  // 6. Responsive viewports (320x568, 390x844, 430x932, 1440x900),
  //    20-turn thread, IME composition, multiline, soft-keyboard collapse & share dialog
  // =========================================================================
  {
    resetServerState()
    serverState.watched.add('apothecary-diaries-s3-2026/episode-12')
    const viewports = [
      { width: 320, height: 568 },
      { width: 390, height: 844 },
      { width: 430, height: 932 },
      { width: 1440, height: 900 },
    ]
    for (const vp of viewports) {
      const { context, page } = await openContext({
        viewport: vp,
        initOverrides: { enabled: true, allowlist: ['apothecary-diaries-s3-2026/maomao'], speedScale: 2 },
      })
      await page.context().addCookies([{ name: 'folio_guest', value: guestToken, domain: '127.0.0.1', path: '/reader-auth' }])
      await page.goto(`${base}/work/apothecary-diaries-s3-2026/chapter/episode-12?roleplay=1&latestRevision=1&roleCharacter=${maomaoCast}#episode-roleplay`, { waitUntil: 'domcontentloaded' })
      const stage = page.locator('[data-companion-stage="1"]')
      await stage.waitFor()
      const stageBox = await stage.boundingBox()
      const inputBox = await page.locator('.scene-compose textarea').boundingBox()
      const sendBox = await page.getByRole('button', { name: '发送' }).boundingBox()
      assert.ok(stageBox && inputBox && sendBox, `missing boxes on ${vp.width}x${vp.height}`)
      assert.ok(stageBox.height >= 72 && stageBox.height <= 112, `unexpected stage height ${stageBox.height} on ${vp.width}x${vp.height}`)
      assert.ok(sendBox.x + sendBox.width <= vp.width + 1, `send button clipped on ${vp.width}x${vp.height}`)

      if (vp.width === 390) {
        const box = page.getByRole('textbox', { name: '想对猫猫说什么？' })
        // IME composition Enter MUST NOT send
        await box.fill('中文选词中')
        await box.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
        await page.waitForTimeout(100)
        assert.equal(await page.locator('.episode-roleplay-turns > div').count(), 0)

        // 20-turn conversation + multiline message
        for (let i = 1; i <= 20; i++) {
          const msg = i === 20 ? '第20轮多行消息第一行\n第二行测试自动增高\n第三行依然可操作' : `第${i}轮对话内容`
          await box.fill(msg)
          await page.getByRole('button', { name: '发送' }).click()
          await page.getByText(i === 20 ? '听到了：第20轮多行消息第一行' : `听到了：第${i}轮对话内容`).waitFor()
        }
        assert.equal(await page.locator('.episode-roleplay-turns > div').count(), 20)

        // Scroll up to read history -> `below` activates -> scroll back down cleanly
        await page.evaluate(() => {
          const el = document.querySelector('.scene-role')
          if (el) { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')) }
        })
        await page.getByRole('button', { name: '回到最新消息' }).waitFor()
        await page.getByRole('button', { name: '回到最新消息' }).click()

        // Share dialog opens & closes without obstruction
        await page.getByRole('button', { name: '分享场景' }).click()
        await page.getByRole('button', { name: '关闭' }).click()

        // Simulated soft keyboard (short landscape/keyboard viewport) -> collapses to compact static avatar,
        // zero clocks, textarea stays focused, and composer remains completely inside viewport!
        await box.focus()
        await page.setViewportSize({ width: 390, height: 380 })
        await page.locator('[data-companion-compact="1"]').waitFor()
        assert.equal(await page.evaluate(() => window.__FOLIO_COMPANION_METRICS__?.activeClocks), 0)
        assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA')
        const kbInputBox = await box.boundingBox()
        const kbSendBox = await page.getByRole('button', { name: '发送' }).boundingBox()
        assert.ok(kbInputBox && kbSendBox && kbInputBox.y + kbInputBox.height <= 382 && kbSendBox.y + kbSendBox.height <= 382,
          `soft-keyboard composer clipped: input=${JSON.stringify(kbInputBox)} send=${JSON.stringify(kbSendBox)}`)
      }
      await context.close()
    }
    console.log('PASS 6: 4 viewports (320x568..1440x900), 20 turns, IME, multiline, history scroll, share dialog, soft-keyboard collapse')
  }

  // =========================================================================
  // SCENARIO 7: Remote Ops CDN Manifest Distribution (zero frontend rebuild) + Kill-Switch
  // =========================================================================
  {
    const manifestUrl = `${base}/published/v1/companions/manifest.json`
    remoteManifestEnabled = true

    // 7a. Character NOT in frontend static registry (jinshi) loads & renders directly from Ops CDN manifest!
    {
      resetServerState()
      serverState.watched.add('apothecary-diaries-s3-2026/episode-12')
      const { context, page, assetResponses } = await openContext()
      await page.context().addCookies([{ name: 'folio_guest', value: guestToken, domain: '127.0.0.1', path: '/reader-auth' }])
      await page.goto(
        `${base}/work/apothecary-diaries-s3-2026/chapter/episode-12?roleplay=1&companion=1&companionAllow=manifest&companionManifest=${encodeURIComponent(manifestUrl)}#episode-roleplay`,
        { waitUntil: 'domcontentloaded' },
      )
      await page.getByRole('button', { name: '找壬氏聊聊' }).click()
      const stage = page.locator('[data-companion-stage="1"]')
      await stage.waitFor()
      assert.equal(await stage.getAttribute('data-character'), 'apothecary-diaries-s3-2026/jinshi')
      await page.waitForTimeout(250)
      const px = await inspectCanvasPixels(page)
      assert.ok(px.found && px.nonZeroAlpha > 50, `CDN Jinshi failed to draw pixels: ${JSON.stringify(px)}`)
      const cdnPaths = assetResponses.map(r => r.path)
      assert.ok(cdnPaths.includes('/published/v1/companions/manifest.json'), 'Expected manifest.json fetch')
      assert.ok(cdnPaths.includes(`${remoteJinshiPrefix}/pack.json`), 'Expected remote pack.json fetch')
      assert.ok(cdnPaths.includes(`${remoteJinshiPrefix}/atlas.png`), 'Expected remote atlas.png fetch')
      assert.ok(!cdnPaths.some(p => p.includes('maomao')), 'Must NOT download Maomao static assets when opening Jinshi from CDN')
      await context.close()
    }

    // 7b. Live Ops kill-switch (manifest.enabled = false) immediately disables companion with ZERO pack downloads!
    {
      remoteManifestEnabled = false
      resetServerState()
      serverState.watched.add('apothecary-diaries-s3-2026/episode-12')
      const { context, page, assetResponses } = await openContext()
      await page.context().addCookies([{ name: 'folio_guest', value: guestToken, domain: '127.0.0.1', path: '/reader-auth' }])
      await page.goto(
        `${base}/work/apothecary-diaries-s3-2026/chapter/episode-12?roleplay=1&companion=1&companionAllow=manifest&companionManifest=${encodeURIComponent(manifestUrl)}#episode-roleplay`,
        { waitUntil: 'domcontentloaded' },
      )
      await page.getByRole('button', { name: '找壬氏聊聊' }).click()
      await page.getByRole('textbox', { name: '想对壬氏说什么？' }).waitFor()
      await page.waitForTimeout(250)
      assert.equal(await page.locator('[data-companion-stage]').count(), 0)
      const cdnPaths = assetResponses.map(r => r.path)
      assert.ok(cdnPaths.includes('/published/v1/companions/manifest.json'), 'Expected manifest.json kill-switch check')
      assert.ok(!cdnPaths.some(p => p.endsWith('/pack.json') || p.endsWith('/atlas.png')), 'Kill-switch must download zero packs')
      await context.close()
    }

    // 7c. Default-off (companion=0) makes ZERO requests even to manifest.json!
    {
      remoteManifestEnabled = true
      resetServerState()
      serverState.watched.add('apothecary-diaries-s3-2026/episode-12')
      const { context, page, assetResponses } = await openContext()
      await page.context().addCookies([{ name: 'folio_guest', value: guestToken, domain: '127.0.0.1', path: '/reader-auth' }])
      await page.goto(
        `${base}/work/apothecary-diaries-s3-2026/chapter/episode-12?roleplay=1&companion=0&companionAllow=manifest&companionManifest=${encodeURIComponent(manifestUrl)}#episode-roleplay`,
        { waitUntil: 'domcontentloaded' },
      )
      await page.getByRole('button', { name: '找壬氏聊聊' }).click()
      await page.getByRole('textbox', { name: '想对壬氏说什么？' }).waitFor()
      await page.waitForTimeout(200)
      assert.equal(await page.locator('[data-companion-stage]').count(), 0)
      assert.equal(assetResponses.filter(r => r.path.startsWith('/published/v1/companions/')).length, 0)
      await context.close()
    }

    console.log('PASS 7: Remote Ops CDN manifest loads non-bundled character (zero rebuild), live kill-switch, and default-off zero-fetch')
  }

  if (process.env.COMPANION_METRICS_OUT) {
    writeFileSync(process.env.COMPANION_METRICS_OUT, JSON.stringify(metricsReport, null, 2))
  }
  console.log('ALL CHAT COMPANION PROD-BUILD E2E TESTS PASSED!')
} finally {
  await browser.close()
  ssr.kill()
  proxyServer.close()
  apiServer.close()
}
