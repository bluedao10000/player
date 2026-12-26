import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { chooseBaidu } from '../src/features/analytics/baidu.ts'

test('Baidu only counts public path changes on the main site', t => {
  const startBaidu = new Function(readFileSync(new URL('../src/features/analytics/baidu-head.js', import.meta.url), 'utf8'))
  const values = new Map()
  const scripts = []
  let reloads = 0
  const location = { origin: 'https://story2u.xyz', pathname: '/', search: '?token=private', reload: () => reloads++ }
  const storage = { removeItem: k => values.delete(k), getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v) }
  const doc = { createElement: () => ({ remove() {} }), getElementsByTagName: () => [{ parentNode: { insertBefore: s => scripts.push(s) } }] }
  for (const [key,value] of Object.entries({ window: Object.assign(new EventTarget(), { location }), document: doc, sessionStorage: storage, localStorage: storage })) {
    const old = Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{ configurable:true,value })
    t.after(() => old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key])
  }
  assert.equal(startBaidu(), undefined)
  assert.equal(scripts.length,0)
  location.origin = 'https://www.codeiy.com'
  values.set('folio.analytics.consent','off')
  values.set('folio.analytics.anonymous','old-id')
  values.set('folio.analytics.session','old-session')
  startBaidu()
  const sync = window.folioBaiduSync
  startBaidu()
  assert.equal(window.folioBaiduSync, sync)
  assert.equal(values.has('folio.analytics.anonymous'),false)
  assert.equal(values.has('folio.analytics.session'),false)
  assert.equal(values.get('folio.baidu.enabled'),'0')
  assert.match(doc.cookie, /^folio_pack_off=1; .*Max-Age=31536000/)
  assert.equal(scripts.length,0)
  location.pathname = "/login"
  assert.equal(chooseBaidu(true), true)
  assert.match(doc.cookie, /Max-Age=0$/)
  for (const path of ['/login','/me','/shelf','/','/','/work/abc/chapter/episode-11']) {
    location.pathname = path
    sync()
  }
  assert.equal(scripts.length,1)
  assert.equal(scripts[0].src,'https://hm.baidu.com/hm.js?8582b305618ceffc5e58f340e97c4e91')
  assert.deepEqual(window._hmt,[['_setAutoPageview',false],['_trackPageview','/'],['_trackPageview','/work/abc/chapter/episode-11']])
  location.search = '?utm_source=weibo&utm_medium=share&utm_campaign=show-12&prompt=private&session=secret&utm_content=hidden'
  sync()
  assert.deepEqual(window._hmt.at(-1), ['_trackPageview','/work/abc/chapter/episode-11?utm_source=weibo&utm_medium=share&utm_campaign=show-12'])
  location.search = '?utm_source=a&utm_source=b&utm_medium=private%20text&utm_campaign=60000000-0000-4000-a000-000000000001'
  sync()
  assert.deepEqual(window._hmt.at(-1), ['_trackPageview','/work/abc/chapter/episode-11'])
  assert.equal(chooseBaidu(false),true)
  assert.equal(reloads,1)
})
