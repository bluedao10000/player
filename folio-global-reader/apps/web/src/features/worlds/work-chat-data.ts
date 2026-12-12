import { fieldMeta, sourceValue } from '../translations/provenance'
import { messagesFor } from '../i18n/catalog'
import { chapterFormat } from '../i18n/reader-labels'
import type { PublishedLocale } from '../i18n/registry'
import { chapterLabelDetails, type ChapterCard, type CharacterCard, type WorldCard, type WorldOverview } from '@anime/shared/knowledge'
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

function publishedTopics(kind: ExplorationContextKind, work: { companion_topics?: string[] }, chapter?: ChapterCard, locale: PublishedLocale = 'zh') {
  const owner = kind === 'work' ? work : chapter
  const topics = owner?.companion_topics
  const metadata = fieldMeta(owner)
  return Array.isArray(topics) ? [...new Set(topics.filter((topic, index) => {
    if (typeof topic !== 'string' || !topic.trim()) return false
    if (locale === 'zh') return true
    if (metadata?.locale === locale)
      return metadata.fields['/companion_topics/' + index]?.state === 'reviewed'
    return locale === 'en' && !metadata && !/\p{Script=Han}/u.test(topic)
  }))] : []
}

export function companionTopics(kind: ExplorationContextKind, work: { companion_topics?: string[] }, chapter?: ChapterCard, locale: PublishedLocale = 'zh') {
  const unique = publishedTopics(kind, work, chapter, locale)
  if (locale === 'zh' || unique.length) return unique
  const { t } = messagesFor(locale)
  return kind === 'work' ? [t('topics.work'), t('topics.character')]
    : [t(kind === 'scene' ? 'topics.scene' : 'topics.chapter'), t('topics.character')]
}

const categories = ['clue', 'person', 'plot', 'fan'] as const
const icons = ['book', 'people', 'compass', 'spark'] as const
const suffixes = ['Clue', 'Person', 'Plot', 'Fan'] as const
const keywords = {
  zh: [/伏笔|暗示|线索|暗线/, /人物|角色|动机|关系|谁/, /走向|后来|后续|结局/, /同人|演绎|对话/],
  en: [/clue|hint|foreshadow/i, /character|relationship|motive|who/i, /plot|next|ending|turning point/i, /roleplay|imagined|fan ?fiction|dialogue/i],
  ja: [/伏線|手掛かり|暗示/, /人物|関係|誰|動機/, /展開|結末|今後/, /二次創作|会話|なりきり/],
  ko: [/복선|단서|암시/, /인물|관계|누구|동기/, /전개|결말|이후/, /팬 창작|대화|역할극/],
}

export function starterTopics(kind: ExplorationContextKind, work: Pick<WorldCard, 'companion_topics'>, chapter?: ChapterCard, locale: PublishedLocale = 'zh') {
  const { t } = messagesFor(locale)
  const result: { category: string; icon: typeof icons[number]; question: string }[] = []
  const seen = new Set<string>()
  const used = new Set<number>()
  function add(question: string, index: number) {
    const key = questionKey(question)
    if (!key || seen.has(key) || result.length === 4) return
    seen.add(key)
    used.add(index)
    result.push({ category: index < 0 ? t('workChat.recommended') : t(`workChat.${categories[index]}`),
      icon: icons[index] ?? 'spark', question: question.trim() })
  }
  for (const question of publishedTopics(kind, work, chapter, locale)) {
    const patterns = keywords[locale]
    add(question, patterns[3].test(question) ? 3 : patterns.findIndex(pattern => pattern.test(question)))
  }
  const indices = [0, 1, 2, 3]
  for (const i of [...indices.filter(index => !used.has(index)), ...indices]) add(t(`workChat.${kind}${suffixes[i]}`), i)
  return result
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


export function mentionCandidates(people: CharacterCard[], query: string) {
  const needle = query.trim().normalize('NFKC').toLocaleLowerCase()
  return people.filter(person => person.name?.trim() && person.name.normalize('NFKC').toLocaleLowerCase().includes(needle))
}

export function prefixMention(draft: string, name: string, people: CharacterCard[]) {
  const existing = people.map(person => '@' + person.name + ' ').sort((a, b) => b.length - a.length)
    .find(prefix => draft.startsWith(prefix))
  return '@' + name + ' ' + (existing ? draft.slice(existing.length) : draft.replace(/^@[^\s@]*\s*/u, ''))
}

export function characterMatches(text: string, people: CharacterCard[], streamingTail = false, locale: PublishedLocale = 'zh') {
  const names = new Map<string, CharacterCard | null>()
  for (const person of people) {
    if (!person.name || Array.from(person.name).length < 2) continue
    names.set(person.name, names.has(person.name) ? null : person)
  }
  const ordered = [...names.keys()].sort((a, b) => b.length - a.length)
  const matches: { start: number; end: number; person: CharacterCard }[] = []
  const seen = new Set<string>()
  for (let start = 0; start < text.length;) {
    const citation = text[start] === '[' && /^\[\d+\]/u.exec(text.slice(start))
    if (citation) { start += citation[0].length; continue }
    const name = ordered.find(name => text.startsWith(name, start))
    if (!name) { start++; continue }
    // A chunk ending in a short name may still grow into a different character.
    if (streamingTail && ordered.some(longer => longer.length > text.length - start && longer.startsWith(text.slice(start)))) break
    const person = names.get(name)
    const word = /[\p{L}\p{M}\p{N}_]/u
    const english = locale === 'en' && /\p{Script=Latin}/u.test(name)
    const boundary = !english || (!word.test(text[start - 1] ?? '') && !word.test(text[start + name.length] ?? '') &&
      !(streamingTail && start + name.length === text.length))
    if (person && boundary && !seen.has(name)) matches.push({ start, end: start + name.length, person })
    if (boundary) seen.add(name)
    start += name.length
  }
  return matches
}

export function storyOpening(world: WorldOverview, chapter = readableChapters(world)[0]) {
  const text = chapter?.intro?.trim() || world.reader_intro?.premise?.trim() || world.work.intro?.trim() || ''
  return { title: chapter?.title || world.work.title, text, characterSlugs: mentionedCharacters(world, text) }
}

export function chatCast(people: CharacterCard[], scene: CharacterCard[], chapterNames: string[]) {
  const bySlug = new Map(people.map(person => [person.slug, person]))
  const result = new Map<string, CharacterCard>()
  for (const person of [...scene, ...chapterNames.flatMap(slug => bySlug.get(slug) ?? []), ...people]) {
    if (!result.has(person.slug)) result.set(person.slug, { ...person, portrait: person.portrait || bySlug.get(person.slug)?.portrait })
    if (result.size === 8) break
  }
  return [...result.values()]
}
