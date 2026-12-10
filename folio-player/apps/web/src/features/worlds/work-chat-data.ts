import { chapterLabel, type ChapterCard, type WorldCard, type WorldOverview } from '@anime/shared/knowledge'
import type { ExplorationContextKind } from '@anime/shared/exploration'

export function questionKey(text: string) {
  return text.normalize('NFKC').replace(/[\s，,。！？!?]+/gu, '')
}

// A chapter can appear in several storylines; conflicting identities aren't usable sources.
export function readableChapters(world: WorldOverview) {
  const chapters = new Map<string, ChapterCard | null>()
  for (const chapter of world.chapters ?? world.storylines.flatMap(line => line.chapters)) {
    if (!chapter.slug || !chapter.title?.trim()) continue
    const prior = chapters.get(chapter.slug)
    if (prior === undefined) chapters.set(chapter.slug, chapter)
    else if (prior && (prior.episode !== chapter.episode || prior.title !== chapter.title)) chapters.set(chapter.slug, null)
  }
  // completed_scope describes the illustrated range, not the publication boundary.
  return [...chapters.values()].filter((c): c is ChapterCard => c !== null)
}

export function scopeOf(world: WorldOverview, chapterCount = readableChapters(world).length) {
  if (world.work.format === 'film' && chapterCount) return '全片可聊'
  const episodes = [...new Set(readableChapters(world).flatMap(chapter =>
    typeof chapter.episode === 'number' && chapter.episode > 0 ? [chapter.episode] : []))].sort((a, b) => a - b)
  if (!episodes.length) return chapterCount ? `可聊 ${chapterCount} 篇` : ''
  const ranges: string[] = []
  let first = episodes[0], last = first
  for (const episode of episodes.slice(1)) {
    if (episode === last + 1) { last = episode; continue }
    ranges.push(first === last ? String(first) : `${first}–${last}`)
    first = last = episode
  }
  ranges.push(first === last ? String(first) : `${first}–${last}`)
  return `可聊第 ${ranges.join('、')} 集`
}

export function companionTopics(kind: ExplorationContextKind, work: { companion_topics?: string[] }, chapter?: ChapterCard) {
  const topics = (kind === 'work' ? work : chapter)?.companion_topics
  return Array.isArray(topics) ? [...new Set(topics.filter(q => typeof q === 'string' && q.trim()))] : []
}

export function companionChapterLabel(work: WorldCard, chapter: ChapterCard) {
  return '正在聊' + (work.origin === 'original' ? chapter.title : chapterLabel(work, chapter) || chapter.title)
}

export function mentionedCharacters(world: WorldOverview, text: string) {
  return world.characters.filter(p => p.name?.trim() && text.includes(p.name) &&
    world.characters.filter(other => other.name === p.name).length === 1).map(p => p.slug)
}


export function storyOpening(world: WorldOverview, chapter = readableChapters(world)[0]) {
  const text = chapter?.intro?.trim() || world.reader_intro?.premise?.trim() || world.work.intro?.trim() || ''
  return { title: chapter?.title || world.work.title, text, characterSlugs: mentionedCharacters(world, text) }
}

export type SessionSummaryEntry = {
  id: string
  title: string
  chapter: string
  scene: string
}

export function normalizeSessionTitle(title?: string) {
  const trimmed = (title ?? '').trim()
  return !trimmed || trimmed === '新的探索' ? '新对话' : trimmed
}

export function formatSessionEntries(
  entries: SessionSummaryEntry[],
  world: WorldOverview,
  activeId?: string,
  activeTitle?: string,
) {
  const chapters = new Map(readableChapters(world).map(c => [c.slug, c]))
  const baseLabels = entries.map(item => {
    const normalized = normalizeSessionTitle(item.id === activeId && activeTitle ? activeTitle : item.title)
    const chapter = item.chapter ? chapters.get(item.chapter) : undefined
    const prefix = chapter
      ? (world.work.origin === 'original' ? chapter.title : chapterLabel(world.work, chapter) || chapter.title)
      : ''
    if (prefix && !normalized.startsWith(prefix)) {
      return `${prefix} · ${normalized}`
    }
    return normalized
  })
  const totals = new Map<string, number>()
  for (const label of baseLabels) totals.set(label, (totals.get(label) ?? 0) + 1)
  const seen = new Map<string, number>()
  return entries.map((item, index) => {
    const base = baseLabels[index]
    const total = totals.get(base) ?? 1
    if (total <= 1) return { ...item, displayTitle: base }
    const count = (seen.get(base) ?? 0) + 1
    seen.set(base, count)
    return { ...item, displayTitle: count === 1 ? base : `${base}（${count}）` }
  })
}
