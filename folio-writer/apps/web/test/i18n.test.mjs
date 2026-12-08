import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

let vite, registry, path, messages, returnPath
before(async () => {
  vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  registry = await vite.ssrLoadModule('/src/features/i18n/registry.ts')
  path = await vite.ssrLoadModule('/src/features/global/paths.ts')
  messages = await vite.ssrLoadModule('/src/features/i18n/catalog.ts')
  ;({ returnPath } = await vite.ssrLoadModule('/src/features/reader/return-path.ts'))
})
after(() => vite?.close())

test('reader locale registry, tags and published bundle contract', () => {
  const rows = [
    ['en', 'en', 'en_US', 'English', true],
    ['zh', 'zh-CN', 'zh_CN', '简体中文', true],
    ['ja', 'ja', 'ja_JP', '日本語', false],
    ['ko', 'ko', 'ko_KR', '한국어', false],
  ]
  assert.deepEqual(registry.supportedLocales, rows.map(row => row[0]))
  assert.deepEqual(registry.publishedLocales().map(({ id }) => id), ['en', 'zh'])
  for (const [id, tag, ogLocale, nativeName, published] of rows) {
    const { ranges, ...meta } = registry.registry[id]
    assert.ok(ranges.length)
    assert.deepEqual(meta, { id, tag, ogLocale, nativeName, published })
    assert.equal(registry.isAppLocale(id), true)
    assert.equal(registry.isPublishedLocale(id), published)
    assert.equal(registry.fromLanguageTag(tag.toUpperCase()), id)
    if (!published) assert.equal(messages.bundles[id], null)
  }
  for (const token of ['constructor', '__proto__', 'ZH', 'zh-CN', '']) assert.equal(registry.isAppLocale(token), false)
  assert.deepEqual(Object.keys(messages.bundles.en).sort(), Object.keys(messages.bundles.zh).sort())
})

test('negotiation respects exact cookies, scripts, q values and wildcard exclusions', () => {
  for (const [cookie, header, expected] of [
    [null, null, 'en'],
    ['folio_locale=zh-CN', 'en', 'zh'],
    ['folio_locale=ZH-cn', 'en', 'zh'],
    ['x=1; folio_locale=zh', 'en', 'zh'],
    ['folio_locale=ja', 'zh-SG', 'zh'],
    ['folio_locale=ko', 'en-GB, zh-CN', 'en'],
    ['xfolio_locale=zh', 'en', 'en'],
    ['folio_locale=', 'zh', 'zh'],
    ['folio_locale=zh; folio_locale=zh', 'en', 'en'],
    ['folio_locale=%7A%68', 'en', 'en'],
    ['folio_locale =zh', 'en', 'en'],
    [null, 'ja-JP, ko-KR, zh-Hans-TW;q=0.900, en-US;q=0.8', 'zh'],
    [null, 'zh-Hant-CN, zh-TW, zh-HK, zh-MO', 'en'],
    [null, 'zh-SG;q=0.5,en-GB;q=0.5', 'zh'],
    [null, 'zh;q=0.5555, en;q=0.1', 'en'],
    [null, 'en;q=0,*;q=0.5', 'zh'],
    [null, 'zh;q=0.1,*;q=0.8', 'en'],
    [null, '*;q=0.5,zh;q=0.5', 'en'],
    [null, 'en;q=0,zh;q=0,*', 'en'],
  ]) assert.equal(registry.negotiateLocale(cookie, header), expected, JSON.stringify([cookie, header]))
})

test('messages format named substitutions, plural forms, ISO currency and billing dates', () => {
  const en = messages.messagesFor('en')
  const zh = messages.messagesFor('zh')
  assert.equal(en.t('auth.codeSent', { email: 'reader@example.test' }), 'We sent a code to reader@example.test')
  assert.equal(zh.t('auth.codeSent', { email: 'reader@example.test' }), '验证码已发到 reader@example.test')
  assert.equal(en.t('shelf.itemCount', { count: 1 }), '1 shelf item')
  assert.equal(en.t('shelf.itemCount', { count: 2000 }), '2,000 shelf items')
  assert.equal(zh.t('shelf.itemCount', { count: 2 }), '2 项书架记录')
  assert.match(en.format.currency(10.5, 'CNY'), /CN¥10\.50/)
  assert.match(zh.format.currency(10.5, 'CNY'), /¥10\.50/)
  const now = new Date('2026-12-01T17:00:00Z')
  assert.equal(en.format.date(now, 'Asia/Shanghai'), '12/2/2026')
  assert.equal(en.format.date(now, 'UTC'), '12/1/2026')
})

test('reader identities round-trip through every locale without transforming suffixes', () => {
  const domestic = ['/', '/works', '/characters', '/stories', '/work/tidepost', '/work/tidepost/chapter/night-courier',
    '/work/another/chapter/night-courier', '/character/mio', '/work/tidepost/scene/dock', '/knowledge',
    '/knowledge/00000000-0000-4000-8000-000000000001', '/play/night-courier', '/login', '/me', '/shelf']
  for (const href of domestic) {
    const { page } = path.parseReaderHref(href)
    for (const locale of registry.supportedLocales) {
      const canonical = path.pageHref(page, locale)
      for (const suffix of ['', '?', '?x=%2f&x=+#reading-1', '#passage-dock']) {
        const match = path.parseReaderHref(canonical + suffix)
        assert.deepEqual(match, { page, locale, suffix, alias: false })
        assert.equal(path.displayHref(href + suffix, { locale, localized: true }), canonical + suffix)
      }
    }
  }
  assert.ok(path.sameReaderPage('/story/night-courier', '/en/anime/tidepost/chapter/night-courier#passage-dock'))
  assert.ok(path.sameReaderPage('/zh/character/mio', '/work/tidepost/character/mio'))
  assert.ok(path.sameReaderPage('/en/account', '/me'))
  assert.equal(path.sameReaderPage('/work/another/chapter/night-courier', '/story/night-courier'), false)
  for (const raw of ['/en//works', '//elsewhere/works', '/en/work/../works', '/en/%2e/works', '/en/anime/tidepost/scene/a/b',
    '/zh/anime/UPPER', '/zh/work/tidepost/', '/en\\works', '/en/works\u0000', '/xx/works', '/en/account/orders']) {
    if (raw === '/zh/work/tidepost/') assert.equal(path.parseReaderHref(raw).alias, true)
    else assert.equal(path.parseReaderHref(raw), undefined, raw)
  }
})

test('localized authentication return targets accept only supported reader identities', () => {
  const view = { locale: 'zh', localized: true }
  for (const [raw, expected] of [
    ['/', '/zh/'], ['/en/works?', '/zh/works?'], ['/story/night-courier?x=%2f&x=+#passage-dock', '/zh/anime/tidepost/chapter/night-courier?x=%2f&x=+#passage-dock'],
    ['/knowledge', '/zh/knowledge'], ['/play/night-courier', '/zh/play/night-courier'], ['/en/shelf', '/zh/shelf'],
  ]) assert.equal(returnPath(raw, view), expected)
  for (const raw of ['/login?returnTo=/works', '/en/account/orders', '//elsewhere/works', 'https://x@a.example/works',
    '/en/a/../works', '/en/%2e/works', '/ja/works', '/ko/works', '/reader-auth/state', '/locale/switch', '/works\r']) {
    assert.equal(returnPath(raw, view), '/zh/me')
  }
  assert.equal(returnPath('/story/night-courier#passage-dock'), '/story/night-courier#passage-dock')
})
