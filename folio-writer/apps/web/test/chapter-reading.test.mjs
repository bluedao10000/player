import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

// Find the paragraph by its visible fixture text, then check its own attributes.
function paragraph(html, text, id, block) {
  const match = [...html.matchAll(/<p\b([^>]*)>([^<]*)<\/p>/g)].find(([, , body]) => body === text)
  assert.ok(match, `missing paragraph: ${text}`)
  assert.ok(match[1].includes(`id="${id}"`) && match[1].includes(`data-block="${block}"`), match[0])
  return match.index
}

test('chapter selection preserves H5 reading markup and anchors', async (t) => {
  const previousR2 = process.env.FOLIO_R2_IMAGES
  delete process.env.FOLIO_R2_IMAGES
  t.after(() => {
    if (previousR2 === undefined) delete process.env.FOLIO_R2_IMAGES
    else process.env.FOLIO_R2_IMAGES = previousR2
  })
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  t.after(() => vite.close())
  const { Reader } = await vite.ssrLoadModule('/src/features/post/editorial.tsx')
  const raw = { key: 'raw', text: 'RAW TEXT', anchors: [] }
  const scene = { key: 'scene', text: 'SCENE TEXT', anchors: ['passage-pier', 'old-pier'] }
  const frozen = { key: 'final', text: 'FINAL TEXT', anchors: ['published-anchor'] }
  const research = { paragraphs: [{ text: 'FIRST GUIDE' }, { text: 'SECOND GUIDE' }] }
  const image = 'https://img.folio.example/i/' + 'a'.repeat(64)
  const art = { block: 'final', anchor: 'plate', name: '插画', image }

  function read(overrides, slug = 'fixture') {
    const page = {
      work: { slug: 'tidepost', title: '作品', href: '/work/tidepost' },
      chapter: { slug, title: '章节', href: '/story/' + slug },
      blocks: [raw, scene], scenes: [{ slug: 'pier', title: '码头' }], attribution: [], ...overrides,
    }
    const html = renderToStaticMarkup(createElement(Reader, { page }))
    return { html }
  }

  const original = read({ reader_passages: [frozen], research }, 'night-courier')
  assert.match(original.html, /RAW TEXT/)
  assert.doesNotMatch(original.html, /FINAL TEXT|FIRST GUIDE/)

  // Historical responses can omit both selection fields.
  const sceneArt = { ...art, block: scene.key }
  const base = read({ accepted_art: [sceneArt] })
  paragraph(base.html, raw.text, 'reading-raw', raw.key)
  assert.match(base.html, /id="old-pier"/)
  paragraph(base.html, scene.text, scene.anchors[0], scene.key)
  assert.doesNotMatch(base.html, /illustration-plate/)

  const guide = read({ reader_passages: null, research, accepted_art: [sceneArt] })
  const guideSection = guide.html.match(/<section class="episode-guide"[^>]*>(.*?)<\/section>/s)?.[1] ?? ''
  assert.ok(paragraph(guideSection, 'FIRST GUIDE', 'reading-research-1', 1) < paragraph(guideSection, 'SECOND GUIDE', 'reading-research-2', 2))
  const aside = guide.html.match(/<aside class="scene-passage">(.*?)<\/aside>/s)?.[1] ?? ''
  assert.match(aside, /<small>码头<\/small>/)
  assert.match(aside, /id="old-pier"/)
  paragraph(aside, scene.text, scene.anchors[0], scene.key)
  assert.doesNotMatch(guide.html, /RAW TEXT|illustration-plate/)

  const empty = read({ reader_passages: [], research })
  assert.doesNotMatch(empty.html, /RAW TEXT|SCENE TEXT|FIRST GUIDE|episode-guide/)

  const published = read({ reader_passages: [frozen], research, accepted_art: [art] })
  paragraph(published.html, frozen.text, frozen.anchors[0], frozen.key)
  assert.doesNotMatch(published.html, /RAW TEXT|SCENE TEXT|FIRST GUIDE/)
  const plate = published.html.match(/<figure[^>]*id="illustration-plate"[^>]*>(.*?)<\/figure>/s)?.[1] ?? ''
  assert.match(plate, /<img\b[^>]*loading="lazy"/)
  assert.doesNotMatch(plate, /\bsrc(?:set)?=/i)

  process.env.FOLIO_R2_IMAGES = '1'
  const sized = read({ reader_passages: [frozen], accepted_art: [art] })
  assert.doesNotMatch(sized.html, /<figure[^>]*id="illustration-plate"[^>]*>\s*<img[^>]*\bsrcset=/i)
})
