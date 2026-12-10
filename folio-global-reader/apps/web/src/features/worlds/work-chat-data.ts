import { fieldMeta, sourceValue } from '../translations/provenance'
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
  const owner = kind === 'work' ? work : chapter
  const topics = owner?.companion_topics
  const metadata = fieldMeta(owner)
  const unique = Array.isArray(topics) ? [...new Set(topics.filter((topic, index) => {
    if (typeof topic !== 'string' || !topic.trim()) return false
    if (locale === 'zh') return true
    if (metadata?.locale === locale)
      return metadata.fields['/companion_topics/' + index]?.state === 'reviewed'
    return locale === 'en' && !metadata && !/\p{Script=Han}/u.test(topic)
  }))] : []
  if (locale === 'zh' || unique.length) return unique
  const { t } = messagesFor(locale)
  return kind === 'work' ? [t('topics.work'), t('topics.character')]
    : [t(kind === 'scene' ? 'topics.scene' : 'topics.chapter'), t('topics.character')]
}

export function companionChapterLabel(work: WorldCard, chapter: ChapterCard, locale: PublishedLocale = 'zh') {
  const { t } = messagesFor(locale)
  const label = chapterLabelDetails(work, chapter, chapterFormat(locale))
  if (label.kind === 'authored' && !label.text && locale !== 'zh')
    return { prefix: t('labels.discussingThisChapter') }
  return {
    prefix: t('labels.discussingPrefix'),
    label: locale === 'zh' && (work.origin === 'original' || !label.text)
      ? { kind: 'authored' as const, text: chapter.title }
      : label,
  }
}

export function mentionedCharacters(world: WorldOverview, text: string) {
  const names = (person: WorldOverview['characters'][number]) => [...new Set([person.name, sourceValue(person, 'name', person.name)])]
  return world.characters.filter(person => names(person).some(name => name?.trim() && text.includes(name) &&
    world.characters.filter(other => names(other).includes(name)).length === 1)).map(person => person.slug)
}


export function storyOpening(world: WorldOverview, chapter = readableChapters(world)[0]) {
  const text = chapter?.intro?.trim() || world.reader_intro?.premise?.trim() || world.work.intro?.trim() || ''
  return { title: chapter?.title || world.work.title, text, characterSlugs: mentionedCharacters(world, text) }
}
