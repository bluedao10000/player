import assert from 'node:assert/strict'
import { createServer as httpServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { assertMobileSwitcher, readerLocales } from './chrome-assertion.mjs'

const canonical = 'https://reader.example'
const paths = ['/', '/works', '/work/tidepost', '/story/night-courier', '/work/tidepost/chapter/night-courier']
const { chromium } = await import(process.env.FOLIO_BROWSER_PLAYWRIGHT ?? 'playwright')
let upstreamOrigin, vite, browser, brokenSitemap
let sitemapRequests = 0
const content = httpServer((request, response) => {
  if (request.url === '/sitemap.xml') {
    sitemapRequests++
    assert.equal(request.headers.host, new URL(upstreamOrigin).host)
    response.writeHead(brokenSitemap ? 500 : 200, { 'Content-Type': 'application/xml' })
    response.end('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      paths.map(path => `<url><loc>${upstreamOrigin}${path}</loc></url>`).join('') + '</urlset>')
  } else if (request.url.endsWith('/discovery')) {
    response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"items":[]}')
  } else {
    response.writeHead(404).end()
  }
})

try {
  await new Promise((resolve, reject) => content.once('error', reject).listen(0, resolve))
  upstreamOrigin = 'http://127.0.0.1:' + content.address().port
  Object.assign(process.env, {
    FOLIO_GLOBAL_PUBLIC_ONLY: 'false',
    FOLIO_GLOBAL_READER: 'false',
    FOLIO_LOCALE_ROUTING: 'true',
    GLOBAL_CONTENT_API_URL: upstreamOrigin,
    KNOWLEDGE_API_URL: 'http://localhost:' + content.address().port,
    SITE_URL: canonical,
    VITE_FOLIO_SITE_ORIGIN: canonical,
  })
  vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: { port: 0, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  await vite.listen()
  const origin = 'http://127.0.0.1:' + vite.httpServer.address().port
  const get = (path, method = 'GET') => fetch(origin + path, { method, redirect: 'manual' })
  const index = await get('/sitemap.xml')
  assert.equal(index.status, 200)
  const indexXml = await index.text()
  assert.match(indexXml, /<sitemapindex/)
  assert.deepEqual([...indexXml.matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1]), [canonical + '/zh/sitemap.xml'])
  const china = await get('/zh/sitemap.xml')
  assert.equal(china.status, 200)
  assert.deepEqual([...(await china.text()).matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1]),
    ['/zh/', '/zh/works', '/zh/anime/tidepost', '/zh/anime/tidepost/chapter/night-courier'].map(path => canonical + path))
  for (const locale of ['en', 'ja', 'ko']) {
    const sitemap = await get('/' + locale + '/sitemap.xml')
    assert.equal(sitemap.status, 200)
    const xml = await sitemap.text()
    assert.match(xml, /<urlset/)
    assert.doesNotMatch(xml, /<loc>/)
  }
  assert.equal((await get('/zh/sitemap.xml', 'POST')).status, 405)
  assert.equal(sitemapRequests, 5)
  const head = await get('/zh/sitemap.xml', 'HEAD')
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('Content-Type'), china.headers.get('Content-Type'))
  assert.equal(await head.text(), '')
  brokenSitemap = true
  for (const path of ['/sitemap.xml', '/zh/sitemap.xml', '/en/sitemap.xml', '/ja/sitemap.xml', '/ko/sitemap.xml']) {
    const unavailable = await get(path)
    assert.equal(unavailable.status, 503, path)
    assert.equal(unavailable.headers.get('Retry-After'), '60')
    assert.equal(unavailable.headers.get('Cache-Control'), 'no-store')
    await unavailable.text()
  }

  browser = await chromium.launch({
    executablePath: process.env.FOLIO_BROWSER_CHROME ?? '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
  for (const [from, to, query] of [
    ['en', 'zh', '?x=%2f&x=+'], ['zh', 'ja', '?'], ['ja', 'ko', '?x=%2f&x=%2F&x=+'], ['ko', 'en', '?'],
  ]) {
    const next = `/${from}/me${query}`
    const navigation = await page.goto(origin + next + '#account')
    assert.equal(navigation.status(), 200)
    const form = page.locator('header.mast form.reader-languages')
    await assertMobileSwitcher(form, from)
    assert.equal(await form.getAttribute('action'), null)
    assert.equal(await form.locator('[name=next]').getAttribute('value'), next)
    const posted = page.waitForResponse(response => response.request().method() === 'POST')
    await form.locator(`[name=to][value=${to}]`).click()
    const switched = await posted
    assert.equal(switched.status(), 303)
    assert.equal(switched.headers().location, `/${to}/me${query}`)
    await page.waitForURL(origin + `/${to}/me${query}#account`)
    assert.equal(await page.locator('html').getAttribute('lang'), readerLocales[to].tag)
  }
  await context.close()
  console.log('Localized Start passed sitemap policy and four native raw-query switches in mobile Chrome.')
} finally {
  await browser?.close()
  await vite?.close()
  await new Promise(resolve => content.close(resolve))
}
