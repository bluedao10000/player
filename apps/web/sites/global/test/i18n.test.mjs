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
    ['ja', 'ja', 'ja_JP', '日本語', true],
    ['ko', 'ko', 'ko_KR', '한국어', true],
  ]
  assert.deepEqual(registry.supportedLocales, rows.map(row => row[0]))
  assert.deepEqual(registry.publishedLocales().map(({ id }) => id), ['en', 'zh', 'ja', 'ko'])
  for (const [id, tag, ogLocale, nativeName, published] of rows) {
    const { ranges, ...meta } = registry.registry[id]
    assert.ok(ranges.length)
    assert.deepEqual(meta, { id, tag, ogLocale, nativeName, published })
    assert.equal(registry.isAppLocale(id), true)
    assert.equal(registry.isPublishedLocale(id), published)
    assert.equal(registry.fromLanguageTag(tag.toUpperCase()), id)
  }
  for (const token of ['constructor', '__proto__', 'ZH', 'zh-CN', '']) assert.equal(registry.isAppLocale(token), false)
  const keys = Object.keys(messages.bundles.en).sort()
  assert.equal(keys.length, 750)
  for (const { id } of registry.publishedLocales()) assert.deepEqual(Object.keys(messages.bundles[id]).sort(), keys, id)
})

test('negotiation respects exact cookies, scripts, q values and wildcard exclusions', () => {
  for (const [cookie, header, expected] of [
    [null, null, 'en'],
    ['folio_locale=zh-CN', 'en', 'zh'],
    ['folio_locale=ZH-cn', 'en', 'zh'],
    ['x=1; folio_locale=zh', 'en', 'zh'],
    ['folio_locale=ja', 'zh-SG', 'ja'],
    ['folio_locale=ko', 'en-GB, zh-CN', 'ko'],
    ['xfolio_locale=zh', 'en', 'en'],
    ['folio_locale=', 'zh', 'zh'],
    ['folio_locale=zh; folio_locale=zh', 'en', 'en'],
    ['folio_locale=%7A%68', 'en', 'en'],
    ['folio_locale =zh', 'en', 'en'],
    [null, 'ja-JP, ko-KR, zh-Hans-TW;q=0.900, en-US;q=0.8', 'ja'],
    [null, 'zh-Hant-CN, zh-TW, zh-HK, zh-MO', 'en'],
    [null, 'zh-SG;q=0.5,en-GB;q=0.5', 'zh'],
    [null, 'zh;q=0.5555, en;q=0.1', 'en'],
    [null, 'en;q=0,*;q=0.5', 'zh'],
    [null, 'zh;q=0.1,*;q=0.8', 'en'],
    [null, '*;q=0.5,zh;q=0.5', 'en'],
    [null, 'en;q=0,zh;q=0,*', 'ja'],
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
  for (const { id } of registry.publishedLocales()) {
    const { t } = messages.messagesFor(id)
    const date = '2026-12-01 17:00 UTC'
    assert.ok(t('paypal.scheduled', { date }).includes(date), id)
    assert.ok(t('paypal.oneTime').length)
    assert.ok(t('billing.paymentsUnavailable').length)
  }
  const now = new Date('2026-12-01T17:00:00Z')
  assert.equal(en.format.date(now, 'Asia/Shanghai'), '12/2/2026')
  assert.equal(en.format.date(now, 'UTC'), '12/1/2026')
  const ja = messages.messagesFor('ja')
  const ko = messages.messagesFor('ko')
  assert.equal(ja.t('labels.chapterScope', { count: 3 }), '全3章について話せます')
  for (const [bundle, label] of [[en, 'Buy Plus'], [zh, '开通 Plus'], [ja, 'Plusを購入'], [ko, 'Plus 구매']]) {
    assert.equal(bundle.t('billing.buy', { plan: 'Plus' }), label)
  }
  assert.equal(ja.t('shelf.itemCount', { count: 2000 }), '本棚に2,000件')
  assert.equal(ko.t('auth.resendIn', { seconds: 12 }), '12초 후 다시 보내기')
  assert.equal(ja.format.currency(1050, 'JPY'), '￥1,050')
  assert.equal(ko.format.currency(1050, 'KRW'), '₩1,050')
  assert.equal(ja.format.date(now, 'Asia/Tokyo'), '2026/12/2')
  assert.equal(ko.format.date(now, 'Asia/Seoul'), '2026. 12. 2.')
  assert.equal(ja.t('exploration.discuss') + '作品名' + ja.t('exploration.discussSuffix'), '「作品名」について話す')
  assert.equal(ko.t('overview.discuss2') + '작품명' + ko.t('exploration.discussSuffix'), '‘작품명’ 이야기하기')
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
    ['/ja/works?', '/zh/works?'], ['/ko/works', '/zh/works'],
  ]) assert.equal(returnPath(raw, view), expected)
  for (const raw of ['/login?returnTo=/works', '/en/account/orders', '//elsewhere/works', 'https://x@a.example/works',
    '/en/a/../works', '/en/%2e/works', '/xx/works', '/reader-auth/state', '/locale/switch', '/works\r']) {
    assert.equal(returnPath(raw, view), '/zh/me')
  }
  assert.equal(returnPath('/story/night-courier#passage-dock'), '/story/night-courier#passage-dock')
})
