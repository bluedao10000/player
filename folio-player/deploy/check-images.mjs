// Exercise the actual production build against the public, read-only catalogue.
// Before activation only the document and static assets come from the candidate.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { imageBuildConfig, verifySite } from '../apps/web/vite.images.ts'

const { img, media } = imageBuildConfig(process.env)
const base = 'https://www.' + process.env.FOLIO_SITE_DOMAIN
const dir = resolve('apps/web/dist/site')
const preview = process.argv.includes('--preview')
verifySite(dir, { img, media })
const entry = readFileSync(dir + '/index.html', 'utf8').match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
assert(entry)
const browser = await chromium.launch(process.env.CHROME_BIN
  ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 840 }, deviceScaleFactor: 2,
    serviceWorkers: 'block' })
  const errors = new Set()
  page.on('requestfailed', r => {
    if (!fault && r.resourceType() === 'image') console.warn(new URL(r.url()).pathname.slice(0,36),r.failure()?.errorText)
  })
  let fault = ''
  const hits = []
  await page.route('**/*', async route => {
    const req = route.request()
    const { origin, pathname, search } = new URL(req.url())
    if (preview && origin === base) {
      if (req.isNavigationRequest()) return route.fulfill({ path: dir + '/index.html' })
      if (/^\/assets\/[\w.-]+$/.test(pathname)) return route.fulfill({ path: dir + pathname })
    }
    if (req.resourceType() === 'image' && origin !== base && origin !== img && origin !== media) {
      errors.add('Unexpected host ' + origin)
      return route.abort()
    }
    if (fault && (origin === media || origin === img)) {
      const original = origin === img && !search
      hits.push(original ? 'original' : 'variant')
      if (!original || fault === 'all') return route.fulfill({ status: 503 })
    }
    return route.continue()
  })
  page.on('response', r => {
    if (process.env.DEBUG_IMAGES && r.request().resourceType() === 'image') console.log(r.url().slice(0,133),r.status(),r.headers()['content-type'])
    if (!fault && r.request().resourceType() === 'image' && r.status() >= 400)
      errors.add('Image HTTP ' + r.status() + ' on ' + new URL(r.url()).origin)
  })
  const work = '/work/apothecary-diaries-s3-2026'
  const pages = [
    // The server cover can finish before hydration. Check the interactive artwork below.
    ['/', '.folio-agent-cover img[data-artwork-state]'],
    [work, 'main img[data-artwork-state]'],
    ['/characters', '.folio-portrait img[data-artwork-state]'],
    [work + '/chapter/kusuriya-season-3-episode-57-stacking-problems', 'img[data-artwork-state]'],
  ]
  for (const [path, selector] of pages) {
    await page.goto(base + path, { waitUntil: 'domcontentloaded', timeout: 30000 })
    assert(await page.locator('script[src="' + entry + '"]').count(), 'Wrong release at ' + path)
    if (path.includes('/chapter/')) {
      const illustration = page.locator('img[data-artwork-state]').first()
      await illustration.scrollIntoViewIfNeeded({ timeout: 15000 })
    }
    await page.waitForSelector(selector + '[src]', { timeout: 18000 })
    await page.waitForFunction(sel => [...document.querySelectorAll(sel)].some(i =>
      i.currentSrc && i.complete && i.naturalWidth > 0), selector, { timeout: 18000 })
    const images = (await page.evaluate(async () => {
      const loaded = [...document.querySelectorAll('img[data-artwork-state][src]')].filter(i => {
        const r = i.getBoundingClientRect()
        return r.width && r.height && r.top < innerHeight && r.bottom > 0
      })
      return Promise.all(loaded.map(async i => {
        try { await i.decode() } catch {
          if (!i.isConnected) return null
          throw new Error('Decode failure: ' + i.currentSrc.slice(0,150) + ' ' + [i.complete,i.naturalWidth,i.className,i.dataset.artworkState])
        }
        return [new URL(i.currentSrc).origin, i.naturalWidth, i.dataset.artworkState]
      }))
    })).filter(Boolean)
    assert(images.length, 'No visible artwork at ' + path)
    for (const [host, width, state] of images)
      assert([img, media].includes(host) && width > 0 && state === 'primary', JSON.stringify({ path, host, width, state }))
    assert.deepEqual([...errors], [])
    console.log(path, images.length, 'decoded')
  }
  if (preview) {
    for (const mode of ['variant', 'all']) {
      fault = mode
      hits.length = 0
      await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
      const state = mode === 'all' ? 'placeholder' : 'original'
      const cover = page.locator('.folio-agent-cover img[data-artwork-state="' + state + '"]')
      await cover.waitFor({ timeout: 15000 })
      await cover.evaluate(i => i.decode())
      assert(hits.includes('variant') && hits.includes('original'))
      assert.equal(await cover.getAttribute('srcset'), null)
      console.log('fallback', state, 'decoded')
    }
  }
} finally { await browser.close() }
