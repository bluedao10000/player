import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

let vite, ui

before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  ui = await vite.ssrLoadModule('/src/components/index.ts')
})

after(() => vite?.close())

test('atoms render accessible semantic markup with design variants', () => {
  const button = renderToStaticMarkup(createElement(ui.Button, { variant: 'accent', size: 'sm' }, '允许剧透重答'))
  assert.match(button, /class="ui-btn"/)
  assert.match(button, /data-variant="accent"/)
  assert.match(button, /data-size="sm"/)

  const chip = renderToStaticMarkup(createElement(ui.Chip, { tone: 'green', pill: true }, '可聊第 1–8 集'))
  assert.match(chip, /class="ui-chip"/)
  assert.match(chip, /data-tone="green"/)
  assert.match(chip, /data-pill="true"/)

  const entity = renderToStaticMarkup(createElement(ui.EntityChip, { monogram: '防', tone: 'amber' }, '第 1 集'))
  assert.match(entity, /class="ui-entity-chip"/)
  assert.match(entity, /class="ui-entity-monogram"/)

  const loader = renderToStaticMarkup(createElement(ui.PixelLoader, { size: 'md' }))
  assert.equal((loader.match(/class="ui-pixel-cell"/g) ?? []).length, 9)

  const shimmer = renderToStaticMarkup(createElement(ui.ShimmerText, null, '正在查阅角色资料…'))
  assert.match(shimmer, /class="ui-shimmer"/)

  const meter = renderToStaticMarkup(createElement(ui.SignalMeter, { bars: 2, tone: 'amber' }))
  assert.equal((meter.match(/data-on="true"/g) ?? []).length, 2)
  assert.equal((meter.match(/data-on="false"/g) ?? []).length, 1)

  const segmented = renderToStaticMarkup(createElement(ui.SegmentedControl, {
    options: [{ value: 'a', label: '按剧情' }, { value: 'b', label: '聊角色' }],
    value: 'b',
    onChange: () => {},
    ariaLabel: '话题分类',
  }))
  assert.match(segmented, /role="tablist"/)
  assert.match(segmented, /aria-selected="true"[^>]*>聊角色</)

  const copy = renderToStaticMarkup(createElement(ui.CopyButton, { text: '测试文本', label: '复制回答' }))
  assert.match(copy, /class="ui-copy-btn"/)
  assert.match(copy, /aria-label="复制回答"/)
})

test('primitives render GlideMenu, Collapsible, ThinkingTrace, ActionCard, AnswerActionBar, and TopicDock cleanly under SSR', () => {
  const menu = renderToStaticMarkup(createElement(ui.GlideMenu, null,
    createElement('button', { type: 'button', 'data-menu-row': '' }, '第一项'),
  ))
  assert.match(menu, /class="ui-glide-menu"/)
  assert.match(menu, /class="ui-glide-highlight"/)

  const collapsible = renderToStaticMarkup(createElement(ui.Collapsible, { open: true }, '展开内容'))
  assert.match(collapsible, /class="ui-collapsible" data-open="true"/)

  const trace = renderToStaticMarkup(createElement(ui.ThinkingTrace, {
    running: true,
    liveLabel: '正在查阅角色资料…',
    runningTag: '思路与查证',
    summaryParts: ['思路与查证', '1 步'],
    steps: [{ key: 1, title: '查阅角色资料', detail: '找到 2 条可供核对的资料', kind: 'local', active: true }],
    webLinks: [{ id: 'w1', title: '公开百科', href: 'https://example.org/entry', host: 'example.org' }],
    notes: [{ key: 'cited', text: '回答引用了 2 处依据。', tone: 'cited' }],
  }))
  assert.match(trace, /class="ui-trace" data-running="true"/)
  assert.match(trace, /class="ui-pixel-loader"/)
  assert.match(trace, /class="ui-shimmer"/)
  assert.match(trace, /class="ui-chip"/)
  assert.match(trace, /example\.org/)

  const card = renderToStaticMarkup(createElement(ui.ActionCard, {
    title: '要放开防剧透保护并重新回答吗？',
    body: '说明文案',
    statusLabel: '防剧透保护中',
    statusBars: 2,
    statusTone: 'amber',
    primaryLabel: '允许剧透重答',
    onPrimary: () => {},
    alternatives: [{ id: 'edit', label: '换个问法', hint: '修改当前问题再发', onSelect: () => {} }],
  }))
  assert.match(card, /class="ui-action-card"/)
  assert.match(card, /允许剧透重答/)
  assert.match(card, /其他方式/)

  const bar = renderToStaticMarkup(createElement(ui.AnswerActionBar, {
    copyText: '回答正文',
    sources: [{ id: 'c1', badge: '角色', title: '照井有栖', excerpt: '学生会会计', href: '/work/demo/character/alice' }],
  }))
  assert.match(bar, /class="ui-answer-foot"/)
  assert.match(bar, /class="ui-copy-btn"/)
  assert.match(bar, /对应剧情 · 1/)
  assert.match(bar, /class="ui-glide-menu ui-sources-box"/)

  const dock = renderToStaticMarkup(createElement(ui.TopicDock, {
    groups: [
      { id: 'story', title: '按剧情', items: [{ id: 'q1', label: '这集最精彩的地方在哪？', payload: 'q1' }] },
      { id: 'cast', title: '聊角色', items: [{ id: 'q2', label: '她有什么反差感？', payload: 'q2' }] },
    ],
    open: true,
    onOpenChange: () => {},
    onSelect: () => {},
  }))
  assert.match(dock, /class="ui-topic-dock"/)
  assert.match(dock, /class="ui-topic-popover"/)
  assert.match(dock, /class="ui-segmented"/)
  assert.match(dock, /这集最精彩的地方在哪？/)
})

test('reader controls have localized accessible names and action labels', async () => {
  const { ReaderProvider } = await vite.ssrLoadModule('/src/features/i18n/provider.tsx')
  const { localizedChrome } = await import('./chrome-assertion.mjs')
  const node = createElement(ui.CopyButton, { text: '原文' })
  for (const [locale, label] of [['en', 'Copy content'], ['zh', '复制内容'], ['ja', '内容をコピー'], ['ko', '내용 복사']]) {
    const html = renderToStaticMarkup(createElement(ReaderProvider, { view: { locale, localized: true } }, node))
    assert.ok(localizedChrome(html, locale).includes(label))
    assert.ok(html.includes('aria-label="' + label + '"'))
  }
})

test('verified originals inherit the language of the nearest source wrapper', async () => {
  const { ReaderProvider } = await vite.ssrLoadModule('/src/features/i18n/provider.tsx')
  const { FieldText, SourceText } = await vite.ssrLoadModule('/src/features/global/reader-view.tsx')
  for (const [locale, outerLang, text] of [['ja', 'en', '原典の箇所'], ['en', 'ja', 'Original passage']]) {
    const view = { locale, localized: true }
    const owner = { _i18n: { fields: { '/locator': { state: 'original', lang: locale } } } }
    const field = createElement(FieldText, { owner, field: 'locator' }, text)
    const render = node => renderToStaticMarkup(createElement(ReaderProvider, { view }, node))
    assert.equal(render(field), text)
    assert.equal(render(createElement(SourceText, { lang: outerLang }, field)),
      `<span lang="${outerLang}" data-source-text=""><span lang="${locale}" data-source-text="">${text}</span></span>`)
  }
})
