import assert from 'node:assert/strict'
import { createServer as createHTTPServer } from 'node:http'
import { existsSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const screenshotDir = process.env.SUGGESTIONS_SCREENSHOT_DIR || ''
if (screenshotDir && !existsSync(screenshotDir)) mkdirSync(screenshotDir, { recursive: true })

// Brand-new work & characters NEVER hardcoded anywhere in the frontend:
// 1. lantern-ferry / chenzhou (no companion sprite pack!)
// 2. apotheca-herb / qingdai (same-work character with distinct personality)
const lanternWork = {
  work_id: '77777777-7777-4777-8777-777777777777',
  slug: 'lantern-ferry',
  title: '灯船记',
  edition_label: 'TV 动画',
  intro: '夜渡河面的旧船故事。',
  cast_title: '主要角色',
  hero_asset_key: null,
  href: '/work/lantern-ferry',
  revision: 1,
  origin: 'original',
}

const chenzhouCard = {
  slug: 'brand-new-courier',
  name: '沉舟',
  role: '寡言的夜渡送信人',
  href: '/work/lantern-ferry/character/brand-new-courier',
}

const lanternOverview = {
  work: lanternWork,
  completed_scope: null,
  reader_intro: null,
  characters: [chenzhouCard],
  scenes: [],
  chapters: [
    { slug: 'ep-1', episode: 1, label: '第 1 集', title: '未拆之信', intro: '雾起前的渡口。', href: '/work/lantern-ferry/chapter/ep-1' },
  ],
  storylines: [],
}

const chenzhouProfile = {
  work: lanternWork,
  character: chenzhouCard,
  intro: '沉舟把还没拆开的信攥到发皱，却从不追问收件人是谁。',
  characterTopics: [
    '沉舟为什么总把没拆的信攥到起皱？',
    '他不问收件人，是怕牵连还是另有规矩？',
    '第三条只放在菜单里，不和首屏重复？',
  ],
  appearances: lanternOverview.chapters,
  scene_previews: [],
}

const apothecaryOverview = {
  work: {
    work_id: '88888888-8888-4888-8888-888888888888',
    slug: 'apothecary-diaries-s3-2026',
    title: '药屋少女的呢喃',
    edition_label: 'TV 动画',
    intro: '后宫试毒与推理。',
    cast_title: '主要角色',
    hero_asset_key: null,
    href: '/work/apothecary-diaries-s3-2026',
    revision: 1,
    origin: 'external',
  },
  completed_scope: null,
  reader_intro: null,
  characters: [
    { slug: 'maomao', name: '猫猫', role: '药师', href: '/work/apothecary-diaries-s3-2026/character/maomao' },
  ],
  scenes: [],
  chapters: [
    { slug: 'episode-12', episode: 12, label: '第 12 集', title: '大广间余波', intro: '散席之后。', href: '/work/apothecary-diaries-s3-2026/chapter/episode-12' },
  ],
  storylines: [],
}

const upstream = createHTTPServer((req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname
  if (path === '/api/v1/knowledge/worlds/lantern-ferry') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(lanternOverview))
    return
  }
  if (path === '/api/v1/knowledge/worlds/lantern-ferry/characters/brand-new-courier') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(chenzhouProfile))
    return
  }
  if (path === '/api/v1/knowledge/worlds/apothecary-diaries-s3-2026') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(apothecaryOverview))
    return
  }
  res.writeHead(404).end()
})
await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
process.env.KNOWLEDGE_API_URL = 'http://127.0.0.1:' + upstream.address().port

const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { port: 0, ws: false } })
let browser

