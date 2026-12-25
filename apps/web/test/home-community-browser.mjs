import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer as createHTTPServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

function castHash(name) {
  return 'cast-' + createHash('sha256').update(name).digest('hex').slice(0, 12)
}

const maomaoCast = castHash('猫猫')
const apothecarySlug = 'apothecary-diaries-s3-2026'
const apothecaryHref = `/work/${apothecarySlug}`
const maomaoHref = `${apothecaryHref}/character/maomao`
const kurumiSlug = 'fx-fighter-kurumi-tv-2026'
const bebopSlug = 'cowboy-bebop-tv'

const apothecaryChapters = [10, 11, 12].map(episode => ({
  slug: `episode-${episode}`,
  episode,
  label: `第 ${episode} 集`,
  title: `第 ${episode} 集`,
  href: `${apothecaryHref}/chapter/episode-${episode}`,
  image: '/art/bebop/old-town.webp',
  edition_question: episode === 12 ? '你觉得猫猫注意到指尖相触时，会怎么想？' : undefined,
}))

const discovery = [
  {
    slug: apothecarySlug,
    href: apothecaryHref,
    title: '药屋少女的呢喃',
    edition_label: '2026 TV · 第三季',
    hero_asset_key: '/art/bebop/old-town.webp',
    intro: '猫猫回到花街，壬氏以皇弟身份走进朝堂。',
    origin: 'external',
    chapters: apothecaryChapters,
    characters: [
      { slug: 'maomao', name: '猫猫', role: '回到花街的药师', portrait: '/art/bebop/spike.webp', href: maomaoHref },
      { slug: 'jinshi', name: '壬氏', role: '朝堂皇弟', href: `${apothecaryHref}/character/jinshi` },
    ],
    scene: null,
  },
  {
    slug: kurumiSlug,
    href: `/work/${kurumiSlug}`,
    title: 'FX战士久留美',
    edition_label: '2026 · TV 动画',
    hero_asset_key: '/art/bebop/tijuana.webp',
    intro: '福贺久留美坐到屏幕前面对波动。',
    origin: 'external',
    chapters: [
      { slug: 'episode-12', episode: 12, label: '第 12 集', title: '第 12 集', href: `/work/${kurumiSlug}/chapter/episode-12`, image: '/art/bebop/tijuana.webp' },
    ],
    characters: [
      { slug: 'kurumi', name: '福贺久留美', role: '外汇交易初学者', portrait: '/art/bebop/ein.webp', href: `/work/${kurumiSlug}/character/kurumi` },
    ],
    scene: null,
  },
  {
    slug: bebopSlug,
    href: `/work/${bebopSlug}`,
    title: '星际牛仔',
    edition_label: '1998 · TV 动画 · 全 26 集',
    hero_asset_key: '/art/bebop/tijuana.webp',
    intro: '登上 Bebop 号，跟随斯派克执行赏金委托。',
    origin: 'external',
    chapters: [
      { slug: 'session-1', episode: 1, label: '第 1 集', title: '第 1 集', href: `/work/${bebopSlug}/chapter/session-1` },
    ],
    characters: [
      { slug: 'spike', name: '斯派克', role: '赏金猎人', portrait: '/art/bebop/spike.webp', href: `/work/${bebopSlug}/character/spike` },
    ],
    scene: {
      slug: 'bar-visit',
      title: '两人走进酒吧',
      place: '小行星上的酒吧',
      image: '/art/bebop/old-town.webp',
      chapter_slug: 'session-1',
      href: `/work/${bebopSlug}/scene/bar-visit`,
    },
  },
]

const latestBase = [
  {
    work: kurumiSlug,
    chapter: 'episode-12',
    workName: 'FX战士久留美',
    episode: 12,
    status: 'aired',
    airedAt: '2026-12-20T10:00:00Z',
    availableAt: '2026-12-20T10:00:00Z',
    revision: 3,
    href: `/work/${kurumiSlug}/chapter/episode-12`,
    image: '/art/bebop/tijuana.webp',
    hook: '芽吹会继续持有吗？',
  },
  {
    work: apothecarySlug,
    chapter: 'episode-12',
    workName: '药屋少女的呢喃',
    episode: 12,
    status: 'aired',
    airedAt: '2026-12-19T10:00:00Z',
    availableAt: '2026-12-19T10:00:00Z',
    revision: 9,
    href: `${apothecaryHref}/chapter/episode-12`,
    image: '/art/bebop/old-town.webp',
    hook: '你觉得猫猫注意到指尖相触时，会怎么想？',
  },
]

