import { messagesFor } from '../i18n/catalog'
import { chapterFormat } from '../i18n/reader-labels'
import type { PublishedLocale } from '../i18n/registry'
import { chapterLabelDetails, type ChapterCard, type WorldCard, type WorldOverview } from '@anime/shared/knowledge'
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

export function scopeOf(world: WorldOverview, chapterCount = readableChapters(world).length, locale: PublishedLocale = 'zh') {
  const { t, format } = messagesFor(locale)
  if (world.work.format === 'film' && chapterCount) return t('labels.filmScope')
  const episodes = [...new Set(readableChapters(world).flatMap(chapter =>
    typeof chapter.episode === 'number' && chapter.episode > 0 ? [chapter.episode] : []))].sort((a, b) => a - b)
  if (!episodes.length) return chapterCount ? t('labels.chapterScope', { count: chapterCount }) : ''
  const ranges: string[] = []
  let first = episodes[0], last = first
  for (const episode of episodes.slice(1)) {
    if (episode === last + 1) { last = episode; continue }
    ranges.push(first === last ? format.number(first) : `${format.number(first)}–${format.number(last)}`)
    first = last = episode
  }
  ranges.push(first === last ? format.number(first) : `${format.number(first)}–${format.number(last)}`)
  return t('labels.episodeScope', { ranges })
}

export function companionTopics(kind: ExplorationContextKind, work: { companion_topics?: string[] }, chapter?: ChapterCard, locale: PublishedLocale = 'zh') {
  const topics = (kind === 'work' ? work : chapter)?.companion_topics
  const unique = Array.isArray(topics) ? [...new Set(topics.filter(q => typeof q === 'string' && q.trim()))] : []
  if (locale !== 'en') return unique
  const { t } = messagesFor(locale)
  const English = unique.filter(topic => !/\p{Script=Han}/u.test(topic))
  if (English.length) return English
  return kind === 'work' ? [t('topics.work'), t('topics.character')]
    : [t(kind === 'scene' ? 'topics.scene' : 'topics.chapter'), t('topics.character')]
}

export function companionChapterLabel(work: WorldCard, chapter: ChapterCard, locale: PublishedLocale = 'zh') {
  const { t } = messagesFor(locale)
  const label = chapterLabelDetails(work, chapter, chapterFormat(locale))
  if (label.kind === 'authored' && !label.text && locale === 'en')
    return { prefix: t('labels.discussingThisChapter') }
  return {
    prefix: t('labels.discussingPrefix'),
    label: locale === 'zh' && (work.origin === 'original' || !label.text)
      ? { kind: 'authored' as const, text: chapter.title }
      : label,
  }
}

export function mentionedCharacters(world: WorldOverview, text: string) {
  return world.characters.filter(p => p.name?.trim() && text.includes(p.name) &&
    world.characters.filter(other => other.name === p.name).length === 1).map(p => p.slug)
}


export function storyOpening(world: WorldOverview, chapter = readableChapters(world)[0]) {
  const text = chapter?.intro?.trim() || world.reader_intro?.premise?.trim() || world.work.intro?.trim() || ''
  return { title: chapter?.title || world.work.title, text, characterSlugs: mentionedCharacters(world, text) }
}