try {
  await vite.listen()
  const base = new URL('http://127.0.0.1:' + vite.httpServer.address().port)
  browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {})

  const actor = { id: '12345678-1234-4123-8123-123456789abc', pending: false }

  // === Scenario 1: Brand-new Character Page (390x844 mobile + 1440x900 desktop) ===
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(10000)
    const explorationPosts = []
    let explorationTurns = []
    await page.route('**/*', route => new URL(route.request().url()).origin === base.origin ? route.continue() : route.abort())
    await page.route('**/reader-auth/**', async route => {
      const req = route.request()
      const path = new URL(req.url()).pathname.replace('/reader-auth/', '')
      const json = (v, status = 200) => route.fulfill({ status, json: v })
      if (path === 'state') return json(actor)
      if (path.endsWith('/status')) return json({ episode: 1, status: 'aired', revision: 1, characterAvailable: true, characters: ['brand-new-courier'] })
      if (path === 'exploration/lantern-ferry/sessions') return json({ sessions: [] })
      if (path === 'exploration/lantern-ferry' && req.method() === 'GET') {
        return json({ work: 'lantern-ferry', sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', chapter: '', scene: '', contextKind: 'work', turns: explorationTurns })
      }
      if (path === 'exploration/lantern-ferry' && req.method() === 'POST') {
        const input = req.postDataJSON()
        explorationPosts.push(input)
        explorationTurns = [...explorationTurns, {
          id: input.id,
          question: input.question,
          chapter: '',
          scene: '',
          status: 'completed',
          answer: '他攥紧信封其实是在压住手抖。',
          followUps: ['那封信最后送到谁手里了？'],
          cards: [],
        }]
        return json({
          work: 'lantern-ferry',
          sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          chapter: '',
          scene: '',
          contextKind: 'work',
          turns: explorationTurns,
        })
      }
      return json({})
    })

    await page.goto(new URL('/work/lantern-ferry/character/brand-new-courier', base).href)
    await page.getByRole('heading', { name: '跟 Folio 聊沉舟' }).waitFor()
    await page.getByRole('link', { name: /和沉舟说话/ }).waitFor()

    // First screen shows max 2 dynamic characterTopics (3rd lives only in '+' menu).
    const firstCards = page.locator('.exploration-starter-grid button')
    assert.equal(await firstCards.count(), 2)
    assert.equal(await firstCards.nth(0).textContent(), '沉舟为什么总把没拆的信攥到起皱？')
    assert.equal(await firstCards.nth(1).textContent(), '他不问收件人，是怕牵连还是另有规矩？')

    if (screenshotDir) {
      await page.screenshot({ path: `${screenshotDir}/person_mobile_390.png`, fullPage: false })
    }

    // Clicking first-screen card fills editable draft and NEVER auto-sends.
    const box = page.locator('.exploration textarea')
    await firstCards.nth(0).click()
    assert.equal(await box.inputValue(), '沉舟为什么总把没拆的信攥到起皱？')
    assert.equal(explorationPosts.length, 0)

    // Typing a custom draft protects it against overwriting by clicking another starter.
    await box.fill('我想自己问一句关于灯船的事')
    await firstCards.nth(1).click()
    assert.equal(await box.inputValue(), '我想自己问一句关于灯船的事')
    await page.getByText('已保留你的输入，清空后可换一句。').waitFor()

    // Open composer '+' menu: only the 3rd unshown topic appears (zero duplication with first-screen 2 cards!).
    await box.fill('')
    await page.locator('.chat-plus-btn').click()
    const menuRows = page.locator('.chat-tray-list .chat-tray-row')
    assert.equal(await menuRows.count(), 1)
    assert.match(await menuRows.first().textContent(), /第三条只放在菜单里/)
    await menuRows.first().click()
    assert.equal(await box.inputValue(), '第三条只放在菜单里，不和首屏重复？')
    assert.equal(explorationPosts.length, 0)

    // Manual send works cleanly, and clicking the returned followUp ALSO fills draft without auto-sending!
    await page.getByRole('button', { name: '发送问题' }).click()
    await page.getByText('他攥紧信封其实是在压住手抖。').waitFor()
    assert.equal(explorationPosts.length, 1)
    const followBtn = page.getByRole('button', { name: '那封信最后送到谁手里了？' })
    await followBtn.click()
    assert.equal(await box.inputValue(), '那封信最后送到谁手里了？')
    assert.equal(explorationPosts.length, 1)

    // Check zero horizontal overflow on narrow 320px viewport too.
    await page.setViewportSize({ width: 320, height: 568 })
    const overflow320 = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.ok(overflow320 <= 2, `narrow 320px person page overflowed by ${overflow320}px`)
    if (screenshotDir) {
      await page.screenshot({ path: `${screenshotDir}/person_narrow_320.png`, fullPage: false })
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.screenshot({ path: `${screenshotDir}/person_desktop_1440.png`, fullPage: false })
    }
    await page.close()
  }

  // === Scenario 2: Roleplay Scene (no-companion brand-new character, "怎么接？", reroll, out-of-order discard, quiet mode, poster invite) ===
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(10000)

    const sceneEntry = {
      id: 'dock-letter',
      character: 'brand-new-courier',
      characterName: '沉舟',
      label: '夜渡口',
      prompt: '原提示',
      opening: '他把信攥得起皱，低声说：“我还没敢拆。”',
      readerStarters: ['我坐这儿。你慢慢看。', '信封角都湿了，先擦一下？'],
    }
    const sessions = new Map()
    const speakPayloads = []
    const suggestionRequests = []
    let suggestionDelayMs = 0
    let quietNextReply = false
    let failSuggestions = false

    await page.route('**/*', route => new URL(route.request().url()).origin === base.origin ? route.continue() : route.abort())
    await page.route('**/reader-auth/**', async route => {
      const req = route.request()
      const path = new URL(req.url()).pathname.replace('/reader-auth/', '')
      const json = (v, status = 200) => route.fulfill({ status, json: v })
      if (path === 'state') return json(actor)
      if (path.endsWith('/status')) return json({ title: '未拆之信', episode: 1, status: 'aired', revision: 1, characters: ['brand-new-courier'] })
      if (path === 'roleplay/lantern-ferry/ep-1' && req.method() === 'GET') {
        return json({ title: '未拆之信', episode: 1, status: 'aired', watched: true, revision: 1, entries: [sceneEntry], sessions: [] })
      }
      if (path === 'roleplay/lantern-ferry/ep-1/sessions' && req.method() === 'POST') {
        const input = req.postDataJSON()
        const rec = { id: input.id, scene: sceneEntry.id, revision: 1, entry: sceneEntry, opening: sceneEntry.opening, state: { mode: 'acting', turns: [] }, revisionChanged: false }
        sessions.set(input.id, rec)
        return json(rec)
      }
      if (path.endsWith('/suggestions') && req.method() === 'POST') {
        const input = req.postDataJSON()
        suggestionRequests.push(input)
        if (suggestionDelayMs > 0) await new Promise(r => setTimeout(r, suggestionDelayMs))
        if (failSuggestions) return json({ code: 'suggestions_timeout', error: 'timeout' }, 504)
        const list = input.rerollId
          ? ['好，不碰。那你也小心点。']
          : ['你不拆也没关系。', '真要等雾散了再看？']
        return json({ turnId: input.turnId, rerollId: input.rerollId, suggestions: list })
      }
      if (path.includes('/sessions/') && req.method() === 'POST') {
        const id = path.split('/').at(-1)
        const input = req.postDataJSON()
        const rec = sessions.get(id)
        if (input.action === 'reroll') {
          const last = rec.state.turns.at(-1)
          rec.state.turns[rec.state.turns.length - 1] = {
            ...last,
            answer: '别碰。你手上有伤。',
            mood: 'guarded',
            rerollId: input.id,
          }
          rec.rerollAvailable = false
          return json(rec)
        }
        speakPayloads.push(input)
        rec.state.turns.push({
          id: input.id,
          mode: 'acting',
          text: input.text,
          answer: quietNextReply ? '……' : '你就不想知道里面写着什么？',
          mood: quietNextReply ? 'calm' : 'wavering',
        })
        rec.rerollAvailable = !quietNextReply
        return json(rec)
      }
      return json({})
    })

    // Enter via poster invitation URL (?roleScene=dock-letter&prompt=...)
    await page.goto(new URL('/work/lantern-ferry?chapter=ep-1&roleScene=dock-letter&prompt=' + encodeURIComponent('先别急，雾这么大。'), base).href)
    const composer = page.getByRole('textbox', { name: '想对沉舟说什么？' })
    await composer.waitFor()

    // Poster invitation is first editable starter candidate alongside server readerStarters, NEVER auto-sent!
    const starters = page.locator('.scene-options button')
    assert.equal(await starters.count(), 3)
    assert.equal(await starters.nth(0).textContent(), '先别急，雾这么大。')
    assert.equal(await starters.nth(1).textContent(), '我坐这儿。你慢慢看。')
    assert.equal(await composer.inputValue(), '先别急，雾这么大。')
    assert.equal(speakPayloads.length, 0)
    // Turn 0: no "怎么接？" trigger yet.
    assert.equal(await page.getByRole('button', { name: '怎么接？' }).count(), 0)

    // Pick starter -> fills draft, edit slightly, send -> plain speak WITHOUT recommended: true!
    await starters.nth(1).click()
    assert.equal(await composer.inputValue(), '我坐这儿。你慢慢看。')
    await composer.fill('我坐这儿，你慢慢看。')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('你就不想知道里面写着什么？').waitFor()
    assert.equal(speakPayloads.length, 1)
    assert.equal(speakPayloads[0].recommended, undefined, 'dynamic/edited lines must omit recommended')

    // After turn 1: opening cards collapse, "怎么接？" appears, ZERO auto-calls before user clicks!
    assert.equal(await page.locator('.scene-options').count(), 0)
    assert.equal(suggestionRequests.length, 0)
    const trigger = page.getByRole('button', { name: '怎么接？' })
    await trigger.waitFor()

    // Click "怎么接？" -> fetches once, displays 2 editable "我可以说" chips!
    await trigger.click()
    const chips = page.locator('.scene-next-chip')
    await chips.first().waitFor()
    assert.equal(await chips.count(), 2)
    assert.equal(suggestionRequests.length, 1)

    if (screenshotDir) {
      await page.screenshot({ path: `${screenshotDir}/roleplay_next_mobile_390.png`, fullPage: false })
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.screenshot({ path: `${screenshotDir}/roleplay_next_desktop_1440.png`, fullPage: false })
      await page.setViewportSize({ width: 320, height: 568 })
      const overflow320 = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      assert.ok(overflow320 <= 2, `narrow 320px roleplay page overflowed by ${overflow320}px`)
      await page.screenshot({ path: `${screenshotDir}/roleplay_next_narrow_320.png`, fullPage: false })
      await page.setViewportSize({ width: 390, height: 844 })
    }

    // Clicking chip fills draft without auto-sending; user draft is protected!
    await chips.first().click()
    assert.equal(await composer.inputValue(), '你不拆也没关系。')
    assert.equal(speakPayloads.length, 1)
    await composer.fill('我自己想的一句')
    await chips.nth(1).click()
    assert.equal(await composer.inputValue(), '我自己想的一句')
    await page.getByText('已保留你的输入，清空后可换一句。').waitFor()
    await composer.fill('')

    // Toggle hide & re-open reuses client cache (still 1 server request!).
    await trigger.click()
    assert.equal(await chips.count(), 0)
    await trigger.click()
    assert.equal(await chips.count(), 2)
    assert.equal(suggestionRequests.length, 1)

    // Reroll invalidates old chips and next "怎么接？" sends the new rerollId!
    await page.getByRole('button', { name: '换个回答' }).click()
    await page.getByText('别碰。你手上有伤。').waitFor()
    assert.equal(await chips.count(), 0)
    await trigger.click()
    await page.getByRole('button', { name: '好，不碰。那你也小心点。' }).waitFor()
    assert.equal(suggestionRequests.length, 2)
    assert.ok(Boolean(suggestionRequests[1].rerollId), 'post-reroll suggestion request must include rerollId')

    // Out-of-order delayed response test: send a new turn while a slow suggestion request is in-flight -> stale response discarded!
    await composer.fill('我也没碰。')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('你就不想知道里面写着什么？').first().waitFor()
    suggestionDelayMs = 400
    await trigger.click()
    // Immediately send a quiet turn before the slow suggestion resolves
    quietNextReply = true
    await composer.fill('先别说话，陪我待一会儿。')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('……').waitFor()
    await page.waitForTimeout(500)
    // Quiet reply hides "怎么接？" AND delayed response from previous turn must NOT appear!
    assert.equal(await page.getByRole('button', { name: '怎么接？' }).count(), 0)
    assert.equal(await chips.count(), 0)

    // Timeout failure never breaks normal sending.
    suggestionDelayMs = 0
    quietNextReply = false
    failSuggestions = true
    await composer.fill('雾快散了。')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('你就不想知道里面写着什么？').nth(1).waitFor()
    await page.getByRole('button', { name: '怎么接？' }).click()
    await page.waitForTimeout(100)
    assert.equal(await chips.count(), 0)
    await composer.fill('天亮前能靠岸吗？')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('天亮前能靠岸吗？').waitFor()

    await page.close()
  }

  // === Scenario 3: Companion Chibi tap highlights "怎么接？" without inference, drag never triggers, tap after cache surfaces 1 chip ===
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(10000)
    const sceneEntry = {
      id: 'after-banquet',
      character: 'maomao',
      characterName: '猫猫',
      label: '散席之后',
      prompt: '原提示',
      opening: '她正仔细擦袖口，指尖却还沾着药粉。',
      readerStarters: ['袖子是干净了。手呢？', '刚配完什么药？'],
    }
    const sessions = new Map()
    const suggestionRequests = []
    await page.route('**/*', route => new URL(route.request().url()).origin === base.origin ? route.continue() : route.abort())
    await page.route('**/reader-auth/**', async route => {
      const req = route.request()
      const path = new URL(req.url()).pathname.replace('/reader-auth/', '')
      const json = (v, status = 200) => route.fulfill({ status, json: v })
      if (path === 'state') return json(actor)
      if (path.endsWith('/status')) return json({ title: '大广间余波', episode: 12, status: 'aired', revision: 1, characters: ['maomao'] })
      if (path === 'roleplay/apothecary-diaries-s3-2026/episode-12' && req.method() === 'GET') {
        return json({ title: '大广间余波', episode: 12, status: 'aired', watched: true, revision: 1, entries: [sceneEntry], sessions: [] })
      }
      if (path === 'roleplay/apothecary-diaries-s3-2026/episode-12/sessions' && req.method() === 'POST') {
        const input = req.postDataJSON()
        const rec = { id: input.id, scene: sceneEntry.id, revision: 1, entry: sceneEntry, opening: sceneEntry.opening, state: { mode: 'acting', turns: [] }, revisionChanged: false }
        sessions.set(input.id, rec)
        return json(rec)
      }
      if (path.endsWith('/suggestions') && req.method() === 'POST') {
        const input = req.postDataJSON()
        suggestionRequests.push(input)
        return json({ turnId: input.turnId, suggestions: ['我倒想提醒。你给我插嘴的机会了吗？', '这药粉洗得掉吗？'] })
      }
      if (path.includes('/sessions/') && req.method() === 'POST') {
        const id = path.split('/').at(-1)
        const input = req.postDataJSON()
        const rec = sessions.get(id)
        rec.state.turns.push({
          id: input.id,
          mode: 'acting',
          text: input.text,
          answer: '你就这么看着我擦了半天？',
          mood: 'sharp',
        })
        return json(rec)
      }
      return json({})
    })

    await page.goto(new URL('/work/apothecary-diaries-s3-2026/chapter/episode-12?roleplay=1&companion=1&companionAllow=apothecary-diaries-s3-2026/maomao#episode-roleplay', base).href)
    const composer = page.getByRole('textbox', { name: '想对猫猫说什么？' })
    await composer.waitFor()
    const companionActor = page.locator('.chat-companion-actor')
    await companionActor.waitFor()

    // Send turn 1
    await composer.fill('袖子是干净了。手呢？')
    await page.getByRole('button', { name: '发送' }).click()
    await page.getByText('你就这么看着我擦了半天？').waitFor()
    const trigger = page.getByRole('button', { name: '怎么接？' })
    await trigger.waitFor()

    // 1. Dragging Chibi must NOT call /suggestions and must NOT highlight trigger.
    const box = await companionActor.boundingBox()
    assert.ok(box && box.width > 10)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 5 })
    await page.mouse.up()
    await page.waitForTimeout(100)
    assert.equal(suggestionRequests.length, 0)
    assert.equal(await trigger.getAttribute('data-highlight'), null)

    // 2. Clean tap on Chibi BEFORE cache exists must NOT trigger inference, only highlights "怎么接？"!
    const box2 = await companionActor.boundingBox()
    await page.mouse.click(box2.x + box2.width / 2, box2.y + box2.height / 2)
    await page.waitForTimeout(100)
    assert.equal(suggestionRequests.length, 0, 'tapping Chibi before fetch must NEVER call inference')
    assert.equal(await trigger.getAttribute('data-highlight'), '1')
    assert.equal(await page.locator('.scene-next-chip').count(), 0)

    // 3. Explicit click on "怎么接？" fetches once -> shows 2 chips; click again hides tray; tap Chibi surfaces 1 cached chip with ZERO extra calls!
    await trigger.click()
    await page.locator('.scene-next-chip').first().waitFor()
    assert.equal(await page.locator('.scene-next-chip').count(), 2)
    assert.equal(suggestionRequests.length, 1)

    await trigger.click()
    assert.equal(await page.locator('.scene-next-chip').count(), 0)

    const box3 = await companionActor.boundingBox()
    await page.mouse.click(box3.x + box3.width / 2, box3.y + box3.height / 2)
    await page.locator('.scene-next-chip').first().waitFor()
    assert.equal(await page.locator('.scene-next-chip').count(), 1, 'tapping Chibi when cached should surface 1 suggestion chip')
    assert.equal(suggestionRequests.length, 1, 'tapping Chibi when cached must reuse cache with 0 network calls')

    if (screenshotDir) {
      await page.screenshot({ path: `${screenshotDir}/companion_cached_chip_390.png`, fullPage: false })
    }
    await page.close()
  }

  console.log('[dynamic-suggestions-browser] ALL SCENARIOS PASSED')
} finally {
  await browser?.close()
  await vite.close()
  upstream.close()
}
