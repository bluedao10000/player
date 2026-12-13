import type { ChapterCard, SceneCard, SceneDetail, WorldCard, WorldOverview } from '@anime/shared/knowledge'
import { imageUrl } from '../../lib/images'
import { readableChapters } from './work-chat-data'

export type WorkSelection = { chapter?: ChapterCard; scene?: SceneCard }

export function askHref(work: string, chapter?: ChapterCard | string, scene?: SceneCard | string) {
  const query = new URLSearchParams({ explore: '1' })
  const chapterSlug = typeof chapter === 'string' ? chapter : chapter?.slug
  const sceneSlug = typeof scene === 'string' ? scene : scene?.slug
  if (chapterSlug) query.set('chapter', chapterSlug)
  if (sceneSlug) query.set('scene', sceneSlug)
  if (!chapterSlug && !sceneSlug) query.set('contextKind', 'work')
  return work + '?' + query
}

export function workSelection(world: WorldOverview, search: URLSearchParams): WorkSelection {
  const chapter = readableChapters(world).find(item => item.slug === search.get('chapter'))
  const scene = world.scenes.find(item => item.slug === search.get('scene') && item.chapter_slug === chapter?.slug)
  return { chapter, scene }
}

export function workOpening(world: WorldOverview): WorkSelection {
  const opening = world.opening_scene
  if (opening?.story_order !== 1) return {}
  const matches = world.scenes.filter(scene => scene.slug === opening.slug)
  if (matches.length !== 1) return {}
  const scene = matches[0]
  const chapter = readableChapters(world).find(chapter => chapter.slug === scene.chapter_slug)
  return chapter ? { chapter, scene } : {}
}

export function matchesWorkScene(work: WorldCard, chapter: ChapterCard | undefined, scene: SceneCard | undefined, detail?: SceneDetail) {
  return Boolean(chapter && scene && detail?.work.slug === work.slug && detail.work.work_id === work.work_id &&
    detail.work.revision === work.revision && detail.scene.slug === scene.slug &&
    detail.scene.chapter_slug === chapter.slug && detail.chapter.slug === chapter.slug)
}

export function overviewHero(world: WorldOverview, opening = workOpening(world).scene) {
  const reference = world.work.hero_asset_key
  const image = imageUrl(reference)
  if (!image) return undefined
  const firstChapter = readableChapters(world)[0]
  if (firstChapter?.image && imageUrl(firstChapter.image) === image) return reference
  if (!world.scenes.some(scene => scene !== opening && imageUrl(scene.image) === image)) return reference
}
