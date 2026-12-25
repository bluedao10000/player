import { createServer } from 'node:http'
import { once } from 'node:events'

// Exercise the historical film navigation without requesting a production spoiler.
const path = '/work/look-back-film-2024'
const chapter = { slug: 'full-film', href: path + '/chapter/full-film', intro: '测试章节', title: '蓦然回首 · 全片导读', label: '第 1 集', episode: 1 }
const end = { slug: 'back-at-the-desk', href: path + '/scene/back-at-the-desk', title: '回到画桌', place: '工作室', chapter_slug: chapter.slug }
const work = { slug: 'look-back-film-2024', title: '蓦然回首', href: path, revision: 1, intro: '两个女孩在学年报上画四格漫画。', format: 'film' }
const world = { work, storylines: [{ chapters: [chapter] }], characters: [], scenes: [end] }
const detail = { work, chapter, scene: { ...end, text: '用于验证读者明确打开场景前不会显示的测试正文。' }, scene_cast: [], return_to: { href: chapter.href } }
const prefix = '/api/v1/knowledge/worlds/' + work.slug
const routes = new Map([[prefix, world], [prefix + '/scenes/' + end.slug, detail]])
const fixture = createServer((request, response) => {
  const page = routes.get(new URL(request.url, 'http://localhost').pathname)
  response.writeHead(page ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(page ?? {}))
})
fixture.listen(0, '127.0.0.1')
await once(fixture, 'listening')
try {
  process.env.KNOWLEDGE_API_URL = 'http://127.0.0.1:' + fixture.address().port
  await import('./work-opening-browser.mjs')
} finally {
  fixture.closeAllConnections()
  fixture.close()
}
