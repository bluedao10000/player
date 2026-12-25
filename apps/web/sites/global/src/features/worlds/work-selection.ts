import type { ChapterCard, SceneCard, SceneDetail, WorldCard, WorldOverview } from '@anime/global-shared/knowledge'
import { imageUrl } from '../../lib/images'
import { sameReaderPage } from '../global/paths'
import { mediaIdentity } from '../translations/core'
import { readableChapters } from './work-chat-data'

export type WorkSelection = { chapter?: ChapterCard; scene?: SceneCard }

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
    scene.chapter_slug === chapter.slug && detail.scene.chapter_slug === chapter.slug && detail.chapter.slug === chapter.slug &&
    sameReaderPage(detail.chapter.href, chapter.href) && sameReaderPage(detail.return_to?.href, chapter.href))
}

export function overviewHero(world: WorldOverview, opening = workOpening(world).scene) {
  const reference = world.work.hero_asset_key
  const image = mediaIdentity(imageUrl(reference))
  if (!image) return undefined
  const firstChapter = readableChapters(world)[0]
  if (mediaIdentity(imageUrl(firstChapter?.image)) === image) return reference
  if (!world.scenes.some(scene => scene !== opening && mediaIdentity(imageUrl(scene.image)) === image)) return reference
}

export function distinctArtwork(image: string | undefined, other: string | undefined) {
  return Boolean(image && mediaIdentity(image) !== mediaIdentity(other))
}
