import type { ChapterCard, SceneCard, SceneDetail, WorldCard, WorldOverview } from '@anime/shared/knowledge'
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
  return Boolean(chapter && scene && detail?.work.slug === work.slug && detail.work.revision === work.revision &&
    detail.scene.slug === scene.slug && detail.chapter.slug === chapter.slug)
}
