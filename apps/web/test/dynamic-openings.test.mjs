import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

let vite, PersonPage, SceneStage
before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  ;({ PersonPage } = await vite.ssrLoadModule('/src/features/worlds/pages.tsx'))
  ;({ SceneStage } = await vite.ssrLoadModule('/src/features/worlds/scene-stage.tsx'))
})
after(() => vite?.close())

test('a brand-new character renders dynamic characterTopics with max 2 first-screen cards and zero hardcoded fallback', () => {
  const base = {
    work: {
      work_id: '00000000-0000-4000-8000-000000000099',
      slug: 'lantern-ferry',
      title: '灯船记',
      edition_label: 'TV 动画',
      intro: '夜渡河面的旧船故事',
      cast_title: '主要角色',
      hero_asset_key: null,
      href: '/work/lantern-ferry',
      revision: 1,
      origin: 'original',
      companion_topics: ['整部作品的大问题，不该冒充角色话题？'],
    },
    character: {
      slug: 'brand-new-courier',
      name: '沉舟',
      role: '寡言的夜渡送信人',
      href: '/work/lantern-ferry/character/brand-new-courier',
    },
    intro: '沉舟总把没拆开的信攥到发皱，却从不主动打听收件人是谁。',
    appearances: [],
    scene_previews: [],
  }

  const withTopics = renderToStaticMarkup(createElement(PersonPage, {
    ...base,
    characterTopics: [
      '沉舟为什么总把没拆的信攥到起皱？',
      '他不问收件人，是真不在意还是怕牵连？',
      '第三条留在菜单里，首屏不重复？',
    ],
  }))
  assert.match(withTopics, /跟 Folio 聊沉舟/)
  assert.match(withTopics, /沉舟为什么总把没拆的信攥到起皱？/)
  assert.match(withTopics, /他不问收件人，是真不在意还是怕牵连？/)
  assert.doesNotMatch(withTopics, /第三条留在菜单里/)
  assert.doesNotMatch(withTopics, /整部作品的大问题|最关键的选择是什么|隐含关系|性格反差或成长变化/)

  const withoutTopics = renderToStaticMarkup(createElement(PersonPage, { ...base }))
  assert.match(withoutTopics, /跟 Folio 聊沉舟/)
  assert.doesNotMatch(withoutTopics, /exploration-starter-grid|最关键的选择是什么|隐含关系|整部作品的大问题/)
})

test('SceneStage renders server readerStarters and hides starter block when evidence is missing', () => {
  const common = {
    work: 'lantern-ferry',
    chapter: 'ep-1',
    storage: 'test-stage',
    character: 'brand-new-courier',
    name: '沉舟',
    label: '渡口等信',
    identity: '这次就做你自己',
    opening: '他把信攥得起皱，低声说：“我还没敢拆。”',
    prompt: '',
    draft: '',
    busy: false,
    pending: { message: '', begin: () => new AbortController().signal, stop: () => {}, finish: () => {} },
    onDraft: () => {},
    started: false,
    header: null,
    canSpeak: true,
    children: () => null,
  }

  const withStarters = renderToStaticMarkup(createElement(SceneStage, {
    ...common,
    readerStarters: ['我坐这儿。你慢慢看。', '要是信里写着坏消息，我就陪你坐到天亮。'],
  }))
  assert.match(withStarters, /class="scene-options"/)
  assert.match(withStarters, /我坐这儿。你慢慢看。/)
  assert.doesNotMatch(withStarters, /我想先听听你的打算|如果我也在场/)

  const empty = renderToStaticMarkup(createElement(SceneStage, { ...common }))
  assert.doesNotMatch(empty, /class="scene-options"|我想先听听你的打算|你为什么会这么问/)
})
