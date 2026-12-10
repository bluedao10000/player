import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createMemoryHistory, createRouter } from '@tanstack/react-router'
import { createServer } from 'vite'

const servers = []
const trees = {}
before(async () => {
  for (const name of ['gen.ts', 'localized.gen.ts', 'public.gen.js']) {
    const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
      server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } })
    servers.push(vite)
    trees[name] = (await vite.ssrLoadModule('/src/routeTree.' + name)).routeTree
    await vite.close()
  }
})
after(async () => {
  for (const server of servers) await server.close()
})

function routerFor(tree, path, localeRouting) {
  const router = createRouter({ routeTree: trees[tree], history: createMemoryHistory({ initialEntries: [path] }),
    trailingSlash: 'preserve', context: { localeRouting, view: { locale: 'zh', localized: false } } })
  return router
}

test('legacy Start owns Global English while both localized trees own the full reader', () => {
  const legacy = routerFor('gen.ts', '/en/', false)
  assert.ok(legacy.routesById['/en/'])
  assert.ok(legacy.routesById['/en/$'])
  assert.equal(legacy.routesById['/$locale'], undefined)
  for (const tree of ['localized.gen.ts', 'public.gen.js']) {
    for (const locale of ['en', 'zh', 'ja', 'ko']) for (const [path, id] of [
      ['/', '/$locale/'], ['/me', '/$locale/me'], ['/works', '/$locale/works'],
      ['/anime/tidepost/chapter/night-courier', '/$locale/anime/$work/$kind/$slug'],
      ['/anime/tidepost/scene/dock?session=example&scene=dock', '/$locale/anime/$work/$kind/$slug'],
      ['/anime/tidepost/character/mio', '/$locale/anime/$work/$kind/$slug'],
    ]) {
      const router = routerFor(tree, '/' + locale + path, true)
      assert.equal(router.routesById['/en/'], undefined)
      const matches = router.matchRoutes(router.state.location)
      assert.equal(matches.at(-1).routeId, id)
      assert.equal(matches[1].routeId, '/$locale')
    }
  }
})

test('unknown locale and invalid detail parameters stop before source data', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('invalid match must not load'))
  for (const path of ['/ja/anime/INVALID/chapter/dock', '/ko/anime/tidepost/action/dock', '/xx/', '/en/anime/INVALID/scene/dock', '/zh/anime/tidepost/action/dock']) {
    const router = routerFor('localized.gen.ts', path, true)
    await router.load()
    assert.ok(router.state.matches.some(match => match.error?.isNotFound), path)
  }
  assert.equal(fetch.mock.callCount(), 0)
})
