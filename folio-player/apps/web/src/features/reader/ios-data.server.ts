import { weeklyUpdates } from '../worlds/weekly-updates'
import { latestUpdates } from '../worlds/latest-updates'
import { chapterReading } from './chapter-reading'
import { imageUrl, nativeImageVariant } from '../../lib/images'
import {catalog,artUrl} from '../post/catalog'
import {
  discoveryCatalog,
  getWorld,
  worldCharacter,
  worldChapter,
  worldScene,
  KnowledgeError,
  type WorldCard,
  type ChapterCard,
  type SceneCard,
  type CharacterCard,
} from '@anime/shared/knowledge'

function displayImage(reference: string | null | undefined, width: number) {
  const original = imageUrl(reference)
  return original && process.env.FOLIO_R2_IMAGES === '1'
    ? nativeImageVariant(original, width)
    : original
}

const work = ({
  slug,
  title,
  edition_label,
  intro,
  hero_asset_key,
  companion_topics,
  href,
}: WorldCard) => ({
  slug,
  title,
  edition: edition_label,
  companionTopics: companion_topics,
  intro,
  image: displayImage(hero_asset_key, 800),
  href,
})
const person = ({ slug, name, role, portrait, href }: CharacterCard, width = 360) => ({
  slug,
  title: name,
  subtitle: role,
  image: displayImage(portrait, width),
  href,
})
const chapter = ({ slug, title, label, intro, image, href, companion_topics }: ChapterCard, width = 360) => ({
  slug,
  title,
  subtitle: label,
  companionTopics: companion_topics,
  intro,
  image: displayImage(image, width),
  href,
})
const scene = ({ slug, title, place, image, href }: SceneCard, width = 360) => ({
  slug,
  title,
  subtitle: place,
  image: displayImage(image, width),
  href,
})

async function read(path: string) {
  if (path === 'v1/weekly-updates') {
    const items = await weeklyUpdates('cn')
    if (!items) throw new KnowledgeError(503)
    return { items }
  }
  if (path === 'v1/discovery') {
    const { items } = await discoveryCatalog()
    return {
      items: items.map((w) => ({
        ...work(w),
        characters: w.characters.map((item) => person(item)),
        chapters: w.chapters.map((item) => chapter(item)),
      })),
    }
  }
  const match =
    /^v1\/works\/([a-z0-9-]+)(?:\/(characters|chapters|scenes)\/([a-z0-9-]+))?$/.exec(
      path,
    )
  if (!match) throw new KnowledgeError(404)
  const [, world, kind, slug] = match
  if (!kind) {
    const w = await getWorld(world)
    return {
      work: work(w.work),
      premise: w.reader_intro?.premise ?? w.work.intro,
      setting: w.world_setting || w.reader_intro?.setting,
      stories: w.storylines.map((s) => ({
        title: s.title,
        chapters: s.chapters.map((item) => chapter(item)),
      })),
      characters: w.characters.map((item) => person(item)),
      scenes: w.scenes.map((item) => scene(item)),
    }
  }
  if (kind === 'characters') {
    const p = await worldCharacter(world, slug)
    return {
      person: person(p.character, 800),
      worldTitle: p.work.title,
      edition: p.work.edition_label,
      intro: p.intro,
      chapters: p.appearances.map((item) => chapter(item)),
      scenes: p.scene_previews.map((item) => scene(item)),
    }
  }
  if (kind === 'scenes') {
    const s = await worldScene(world, slug)
    return {
      scene: scene(s.scene, 800),
      worldTitle: s.work.title,
      edition: s.work.edition_label,
      text: s.scene.text,
      chapter: chapter(s.chapter, 800),
      anchor: s.return_to.href.split('#')[1],
      cast: s.scene_cast.map((item) => person(item)),
    }
  }
  const c = await worldChapter(world, slug)
  const reading = chapterReading(c)
  const blocks = reading.kind === 'research' ? [...reading.paragraphs, ...reading.blocks] : reading.blocks
  const branch = world === 'tidepost' ? catalog.find(story => story.slug === slug) : undefined
  return {
    play: branch && {scene:branch.scene, options:branch.options, replies:branch.replies, image:displayImage(artUrl(branch), 800)},
    worldTitle: c.work.title,
    guide: c.guide,
    edition: c.work.edition_label,
    chapter: chapter(c.chapter, 800),
    blocks: blocks.map(({ key, text, anchors }) => ({ key, text, anchors })),
    illustrations: (c.accepted_art ?? []).map(({ block, image, name }) => ({
      block,
      image: displayImage(image, 1200),
      originalImage: process.env.FOLIO_R2_IMAGES === '1' ? imageUrl(image) : undefined,
      name,
    })),
    scenes: c.scenes.map((item) => scene(item)),
    next: c.next_chapter && chapter(c.next_chapter),
  }
}

export async function iosReaderResponse(path: string, request?: Request) {
  if (path === 'v1/latest-updates') {
    const items = await latestUpdates(request?.signal)
    const headers = new Headers({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' })
    if (!items) return new Response(null, { status: 503, headers })
    const body = JSON.stringify({ items: items.map(item => ({ ...item, image: displayImage(item.image, 800) })) })
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))
    const tag = '"' + Buffer.from(hash).toString('hex') + '"'
    headers.set('ETag', tag)
    headers.set('Cache-Control', 'public, no-cache, must-revalidate')
    const validators = request?.headers.get('If-None-Match')?.split(',').map(value => value.trim().replace(/^W\//, ''))
    if (validators?.some(value => value === '*' || value === tag)) return new Response(null, { status: 304, headers })
    headers.set('Content-Type', 'application/json; charset=utf-8')
    return new Response(request?.method === 'HEAD' ? null : body, { headers })
  }
  try {
    return Response.json(await read(path), {
      headers: {
        'Cache-Control': 'public, max-age=60',
        'X-Robots-Tag': 'noindex',
      },
    })
  } catch (e) {
    return new Response(null, {
      status: e instanceof KnowledgeError && e.status === 404 ? 404 : 503,
    })
  }
}