const state = {
  ep12Revision: 9,
  ep12Characters: [maomaoCast, 'jinshi'],
  ep11Revision: 5,
  ep11Characters: ['maomao'],
  ep10Characters: [],
  ep12Fail: false,
}

const upstream = createHTTPServer((request, response) => {
  const [pathname] = request.url.split('?')
  const json = (value, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
  if (pathname === '/api/v1/knowledge/discovery') return json({ items: discovery })
  if (pathname === '/api/v1/knowledge/latest-updates') {
    return json({
      items: latestBase.map(item => item.work === apothecarySlug ? { ...item, revision: state.ep12Revision } : item),
    })
  }
  if (pathname === '/api/v1/knowledge/weekly-updates') return json({ items: [] })
  if (pathname === `/api/v1/knowledge/worlds/${apothecarySlug}`) {
    return json({ work: discovery[0], characters: discovery[0].characters, chapters: discovery[0].chapters, scenes: [], storylines: [] })
  }
  if (pathname === `/api/v1/knowledge/worlds/${apothecarySlug}/characters/maomao`) {
    return json({
      work: discovery[0],
      character: discovery[0].characters[0],
      intro: '回到花街的药师猫猫，擅长辨毒与推理。',
      appearances: apothecaryChapters,
      scene_previews: [],
    })
  }
  if (pathname === `/api/v1/reader/roleplay/${apothecarySlug}/episode-12/status`) {
    if (state.ep12Fail) return json({}, 503)
    return json({ status: 'aired', episode: 12, revision: state.ep12Revision, characters: state.ep12Characters })
  }
  return json({}, 404)
})

await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
process.env.KNOWLEDGE_API_URL = 'http://127.0.0.1:' + upstream.address().port
const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { port: 0, ws: false } })
const guest = { id: '70000000-0000-4000-a000-000000000099' }
let browser

