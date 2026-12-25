import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'

test('overseas home selects a published work only during the configured window', async t => {
  const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => server.close())
  const { featuredWork, homeSchedule } = await server.ssrLoadModule('/src/features/worlds/featured.ts')
  const { arrangeDiscoverHome } = await server.ssrLoadModule('/src/features/worlds/discover.ts')
  const { weeklyRows, weeklyChapterHref } = await server.ssrLoadModule('/src/features/worlds/weekly-updates.ts')
  const until = '2026-12-23T13:04:42Z', end = Date.parse(until)
  const works = ['regular', 'serial'].map(slug => ({
    slug, title: 'Localized ' + slug, edition_label: '2026', chapters: [], characters: [], href: '/work/' + slug,
  }))
  const pin = featuredWork(works, 'missing, ../bad serial', until, end - 1)
  assert.equal(pin, 'serial')
  assert.equal(featuredWork(works, 'serial', until, end), undefined)
  assert.equal(featuredWork(works, 'serial', 'invalid', end), undefined)
  assert.equal(featuredWork(works.slice(0, 1), 'serial', until, end - 1), undefined)
  assert.equal(arrangeDiscoverHome(works, 'en', pin).featured[0].title, 'Localized serial')
  assert.equal(arrangeDiscoverHome(works, 'ja', '').featured[0].slug, 'regular')
  const updates = Array.from({ length: 37 }, (_, i) => ({
    work: i < 34 ? 'regular' : 'serial', chapter: 'chapter-' + i, status: i === 36 ? 'scheduled' : 'aired',
    workName: '原文', episode: i,
  }))
  const { weekly, episode } = homeSchedule(works, updates, pin)
  assert.equal(episode.episode, 35)
  assert.equal(weekly[0].workName, 'Localized serial')
  assert.equal(weeklyRows(weekly).length, 24)
  assert.equal(weeklyRows(weekly, new Set(['regular']), undefined, weekly.length).length, 37)
  assert.equal(weeklyChapterHref(episode, 'ko'), '/ko/anime/serial/chapter/chapter-35?roleplay=1#episode-roleplay')
  assert.equal(homeSchedule(works, updates.slice(-1), pin).episode, undefined)
  assert.equal(homeSchedule(works, null, pin).weekly, null)
  assert.equal(updates[0].workName, '原文')
})
