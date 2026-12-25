import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

test('static work pages show only the opening scene illustration and keep later scenes reachable', async t => {
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
  const path = '/work/sample'
  const first = { slug: 'one', episode: 1, title: '开场', intro: '第一次相遇', href: path + '/chapter/one' }
  const pic = '/i/' + '1'.repeat(64), later = '/i/' + '2'.repeat(64)
  const world = {
    work: { title: '样板', edition_label: 'TV 版', intro: '相遇的故事', origin: 'external', href: path },
    opening_scene: { slug: 'meeting', story_order: 1 },
    characters: [], storylines: [{ chapters: [first, { slug: 'two', episode: 2, title: '归程' }] }], completed_scope: { first: 1, last: 2 },
    scenes: [
      { slug: 'ending', chapter_slug: 'two', title: '归程', place: '港口', image: later, href: path + '/scene/ending' },
      { slug: 'meeting', chapter_slug: 'one', title: '相遇', place: '车站', image: pic, image_caption: '车站入口', image_credit: 'AI 场景插画', href: path + '/scene/meeting' },
    ],
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json(world))
  const render = async () => (await landing(new URL('https://example.org' + path))).text()
  const html = await render()
  assert.ok(html.includes(pic) && !html.includes(later))
  assert.match(html, /<figcaption><span lang="zh-CN" data-source-text="">车站入口 · AI 场景插画<\/span><\/figcaption>/)
  assert.match(html, /<details><summary>更多场景<\/summary>.*\/scene\/ending/)
  assert.match(html, /可聊第 1–2 集/)
  assert.match(html, /chapter\/one">开始阅读/)
  world.storylines[0].chapters = [first]
  world.completed_scope.last = 1
  assert.match(await render(), /可聊第 1 集/)
  world.scenes = []
  world.storylines = []
  world.completed_scope = null
  assert.doesNotMatch(await render(), /开始阅读|可聊第|开场场景|更多场景/)
})
