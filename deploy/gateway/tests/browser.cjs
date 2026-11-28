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
    const checkLead = async (viewport, width) => {
      const response = viewport.waitForResponse(r =>
        r.url().startsWith('https://img.folio.example/i/') && r.url().endsWith(`?format=webp&w=${width}`),
      )
      await viewport.goto(site)
      const image = await response
      assert.equal(image.status(), 200)
      assert.equal(image.headers()['content-type'], 'image/webp')
      await viewport.waitForFunction(() => document.querySelector('.folio-lead img')?.naturalWidth > 0)
      const lead = viewport.locator('.folio-lead img')
      assert.equal(await lead.evaluate(img => img.currentSrc), image.url())
      assert.equal(await lead.getAttribute('fetchpriority'), 'high')
    }
    await checkLead(page, 800)
    const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true })
    await checkLead(desktop, 1280)
    await desktop.close()
    console.log('PASS home lead selects and decodes WebP at 390px/2x and 1440px/1x')
    const chapter = site + '/story/night-courier#passage-unstamped-letter'
    await page.goto(chapter)
    const anchor = page.locator('#passage-unstamped-letter')
    await anchor.waitFor()
    assert.equal(await anchor.textContent(), '测试章节正文')
    await page.waitForFunction(() => document.querySelector('.reading-cover img')?.naturalWidth > 0)
    await page.goto(site + '/work/tidepost/scene/unstamped-letter')
    await page.getByRole('link', { name: '回到章节 · 夜班信使' }).click()
    assert.equal(page.url(), chapter)
    await anchor.waitFor()
    await page.waitForFunction(() => {
      const top = document.querySelector('#passage-unstamped-letter')?.getBoundingClientRect().top
      return window.scrollY > 0 && top >= 0 && top < window.innerHeight
    })
    await page.goto(site + '/work/tidepost/chapter/legacy#passage-pier')
    assert.equal(await page.locator('aside #passage-pier').textContent(), '码头的场景')
    assert.equal(await page.locator('#reading-research-1[data-block="1"]').textContent(), '旧版导读正文')
    assert.equal(await page.locator('aside #old-pier').count(), 1)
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
