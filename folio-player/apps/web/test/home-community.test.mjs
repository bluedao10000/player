import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

function castHash(name) {
  return 'cast-' + createHash('sha256').update(name).digest('hex').slice(0, 12)
}

test('workRoleplayLinks scopes target characters, verifies SHA-256 cast IDs, and falls back to earlier episodes', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { workRoleplayLinks } = await vite.ssrLoadModule('/src/features/worlds/roleplay-status.ts')
  const maomaoCast = castHash('猫猫')
  const chapters = [
    { slug: 'episode-10', episode: 10 },
    { slug: 'episode-11', episode: 11 },
    { slug: 'episode-12', episode: 12 },
  ]
  const cast = [
    { slug: 'maomao', name: '猫猫' },
    { slug: 'jinshi', name: '壬氏' },
  ]

  // Case 1: latest episode has Maomao via hashed cast- ID
  const seenParams = []
  t.mock.method(globalThis, 'fetch', async target => {
    const url = new URL(target)
    seenParams.push(url.searchParams.get('characters'))
    if (url.pathname.endsWith('/episode-12/status')) {
      return Response.json({ status: 'aired', episode: 12, revision: 9, characters: [maomaoCast, 'jinshi'] })
    }
    return Response.json({ status: 'aired', episode: 11, revision: 5, characters: ['maomao'] })
  })
  const direct = await workRoleplayLinks('apothecary-diaries-s3-2026', chapters, cast, new AbortController().signal, undefined, ['maomao'])
  assert.equal(direct.size, 1)
  assert.equal(direct.get('maomao').episode, 12)
  assert.equal(
    direct.get('maomao').href,
    `/work/apothecary-diaries-s3-2026/chapter/episode-12?roleplay=1&latestRevision=9&roleCharacter=${maomaoCast}#episode-roleplay`,
  )
  assert.ok(seenParams.every(param => param === `maomao,${maomaoCast}`))

  // Case 2: latest episode does NOT have Maomao -> falls back to episode 11
  t.mock.method(globalThis, 'fetch', async target => {
    const url = new URL(target)
    if (url.pathname.endsWith('/episode-12/status')) {
      return Response.json({ status: 'aired', episode: 12, revision: 9, characters: ['jinshi'] })
    }
    if (url.pathname.endsWith('/episode-11/status')) {
      return Response.json({ status: 'aired', episode: 11, revision: 5, characters: ['maomao'] })
    }
    return Response.json({ status: 'aired', episode: 10, revision: 2, characters: [] })
  })
  const fallback = await workRoleplayLinks('apothecary-diaries-s3-2026', chapters, cast, new AbortController().signal, undefined, ['maomao'])
  assert.equal(fallback.get('maomao').episode, 11)
  assert.equal(
    fallback.get('maomao').href,
    '/work/apothecary-diaries-s3-2026/chapter/episode-11?roleplay=1&latestRevision=5&roleCharacter=maomao#episode-roleplay',
  )

  // Case 3: no episode has Maomao -> empty map (caller falls back to character page)
  t.mock.method(globalThis, 'fetch', async () => Response.json({ status: 'aired', episode: 12, revision: 9, characters: [] }))
  const none = await workRoleplayLinks('apothecary-diaries-s3-2026', chapters, cast, new AbortController().signal, undefined, ['maomao'])
  assert.equal(none.size, 0)
})

test('works search unifies character queries like 猫猫 across directory and SSR landing', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { discoverDirectory } = await vite.ssrLoadModule('/src/features/worlds/discover.ts')
  const { DirectoryPage } = await vite.ssrLoadModule('/src/features/worlds/discover-pages.tsx')
  const { landing } = await vite.ssrLoadModule('/src/features/seo/landing.server.ts')

  const catalog = [
    {
      slug: 'apothecary-diaries-s3-2026',
      href: '/work/apothecary-diaries-s3-2026',
      title: '药屋少女的呢喃',
      edition_label: '2026 TV · 第三季',
      hero_asset_key: '/i/' + 'a'.repeat(64),
      intro: '猫猫回到花街，壬氏走进朝堂。',
      origin: 'external',
      chapters: [{ slug: 'episode-12', episode: 12, title: '第 12 集', href: '/work/apothecary-diaries-s3-2026/chapter/episode-12' }],
      characters: [
        { slug: 'maomao', name: '猫猫', role: '回到花街的药师', href: '/work/apothecary-diaries-s3-2026/character/maomao', portrait: '/i/' + 'b'.repeat(64) },
        { slug: 'jinshi', name: '壬氏', role: '朝堂皇弟', href: '/work/apothecary-diaries-s3-2026/character/jinshi' },
      ],
      scene: null,
    },
    {
      slug: 'cowboy-bebop-tv',
      href: '/work/cowboy-bebop-tv',
      title: '星际牛仔',
      edition_label: '1998 · TV 动画',
      hero_asset_key: '/art/bebop/tijuana.webp',
      intro: '登上 Bebop 号。',
      origin: 'external',
      chapters: [],
      characters: [{ slug: 'spike', name: '斯派克', role: '赏金猎人', href: '/work/cowboy-bebop-tv/character/spike' }],
      scene: null,
    },
  ]
  t.mock.method(globalThis, 'fetch', async target => {
    const url = new URL(target)
    if (url.pathname === '/api/v1/knowledge/discovery') return Response.json({ items: catalog })
    return Response.json({ items: [] })
  })

  const page = await discoverDirectory({ data: { kind: 'works', q: '猫猫', work: undefined } })
  assert.equal(page.groups.length, 1)
  assert.equal(page.groups[0].work.slug, 'apothecary-diaries-s3-2026')
  assert.equal(page.groups[0].portraits.length, 1)
  assert.equal(page.groups[0].portraits[0].title, '猫猫')

  const html = renderToStaticMarkup(createElement(DirectoryPage, {
    kind: 'works',
    page,
    search: { q: '猫猫', work: undefined },
  }))
  assert.match(html, /1 部作品 · 1 位角色/)
  assert.match(html, /匹配角色[\s\S]*\/work\/apothecary-diaries-s3-2026\/character\/maomao[\s\S]*猫猫/)
  assert.match(html, /相关作品[\s\S]*药屋少女的呢喃/)
  assert.doesNotMatch(html, /星际牛仔/)

  const ssrRes = await landing(new URL('https://example.org/works?q=%E7%8C%AB%E7%8C%AB'))
  const ssrHtml = await ssrRes.text()
  assert.match(ssrHtml, /href="\/work\/apothecary-diaries-s3-2026\/character\/maomao">猫猫<\/a>/)
  assert.match(ssrHtml, /href="\/work\/apothecary-diaries-s3-2026">药屋少女的呢喃<\/a>/)
  assert.match(ssrHtml, /<nav class="folio-landing-links">/)
})

