import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

test('chapter selection keeps the native blocks contract', async (t) => {
  const previousR2 = process.env.FOLIO_R2_IMAGES
  delete process.env.FOLIO_R2_IMAGES
  t.after(() => {
    if (previousR2 === undefined) delete process.env.FOLIO_R2_IMAGES
    else process.env.FOLIO_R2_IMAGES = previousR2
  })
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { iosReaderResponse } = await vite.ssrLoadModule('/src/features/reader/ios-data.server.ts')
  const raw = { key: 'raw', text: 'RAW TEXT', anchors: [] }
  const scene = { key: 'scene', text: 'SCENE TEXT', anchors: ['passage-pier', 'old-pier'] }
  const frozen = { key: 'final', text: 'FINAL TEXT', anchors: ['published-anchor'] }
  const research = { paragraphs: [{ text: 'FIRST GUIDE' }, { text: 'SECOND GUIDE' }] }
  const image = 'https://img.folio.example/i/' + 'a'.repeat(64)
  const art = { block: 'final', anchor: 'plate', name: '插画', image }
  const fetch = t.mock.method(globalThis, 'fetch')

  async function read(overrides, slug = 'fixture') {
    const page = {
      work: { slug: 'example-tv', title: '作品', href: '/work/example-tv' },
      chapter: { slug, title: '章节', href: '/work/example-tv/chapter/' + slug },
      blocks: [raw, scene], scenes: [{ slug: 'pier', title: '码头' }], attribution: [], ...overrides,
    }
    fetch.mock.mockImplementation(() => Response.json(page))
    const response = await iosReaderResponse('v1/works/example-tv/chapters/' + slug)
    assert.equal(response.status, 200)
    return { native: await response.json() }
  }

  const characterTopics = ['他为什么要等到天亮？']
  fetch.mock.mockImplementation(() => Response.json({
    work: { title: '灯塔', edition_label: '剧集' }, character: { slug: 'keeper', name: '守灯人' },
    characterTopics, appearances: [{ slug: 'evening', episode: 2 }], scene_previews: [],
  }))
  const profile = await iosReaderResponse('v1/works/example-tv/characters/keeper')
  assert.equal(profile.headers.get('cache-control'), 'no-store')
  const nativeProfile = await profile.json()
  assert.deepEqual(nativeProfile.characterTopics, characterTopics)
  assert.equal(nativeProfile.chapters[0].episode, 2)

  const original = await read({ reader_passages: [frozen], research }, 'one')
  assert.deepEqual(original.native.blocks, [frozen])

  const sceneArt = { ...art, block: scene.key }
  const base = await read({ accepted_art: [sceneArt] })
  assert.deepEqual(base.native.blocks, [raw, scene])
  assert.deepEqual(base.native.illustrations, [{ block: scene.key, image, name: art.name }])

  const guide = await read({ reader_passages: null, research, accepted_art: [sceneArt] })
  assert.deepEqual(guide.native.illustrations, base.native.illustrations)
  assert.deepEqual(guide.native.blocks, [
    { key: 'research-1', text: 'FIRST GUIDE', anchors: [] },
    { key: 'research-2', text: 'SECOND GUIDE', anchors: [] }, scene,
  ])

  const empty = await read({ reader_passages: [], research })
  assert.deepEqual(empty.native.blocks, [])

  const published = await read({ reader_passages: [frozen], research, accepted_art: [art] })
  assert.deepEqual(published.native.blocks, [frozen])
  assert.deepEqual(published.native.illustrations, [{ block: frozen.key, image, name: art.name }])

  process.env.FOLIO_R2_IMAGES = '1'
  const sized = await read({ reader_passages: [frozen], accepted_art: [art] })
  assert.deepEqual(sized.native.illustrations, [{
    block: frozen.key, image: image + '?format=webp&w=1200', originalImage: image, name: art.name,
  }])
})
