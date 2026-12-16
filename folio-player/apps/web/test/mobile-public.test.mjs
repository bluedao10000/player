import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

function matches(pattern, value) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  return new RegExp('^' + escaped.replace(/\?/g, '.').replace(/\*/g, '.*') + '$').test(value)
}

function opensApp(components, link) {
  const url = new URL(link)
  const rule = components.find(rule =>
    matches(rule['/'], url.pathname) &&
    (!rule['#'] || matches(rule['#'], url.hash.slice(1))) &&
    Object.entries(rule['?'] ?? {}).every(([key, pattern]) => {
      const values = url.searchParams.getAll(key)
      return values.length && values.every(value => matches(pattern, value))
    }))
  return Boolean(rule && !rule.exclude)
}

test('only episode scene shares and the registered WeChat path open the app', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { appleAppSiteAssociation, associationPaths } = await vite.ssrLoadModule('/src/features/legal/mobile-public.server.ts')
  const { sharedRoleplayHref } = await vite.ssrLoadModule('/src/features/worlds/episode-roleplay-links.ts')
  const origin = 'https://www.folio.example'
  const env = { FOLIO_APPLE_TEAM_ID: 'ABCDE12345', WECHAT_IOS_UNIVERSAL_LINK: origin + '/' }
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  t.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  Object.assign(process.env, env)
  const share = sharedRoleplayHref('example', 'episode-one', 42, 'door', 'sister')
  const path = '/work/example/chapter/episode-one'
  for (const endpoint of associationPaths) {
    const response = appleAppSiteAssociation(new URL(endpoint, origin))
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /^application\/json/)
    const [detail] = (await response.json()).applinks.details
    assert.deepEqual(detail.appIDs, ['ABCDE12345.com.kmszz.starWiki'])
    assert.deepEqual(Object.keys(detail), ['appIDs', 'components'])
    assert.equal(opensApp(detail.components, share), true)
    assert.equal(opensApp(detail.components, origin + '/app/wx-callback'), true)
    for (const url of [
      origin + '/', origin + '/privacy-policy', origin + '/reader-auth/callback/wechat',
      origin + path, origin + path + '?roleplay=1#episode-roleplay',
      share.replace('&roleScene=door', ''), share.replace('&roleCharacter=sister', ''),
      share.replace('latestRevision=42', 'latestRevision='), share.replace('roleplay=1', 'roleplay=0'),
      share.replace('#episode-roleplay', '#prose'), share.replace(path, '/work/example/scene/episode-one'),
      share.replace(path, '/work/example/extra/chapter/episode-one'), share.replace(path, path + '/extra'),
    ]) assert.equal(opensApp(detail.components, url), false, url)
  }
  process.env.WECHAT_IOS_UNIVERSAL_LINK = 'https://wechat.example.invalid/native/'
  const response = appleAppSiteAssociation(new URL('https://wechat.example.invalid/.well-known/apple-app-site-association'))
  const [detail] = (await response.json()).applinks.details
  assert.equal(opensApp(detail.components, 'https://wechat.example.invalid/native/wx-callback'), true)
  assert.equal(opensApp(detail.components, share.replace(origin, 'https://wechat.example.invalid')), false)
  assert.equal(appleAppSiteAssociation(new URL('https://other.example.invalid/.well-known/apple-app-site-association')).status, 404)
})