test('homeFilterState keeps featured tab and search counts aligned and SSR styles isolate nav', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  const { homeFilterState } = await vite.ssrLoadModule('/src/features/worlds/home-discovery.tsx')

  const latest = [
    {
      work: 'space-merc', chapter: 'episode-12', workName: '太空佣兵', episode: 12, status: 'aired',
      airedAt: '2026-12-20T10:00:00Z', availableAt: '2026-12-20T10:00:00Z', revision: 1,
      href: '/work/space-merc/chapter/episode-12', hook: '西罗怎么应对？', image: '/i/' + '1'.repeat(64),
    },
    {
      work: 'apothecary', chapter: 'episode-12', workName: '药屋少女的呢喃', episode: 12, status: 'aired',
      airedAt: '2026-12-19T10:00:00Z', availableAt: '2026-12-19T10:00:00Z', revision: 9,
      href: '/work/apothecary/chapter/episode-12', hook: '猫猫注意到指尖相触会怎么想？', image: '/i/' + '2'.repeat(64),
    },
  ]
  const page = {
    weekly: [],
    latest,
    featuredChapter: undefined,
    featuredRevision: undefined,
    openingChapters: {},
    portraitSources: {},
    latestFetchedAt: Date.now(),
    total: 3,
    featured: [
      { title: '药屋少女的呢喃', href: '/work/apothecary', slug: 'apothecary', edition: '2026', image: '/i/' + '2'.repeat(64), intro: '猫猫回到花街。', chapters: 12, characters: ['猫猫', '壬氏'] },
      { title: '星际牛仔', href: '/work/bebop', slug: 'bebop', edition: '1998', image: '/art/bebop/tijuana.webp', intro: '赏金猎人。', chapters: 26, characters: ['斯派克'] },
    ],
    covers: [],
    portraits: [
      { slug: 'maomao', workSlug: 'apothecary', title: '猫猫', href: '/work/apothecary/character/maomao', subtitle: '药师', image: '/i/' + '3'.repeat(64), work: '药屋少女的呢喃' },
    ],
    scenes: [],
  }

  // Searching 猫猫 in all view deduplicates featured lead so count === visible DOM items
  const allMaomao = homeFilterState(page, { latest }, 'all', '猫猫')
  assert.equal(allMaomao.matchedCharacterCount, 1)
  assert.equal(allMaomao.matchedContentCount, 1)
  assert.equal(allMaomao.showAgent, false)
  assert.equal(allMaomao.visibleRecent.length, 1)
  assert.equal(allMaomao.showFeatureSection, false)

  // Searching 猫猫 in featured view shows ONLY featured 药屋少女的呢喃 + 猫猫
  const featuredMaomao = homeFilterState(page, { latest }, 'featured', '猫猫')
  assert.equal(featuredMaomao.matchedCharacterCount, 1)
  assert.equal(featuredMaomao.matchedContentCount, 1)
  assert.equal(featuredMaomao.showFeatureLead, true)
  assert.equal(featuredMaomao.visibleCompanions.length, 0)
  assert.equal(featuredMaomao.visibleRecent.length, 0)

  // Searching unmatched term in featured view reports 0 and hides all featured cards
  const featuredNone = homeFilterState(page, { latest }, 'featured', '不存在的词')
  assert.equal(featuredNone.totalMatches, 0)
  assert.equal(featuredNone.showFeatureSection, false)
  assert.equal(featuredNone.visibleDockPortraits.length, 0)

  // Verify landing-skeleton.css never uses descendant `nav` rules that pollute .folio-char-dock
  const skeletonCss = readFileSync(fileURLToPath(new URL('../src/features/seo/landing-skeleton.css', import.meta.url)), 'utf8')
  assert.doesNotMatch(skeletonCss, /\.folio-landing-(?:content|home)\s+nav\b/)
})
