import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

test('the production no-script work page includes the published opening and canonical reading links', async t => {
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')
  const world = {
    work: { slug: 'tidepost', title: '潮汐邮局', intro: '邮局的故事', href: '/work/tidepost', origin: 'original' },
    world_setting: '港口与渡船', characters: [], scenes: [], reader_intro: null, completed_scope: null,
    storylines: [{ slug: 'route', title: '夜间邮路', chapters: [{ slug: 'night-courier', label: '手记',
      href: '/story/night-courier', title: '夜班邮差', intro: '门口的信写着 <收件人>。' }] }],
  }
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json(world))
  const url = new URL('https://example.org/work/tidepost')
  const res = await landing(url)
  assert.equal(res.status, 200)
  const html = await res.text()
  assert.match(html, /门口的信写着 &lt;收件人&gt;。/)
  assert.match(html, /href="\/story\/night-courier"/)
  assert.match(html, /id="world-setting"/)
  assert.match(html, /rel="canonical"/)
  assert.doesNotMatch(html, /<textarea|<收件人>/)
  assert.equal(upstream.mock.callCount(), 1)
  upstream.mock.mockImplementation(async () => new Response(null, { status: 404 }))
  assert.equal((await landing(url)).status, 404)
})