try {
  await vite.listen()
  const origin = 'http://127.0.0.1:' + vite.httpServer.address().port
  browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {})

  async function createSession(options = {}) {
    const context = await browser.newContext({ viewport: options.viewport ?? { width: 390, height: 844 } })
    const page = await context.newPage()
    page.setDefaultTimeout(12000)
    page.on('pageerror', err => { throw err })
    const writes = []
    const watched = new Set()
    const saved = new Map()
    let guestKnown = false

    await context.route('**/*', route => {
      const url = route.request().url()
      if (new URL(url).origin === origin) return route.continue()
      return route.abort()
    })

    if (options.ssrLanding) {
      const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
      await context.route(origin + '/', async route => {
        const html = await (await landing(new URL(origin))).text()
        const withClient = html.replace(
          '<!--# include virtual="/folio-assets.html" -->',
          '<script type="module" src="/src/main.tsx"></script>',
        )
        const transformed = await vite.transformIndexHtml('/', withClient)
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: transformed })
      })
    }

    if (options.delayMainGate) {
      await context.route('**/src/main.tsx', async route => {
        await options.delayMainGate
        return route.continue()
      })
    }

    await context.route('**/reader-auth/**', async route => {
      const request = route.request()
      const { pathname } = new URL(request.url())
      const path = pathname.slice('/reader-auth/'.length)
      const method = request.method()
      const input = method === 'POST' ? request.postDataJSON() : undefined
      const json = (value, status = 200) => route.fulfill({ status, json: value })
      if (input) writes.push({ path, input })

      if (path === 'state') return json(null)
      if (path === 'guest/session') {
        guestKnown = true
        return json(guest)
      }
      if (path === 'weekly-follows') return json({ works: [] })
      if (path === 'weekly-watches') return json({ watched: [] })

      const roleMatch = /^roleplay\/([^/]+)\/([^/]+)(?:\/(.*))?$/.exec(path)
      if (!roleMatch) return json({})
      const [, work, chapter, rest = ''] = roleMatch

      const epInfo = (() => {
        if (work === apothecarySlug && chapter === 'episode-12') {
          if (state.ep12Fail) return null
          return {
            workTitle: '药屋少女的呢喃',
            episode: 12,
            revision: state.ep12Revision,
            status: 'aired',
            characters: state.ep12Characters,
            entries: [
              {
                id: 'starry-bench',
                character: maomaoCast,
                characterName: '猫猫',
                label: '星空下的长椅',
                prompt: '壬氏也来了，该继续听他说吗？',
                opening: '我刚从大广间出来，正想安静一会儿。壬氏也来了……',
              },
              {
                id: 'jinshi-corridor',
                character: 'jinshi',
                characterName: '壬氏',
                label: '大殿回廊',
                prompt: '今晚的风有点凉。',
                opening: '你竟然一个人跑来这里透气了。',
              },
            ],
          }
        }
        if (work === apothecarySlug && chapter === 'episode-11') {
          return {
            workTitle: '药屋少女的呢喃',
            episode: 11,
            revision: state.ep11Revision,
            status: 'aired',
            characters: state.ep11Characters,
            entries: [
              {
                id: 'banquet-note',
                character: 'maomao',
                characterName: '猫猫',
                label: '宴席上的纸条',
                prompt: '纸条上的字迹让人在意。',
                opening: '这张纸条摸起来带着淡淡的草药味，你注意到了吗？',
              },
              {
                id: 'jinshi-banquet',
                character: 'jinshi',
                characterName: '壬氏',
                label: '席间对视',
                prompt: '你在看什么？',
                opening: '别把宴席上的东西乱往嘴里塞。',
              },
            ],
          }
        }
        if (work === apothecarySlug && chapter === 'episode-10') {
          return {
            workTitle: '药屋少女的呢喃',
            episode: 10,
            revision: 2,
            status: 'aired',
            characters: state.ep10Characters,
            entries: [],
          }
        }
        return {
          workTitle: 'FX战士久留美',
          episode: 12,
          revision: 3,
          status: 'aired',
          characters: [],
          entries: [],
        }
      })()

      if (!epInfo) return json({}, 503)
      if (rest === 'status') {
        return json({
          workTitle: epInfo.workTitle,
          episode: epInfo.episode,
          revision: epInfo.revision,
          status: epInfo.status,
          characters: epInfo.characters,
        })
      }
      if (!guestKnown) return json({}, 401)
      const epKey = `${work}/${chapter}`
      if (rest === 'confirm') {
        watched.add(epKey)
        return json({
          workTitle: epInfo.workTitle,
          episode: epInfo.episode,
          revision: epInfo.revision,
          status: epInfo.status,
          watched: true,
          entries: epInfo.entries,
          sessions: [],
        })
      }
      if (rest === '') {
        return json({
          workTitle: epInfo.workTitle,
          episode: epInfo.episode,
          revision: epInfo.revision,
          status: epInfo.status,
          watched: watched.has(epKey),
          entries: watched.has(epKey) ? epInfo.entries : undefined,
          sessions: [...saved.values()].map(s => ({ id: s.id, scene: s.scene, resumable: true })),
        })
      }
      if (rest === 'sessions') {
        const entry = epInfo.entries.find(e => e.id === input.scene)
        assert.ok(entry, `unexpected scene ${input.scene}`)
        assert.equal(input.expectedRevision, epInfo.revision)
        assert.equal(input.expectedCharacter, entry.character)
        const record = {
          id: input.id,
          scene: entry.id,
          revision: epInfo.revision,
          entry,
          opening: entry.opening,
          state: { mode: 'acting', turns: [] },
          revisionChanged: false,
        }
        saved.set(input.id, record)
        return json(record)
      }
      if (rest.startsWith('sessions/')) {
        const id = rest.split('/').at(-1)
        const record = saved.get(id)
        if (!record) return json({}, 404)
        if (input?.action === 'speak') {
          record.state.turns.push({ id: input.id, text: input.text, answer: '好吧，那我再听他说两句。', mode: 'acting' })
        }
        return json(record)
      }
      return json({})
    })

    return { context, page, writes }
  }

  // Scenario 1: Normal Maomao direct chat (verifying cast-<sha256> matching & final landed identity = 猫猫, NOT 壬氏)
  {
    state.ep12Revision = 9
    state.ep12Characters = [maomaoCast, 'jinshi']
    state.ep11Characters = ['maomao']
    state.ep12Fail = false

    const { context, page, writes } = await createSession()
    await page.goto(origin + '/', { waitUntil: 'domcontentloaded' })
    const maomaoPill = page.locator('.folio-char-dock a', { hasText: '猫猫' })
    await maomaoPill.getByText('聊第 12 集').waitFor()
    const expectedHref = `${apothecaryHref}/chapter/episode-12?roleplay=1&latestRevision=9&roleCharacter=${maomaoCast}#episode-roleplay`
    assert.equal(await maomaoPill.getAttribute('href'), expectedHref)

    await maomaoPill.click()
    await page.waitForURL(origin + expectedHref)
    await page.getByRole('button', { name: '看完了，开始聊' }).click()
    const box = page.getByRole('textbox', { name: '想对猫猫说什么？' })
    await box.waitFor()
    await page.getByText('我刚从大广间出来，正想安静一会儿。').waitFor()
    assert.equal(await page.getByText('大殿回廊').count(), 0)
    await box.fill('先听他说完吧')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('好吧，那我再听他说两句。').waitFor()
    const sessionWrite = writes.find(w => w.path.endsWith('/sessions'))
    assert.equal(sessionWrite?.input?.expectedCharacter, maomaoCast)
    assert.equal(sessionWrite?.input?.expectedRevision, 9)
    await context.close()
  }

  // Scenario 2: Latest episode (Ep 12) does NOT have Maomao -> falls back to Ep 11 and lands on Ep 11 猫猫
  {
    state.ep12Characters = ['jinshi']
    state.ep11Characters = ['maomao']
    state.ep12Fail = false

    const { context, page, writes } = await createSession()
    await page.goto(origin + '/', { waitUntil: 'domcontentloaded' })
    const maomaoPill = page.locator('.folio-char-dock a', { hasText: '猫猫' })
    await maomaoPill.getByText('聊第 11 集').waitFor()
    const expectedHref = `${apothecaryHref}/chapter/episode-11?roleplay=1&latestRevision=5&roleCharacter=maomao#episode-roleplay`
    assert.equal(await maomaoPill.getAttribute('href'), expectedHref)

    await maomaoPill.click()
    await page.waitForURL(origin + expectedHref)
    await page.getByRole('button', { name: '看完了，开始聊' }).click()
    const box = page.getByRole('textbox', { name: '想对猫猫说什么？' })
    await box.waitFor()
    await page.getByText('这张纸条摸起来带着淡淡的草药味').waitFor()
    assert.equal(await page.getByText('席间对视').count(), 0)
    await box.fill('纸条上写的什么字？')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('好吧，那我再听他说两句。').waitFor()
    const sessionWrite = writes.find(w => w.path.endsWith('/sessions'))
    assert.equal(sessionWrite?.input?.expectedCharacter, 'maomao')
    assert.equal(sessionWrite?.input?.expectedRevision, 5)
    await context.close()
  }

  // Scenario 3: No chat-able episode for Maomao -> falls back cleanly to character profile page
  {
    state.ep12Characters = []
    state.ep11Characters = []
    state.ep10Characters = []
    state.ep12Fail = false

    const { context, page } = await createSession()
    await page.goto(origin + '/', { waitUntil: 'domcontentloaded' })
    const maomaoPill = page.locator('.folio-char-dock a', { hasText: '猫猫' })
    await maomaoPill.waitFor()
    await page.waitForTimeout(400)
    assert.equal(await maomaoPill.getAttribute('href'), maomaoHref)
    assert.equal(await maomaoPill.getByText(/聊第/).count(), 0)
    await maomaoPill.click()
    await page.waitForURL(origin + maomaoHref)
    await page.getByRole('heading', { name: '猫猫' }).waitFor()
    await context.close()
  }

  // Scenario 4: Unified search ('猫猫'), zero conflict with 编辑精选, exact visible counts, Enter finds Maomao on /works
  {
    state.ep12Characters = [maomaoCast, 'jinshi']
    state.ep11Characters = ['maomao']

    const { context, page } = await createSession()
    await page.goto(origin + '/', { waitUntil: 'domcontentloaded' })
    const searchInput = page.locator('.folio-home-search input[name="q"]')
    await searchInput.fill('猫猫')

    const banner = page.locator('.folio-search-banner')
    await banner.waitFor()
    assert.equal(await banner.getAttribute('data-result-count'), '2')
    assert.equal(await page.locator('.folio-char-dock a:visible').count(), 1)
    assert.equal(await page.locator('.folio-agent:visible').count(), 0)
    assert.equal(await page.locator('.folio-latest-list > li:visible').count(), 1)
    assert.equal(await page.locator('.folio-feature:visible').count(), 0)

    // Switch to 编辑精选 while searching 猫猫 -> exact visible count matches (1 char + 1 featured lead)
    await page.getByRole('tab', { name: '编辑精选' }).click()
    assert.equal(await banner.getAttribute('data-result-count'), '2')
    assert.equal(await page.locator('.folio-char-dock a:visible').count(), 1)
    assert.equal(await page.locator('.folio-latest:visible').count(), 0)
    assert.equal(await page.locator('.folio-feature .folio-lead:visible').count(), 1)
    assert.equal(await page.locator('.folio-feature .folio-companions a:visible').count(), 0)

    // Search non-existent term on 编辑精选 -> 0 visible cards, no leftover featured items
    await searchInput.fill('绝对不存在的番剧999')
    assert.equal(await banner.getAttribute('data-result-count'), '0')
    assert.equal(await page.locator('.folio-char-dock a:visible').count(), 0)
    assert.equal(await page.locator('.folio-feature:visible').count(), 0)
    await page.locator('.folio-filter-empty').waitFor()

    // Press Enter on 猫猫 -> navigates to /works?q=猫猫 and finds Maomao + 药屋少女的呢喃
    await searchInput.fill('猫猫')
    await searchInput.press('Enter')
    await page.waitForURL(url => url.pathname === '/works' && url.searchParams.get('q') === '猫猫')
    await page.getByRole('heading', { name: '匹配角色' }).waitFor()
    const maomaoResult = page.locator('.folio-people a.folio-person', { hasText: '猫猫' })
    assert.equal(await maomaoResult.getAttribute('href'), maomaoHref)
    await page.getByRole('heading', { name: '相关作品' }).waitFor()
    await page.locator('.folio-tile', { hasText: '药屋少女的呢喃' }).waitFor()
    assert.equal(await page.getByText('没找到').count(), 0)
    await context.close()
  }

  // Scenario 5: Production SSI landing.server.ts + src/main.tsx slow-network test:
  // verifies SSR nav isolation, zero layout jump, search draft preservation across createRoot mount, and reload refresh
  {
    state.ep12Revision = 9
    state.ep12Characters = [maomaoCast, 'jinshi']

    const ssiVite = await createServer({
      root: fileURLToPath(new URL('..', import.meta.url)),
      configFile: false,
      plugins: [react()],
      server: { host: '127.0.0.1', port: 0, ws: false, proxy: { '/api/v1/knowledge': process.env.KNOWLEDGE_API_URL } },
    })
    try {
      await ssiVite.listen()
      const ssiOrigin = 'http://127.0.0.1:' + ssiVite.httpServer.address().port
      const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')

      let releaseMain
      const gate = new Promise(resolve => { releaseMain = resolve })
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
      const page = await context.newPage()
      page.setDefaultTimeout(12000)
      page.on('pageerror', err => { throw err })

      await context.route('**/*', route => {
        const url = route.request().url()
        if (new URL(url).origin === ssiOrigin) return route.continue()
        return route.abort()
      })
      await context.route(ssiOrigin + '/', async route => {
        const html = await (await landing(new URL(ssiOrigin))).text()
        const withClient = html.replace(
          '<!--# include virtual="/folio-assets.html" -->',
          '<script type="module" src="/src/main.tsx"></script>',
        )
        const transformed = await ssiVite.transformIndexHtml('/', withClient)
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: transformed })
      })
      let gatedOnce = false
      await context.route('**/src/main.tsx', async route => {
        if (!gatedOnce) {
          gatedOnce = true
          await gate
        }
        return route.continue()
      })
      await context.route('**/reader-auth/**', async route => {
        const { pathname } = new URL(route.request().url())
        const path = pathname.slice('/reader-auth/'.length)
        const json = (value, status = 200) => route.fulfill({ status, json: value })
        if (path === 'state') return json(null)
        if (path === 'guest/session') return json(guest)
        if (path === 'weekly-follows') return json({ works: [] })
        if (path === 'weekly-watches') return json({ watched: [] })
        if (path === `roleplay/${apothecarySlug}/episode-12/status`) {
          return json({ workTitle: '药屋少女的呢喃', episode: 12, revision: state.ep12Revision, status: 'aired', characters: state.ep12Characters })
        }
        if (path === `roleplay/${apothecarySlug}/episode-12/confirm`) {
          return json({
            workTitle: '药屋少女的呢喃',
            episode: 12,
            revision: state.ep12Revision,
            status: 'aired',
            watched: true,
            entries: [{
              id: 'starry-bench',
              character: maomaoCast,
              characterName: '猫猫',
              label: '星空下的长椅',
              prompt: '壬氏也来了，该继续听他说吗？',
              opening: '我刚从大广间出来，正想安静一会儿。壬氏也来了……',
            }],
            sessions: [],
          })
        }
        if (path.endsWith('/status')) return json({ status: 'aired', episode: 11, revision: 5, characters: [] })
        if (path.startsWith('roleplay/')) return json({}, 401)
        return json({})
      })

      await page.goto(ssiOrigin + '/', { waitUntil: 'commit' })
      await page.locator('.folio-char-dock').waitFor()

      // Verify SSR before client JS runs: .folio-char-dock is horizontal grid (NOT polluted by SSR nav styles!)
      const ssrCheck = await page.evaluate(() => {
        const dock = document.querySelector('.folio-char-dock')
        const pills = [...document.querySelectorAll('.folio-char-dock a')]
        const dockStyle = getComputedStyle(dock)
        const pillStyle = getComputedStyle(pills[0])
        const hero = document.querySelector('.folio-agent')
        const seg = document.querySelector('.folio-seg-bar')
        return {
          dockDisplay: dockStyle.display,
          dockFlow: dockStyle.gridAutoFlow,
          pillBg: pillStyle.backgroundColor,
          sameRow: pills.length >= 2 && Math.abs(pills[0].getBoundingClientRect().top - pills[1].getBoundingClientRect().top) <= 2,
          hasSeg: Boolean(seg),
          heroTop: hero?.getBoundingClientRect().top ?? -1,
        }
      })
      assert.equal(ssrCheck.dockDisplay, 'grid')
      assert.equal(ssrCheck.dockFlow, 'column')
      assert.equal(ssrCheck.sameRow, true)
      assert.equal(ssrCheck.pillBg, 'rgba(0, 0, 0, 0)')
      assert.equal(ssrCheck.hasSeg, true)
      assert.ok(ssrCheck.heroTop > 0)

      // User starts typing 猫猫 into SSR search input BEFORE slow JS finishes loading!
      const ssrInput = page.locator('.folio-home-search input[name="q"]')
      await ssrInput.click()
      await ssrInput.type('猫猫')
      assert.equal(await ssrInput.inputValue(), '猫猫')

      // Release slow JS bundle and wait for React createRoot mount
      releaseMain()
      await page.locator('.folio-search-banner').waitFor()
      await page.locator('.mast').waitFor()

      // Search text and focus survived createRoot replacement!
      const hydratedState = await page.evaluate(() => {
        const input = document.querySelector('.folio-home-search input[name="q"]')
        return { value: input?.value, focused: document.activeElement === input }
      })
      assert.equal(hydratedState.value, '猫猫')
      assert.equal(hydratedState.focused, true)

      // Clear search and confirm hero vertical position matches SSR without layout jump
      await page.locator('.folio-search-banner button').click()
      await page.locator('.folio-agent').waitFor()
      const hydratedHeroTop = await page.locator('.folio-agent').evaluate(el => el.getBoundingClientRect().top)
      assert.ok(Math.abs(hydratedHeroTop - ssrCheck.heroTop) <= 8,
        `Hero jumped from ${ssrCheck.heroTop} to ${hydratedHeroTop}`)

      // Reload after revision bump (9 -> 10) and verify Maomao avatar refreshes & lands on revision 10 Maomao!
      state.ep12Revision = 10
      await page.reload({ waitUntil: 'domcontentloaded' })
      const refreshedMaomao = page.locator('.folio-char-dock a', { hasText: '猫猫' })
      await refreshedMaomao.getByText('聊第 12 集').waitFor()
      const refreshedHref = `${apothecaryHref}/chapter/episode-12?roleplay=1&latestRevision=10&roleCharacter=${maomaoCast}#episode-roleplay`
      assert.equal(await refreshedMaomao.getAttribute('href'), refreshedHref)
      await refreshedMaomao.click()
      await page.waitForURL(ssiOrigin + refreshedHref)
      await page.getByRole('button', { name: '看完了，开始聊' }).click()
      await page.getByRole('textbox', { name: '想对猫猫说什么？' }).waitFor()
      await context.close()
    } finally {
      await ssiVite.close()
    }
  }

  console.log('PASS Maomao verified roleplay routing, fallback, unified search, featured tab sync, SSR nav isolation, slow-network handoff, and reload')
} finally {
  await browser?.close()
  await vite.close()
  upstream.close()
}
