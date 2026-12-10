const assert = require('node:assert/strict')
const { chromium } = require('playwright')

async function check() {
  const port = Number(process.argv[2])
  const browser = await chromium.launch({
    channel: process.env.CHROME_CHANNEL,
    args: [
      '--no-proxy-server',
      `--host-resolver-rules=MAP www.folio.example 127.0.0.1:${port}, MAP img.folio.example 127.0.0.1:${port}`,
    ],
  })
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, ignoreHTTPSErrors: true })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const routes = []
    page.on('request', request => {
      if (request.resourceType() === 'image' && /^https?:/.test(request.url())) routes.push(request.url())
    })
    const site = 'https://www.folio.example'
    const loading = await browser.newPage({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true })
    const discoveryRequests = []
    loading.on('request', request => {
      if (new URL(request.url()).pathname === '/api/v1/knowledge/discovery') discoveryRequests.push(request.url())
    })
    let releaseScripts
    const scriptsReady = new Promise(resolve => { releaseScripts = resolve })
    await loading.route('**/assets/*.js', async route => {
      await scriptsReady
      await route.continue()
    })
    try {
      await loading.goto(site, { waitUntil: 'commit' })
      await loading.getByRole('status', { name: '页面加载中' }).waitFor({ state: 'visible' })
      assert.equal(await loading.locator('.folio-landing-content').isVisible(), false)
      releaseScripts()
      await loading.locator('.folio-lead h1').waitFor({ state: 'visible' })
      assert.equal(await loading.locator('.folio-loading').count(), 0)
      assert.deepEqual(discoveryRequests, [])
    } finally {
      releaseScripts()
      await loading.close()
    }
    const noScript = await browser.newPage({ javaScriptEnabled: false, ignoreHTTPSErrors: true })
    await noScript.goto(site)
    assert.equal(await noScript.locator('.folio-loading').isVisible(), false)
    assert.equal(await noScript.locator('.folio-landing-content h1').isVisible(), true)
    await noScript.close()
    console.log('PASS first-paint skeleton, delayed app handoff and no-script fallback')
    const checkImages = async (viewport, widths) => {
      const responses = new Map()
      viewport.on('response', response => {
        if (response.request().resourceType() === 'image') responses.set(response.url(), response)
      })
      await viewport.goto(site)
      const lead = viewport.locator('.folio-lead img').first()
      await lead.evaluate(img => img.decode())
      const offscreen = viewport.locator('.folio-scenes img').last()
      assert.ok(await offscreen.evaluate(img => img.getBoundingClientRect().top > innerHeight))
      assert.equal(await offscreen.getAttribute('src'), null)
      assert.equal(await offscreen.evaluate(img => img.closest('picture')?.querySelector('source')?.getAttribute('srcset')), null)
      const selectors = [
        '.folio-lead img', '.folio-companions img', '.folio-cover img',
        '.folio-portrait img', '.folio-thumb picture img', '.folio-scenes img',
      ]
      for (const [i, selector] of selectors.entries()) {
        const image = viewport.locator(selector).first()
        await image.scrollIntoViewIfNeeded()
        await viewport.waitForFunction(s => document.querySelector(s)?.naturalWidth > 0, selector, { timeout: 5000 })
          .catch(async () => {
            const url = await image.evaluate(img => img.currentSrc)
            const response = responses.get(url)
            assert.fail(`${selector} did not load: ${url} (${response?.status() ?? 'no response'})`)
          })
        await image.evaluate(img => img.decode())
        const src = new URL(await image.evaluate(img => img.currentSrc))
        assert.equal(src.origin, 'https://img.folio.example')
        assert.equal(src.search, `?format=webp&w=${widths[i]}`, selector)
        assert.equal(responses.get(src.href)?.status(), 200)
        assert.equal(responses.get(src.href).headers()['content-type'], 'image/webp')
        if (i === 0) assert.equal(await image.getAttribute('fetchpriority'), 'high')
        if (i > 1) assert.equal(await image.getAttribute('loading'), 'lazy')
      }
      const preSized = viewport.locator('.folio-thumb > img')
      assert.equal(await preSized.count(), 1)
      await preSized.scrollIntoViewIfNeeded()
      await viewport.waitForFunction(() => document.querySelector('.folio-thumb > img')?.naturalWidth > 0)
      await preSized.evaluate(img => img.decode())
      assert.match(await preSized.getAttribute('src'), /\?format=webp&w=320$/)
      assert.equal(await preSized.evaluate(img => img.currentSrc), await preSized.getAttribute('src'))
    }
    await checkImages(page, [800, 360, 360, 360, 240, 800])
    const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true })
    await checkImages(desktop, [1280, 480, 240, 240, 240, 640])
    await desktop.close()
    const coldVariant = url => url.hostname === 'img.folio.example' && url.search === '?format=webp&w=360'
    await page.route(coldVariant, route => route.fulfill({ status: 503 }))
    await page.reload()
    const fallback = page.locator('.folio-companions a > img').first()
    await fallback.evaluate(img => img.decode())
    assert.equal(new URL(await fallback.evaluate(img => img.currentSrc)).search, '')
    await page.unroute(coldVariant)
    console.log('PASS responsive home images at 390px/2x and 1440px/1x, pre-sized URLs and 503 fallback')
    const chapter = site + '/story/night-courier#passage-unstamped-letter'
    await page.goto(chapter)
    const anchor = page.locator('#passage-unstamped-letter')
    await anchor.waitFor()
    assert.equal(await anchor.textContent(), '测试章节正文')
    await page.waitForFunction(() => document.querySelector('.reading-cover img')?.naturalWidth > 0)
    assert.equal(await page.locator('link[rel="canonical"]').count(), 1)
    assert.equal(await page.locator('link[rel="canonical"]').getAttribute('href'), chapter.split('#')[0])
    assert.equal(await page.locator('script[type="application/ld+json"]').count(), 1)
    await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0)
    const paint = await page.evaluate(() => ({
      ttfb: Math.round(performance.getEntriesByType('navigation')[0].responseStart),
      fcp: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0),
      width: document.documentElement.scrollWidth,
    }))
    assert.equal(paint.width, 390)
    console.log('Chapter on isolated 390px browser', paint)
    await page.goto(site + '/work/tidepost/scene/unstamped-letter')
    await page.getByRole('link', { name: '回到章节 · 夜班信使' }).click()
    assert.equal(page.url(), chapter)
    await anchor.waitFor()
    await page.waitForFunction(() => {
      const top = document.querySelector('#passage-unstamped-letter')?.getBoundingClientRect().top
      return window.scrollY > 0 && top >= 0 && top < window.innerHeight
    })
    await page.route('**/reader-auth/state', route => route.fulfill({ json: null }))
    await page.goto(site + '/work/tidepost/chapter/legacy#passage-pier')
    assert.equal(await page.locator('aside #passage-pier').textContent(), '码头的场景')
    assert.equal(await page.locator('#reading-research-1[data-block="1"]').textContent(), '旧版导读正文')
    assert.equal(await page.locator('aside #old-pier').count(), 1)
    const saveButtons = page.locator('#chapter-body button.save')
    assert.equal(await saveButtons.count(), 2)
    await saveButtons.last().click()
    await page.waitForFunction(() => document.querySelectorAll('#chapter-body button.save[aria-pressed="true"]').length === 2)
    await saveButtons.first().click()
    await page.waitForFunction(() => document.querySelectorAll('#chapter-body button.save[aria-pressed="false"]').length === 2)
    assert.ok(routes.length > 0 && routes.every(url => url.startsWith('https://img.folio.example/i/')), routes.join('\n'))
    assert.deepEqual(errors, [])
    console.log('PASS 390px chapter deep link, image loading and scene return anchor')
  } finally {
    await browser.close()
  }
}

check().catch(error => {
  console.error(error)
  process.exitCode = 1
})
