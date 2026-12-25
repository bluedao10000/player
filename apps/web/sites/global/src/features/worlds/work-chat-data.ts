import { fieldMeta, sourceValue } from '../translations/provenance'
import { messagesFor } from '../i18n/catalog'
import { chapterFormat } from '../i18n/reader-labels'
import type { PublishedLocale } from '../i18n/registry'
import { chapterLabelDetails, type ChapterCard, type CharacterCard, type SceneCard, type WorldCard, type WorldOverview } from '@anime/global-shared/knowledge'
import type { ExplorationContextKind } from '@anime/global-shared/exploration'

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

const keywords = {
  zh: [/伏笔|暗示|线索|暗线/, /人物|角色|动机|关系|谁/, /走向|后来|后续|结局/, /同人|演绎|对话/],
  en: [/clue|hint|foreshadow/i, /character|relationship|motive|who/i, /plot|next|ending|turning point/i, /roleplay|imagined|fan ?fiction|dialogue/i],
  ja: [/伏線|手掛かり|暗示/, /人物|関係|誰|動機/, /展開|結末|今後/, /二次創作|会話|なりきり/],
  ko: [/복선|단서|암시/, /인물|관계|누구|동기/, /전개|결말|이후/, /팬 창작|대화|역할극/],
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

const dimensions = [
  ['intro', 'Intro', 'book'], ['people', 'People', 'people'], ['plot', 'Plot', 'compass'],
  ['details', 'Details', 'book'], ['setting', 'Setting', 'compass'],
  ['production', 'Production', 'spark'], ['fan', 'Fan', 'spark'],
] as const
type Dimension = typeof dimensions[number]
type Topic = { question: string; person?: CharacterCard }
type TopicGroup = { id: Dimension[0]; label: string; hint: string; icon: Dimension[2]; items: Topic[] }
export const productionTopics = { zh: /声优|配音|导演|编剧|作画|音乐|原著|定档|续作|近期动态|幕后|制作/, en: /voice act|voice cast|direct(?:ed|or)|music|compos|source material|original manga|studio|production|behind the scenes/i, ja: /監督|声優|音楽|原作|制作|作画|脚本|続編/, ko: /감독|성우|더빙|음악|원작|제작|작화|각본|후속/ }

function classify(question: string, people: CharacterCard[], locale: PublishedLocale): Dimension[0] {
  const [clue, person, plot, fan] = keywords[locale]
  if (fan.test(question)) return 'fan'
  if (productionTopics[locale].test(question)) return 'production'
  if (/introduction|beginner|without spoilers|初めて|入門|처음|입문|入门|入坑|主角是谁|讲什么|从哪.*看/i.test(question)) return 'intro'
  if (/细节|detail|細部|디테일/i.test(question) || clue.test(question)) return 'details'
  if (/setting|location|worldbuilding|時代|世界観|시대|세계관|배경|设定|制度|地点|世界观|时代/i.test(question)) return 'setting'
  if (/人物|角色|动机|关系|谁|用意/.test(question) || person.test(question) || people.some(p => question.includes(p.name))) return 'people'
  if (/走向|后来|后续|接下来|结局|转折|主线/.test(question) || plot.test(question)) return 'plot'
  return 'details'
}

export function topicGroups(world: WorldOverview, kind: ExplorationContextKind, chapter?: ChapterCard, scene?: SceneCard,
  { sceneCast = [], fanNames = [], editorialReady = true }: { sceneCast?: CharacterCard[]; fanNames?: string[]; editorialReady?: boolean } = {}, locale: PublishedLocale = 'zh') {
  const { t } = messagesFor(locale)
  function display(value?: string, owner?: unknown, field = 'title') {
    if (!value || locale === 'zh') return value
    const meta = fieldMeta(owner)
    if (meta?.locale === locale && meta.fields['/' + field]?.state === 'reviewed') return value
    return /\p{Script=Han}/u.test(value) ? undefined : value
  }
  const whole = kind === 'work'
  const chapters = whole ? readableChapters(world) : chapter ? [chapter] : []
  const chaptersInScope = new Set(chapters.map(c => c.slug))
  const scenes = kind === 'scene' ? (scene && chaptersInScope.has(scene.chapter_slug) ? [scene] : [])
    : world.scenes.filter(s => chaptersInScope.has(s.chapter_slug))
  const location = scenes.find(s => s.place)
  const place = display(location?.place, location, 'place')
  const mentioned = new Set(whole ? [] : mentionedCharacters(world, chapter?.intro ?? ''))
  const people = world.characters.filter(p => display(p.name, p, 'name')?.trim() && (whole || mentioned.has(p.slug) || sceneCast.some(c => c.slug === p.slug)))
  const fans = people.filter(p => fanNames.includes(p.name))
  const title = display(world.work.title, world.work)
  const focus = whole ? t('workChat.focusWork') : kind === 'chapter' ? t('workChat.focusChapter') : t('workChat.focusScene')
  const episode = chapters[0] && chapterLabelDetails(world.work, chapters[0], chapterFormat(locale)).text
  const storyline = whole ? world.storylines.find(l => l.title && l.chapters.length && l.chapters.every(c => chaptersInScope.has(c.slug))) : undefined
  const line = display(storyline?.title, storyline)
  const sceneTitle = display(scenes[0]?.title, scenes[0])
  const first = people[0], second = people[1]
  const templates: Record<Dimension[0], (string | undefined | false)[]> = {
    intro: [whole && title && t('workChat.introTitle', { title }), t('workChat.introMain', { focus }), t('workChat.introView'), t('workChat.introContext')],
    people: [first && t('workChat.personAbout', { name: first.name }), second && t('workChat.personPair', { other: second.name, name: first.name }), ...people.slice(1, 4).map(p => t('workChat.personMeet', { name: p.name })), t('workChat.personChoice'), t('workChat.personMotive'), t('workChat.personTies')],
    plot: [line && t('workChat.plotLine', { title: line }), kind !== 'scene' && episode && t('workChat.plotEpisode', { title: episode }), sceneTitle && t('workChat.plotScene', { title: sceneTitle }), t('workChat.plotTurn', { focus }), t('workChat.plotCause'), t('workChat.plotOrder')],
    details: [t('workChat.detailClues', { focus }), t('workChat.detailLines'), t('workChat.detailMiss')],
    setting: [place && t('workChat.settingPlace', { place }), t('workChat.settingContext'), t('workChat.settingRules'), t('workChat.settingEra')],
    production: [title && t('workChat.prodDirector', { title }), t('workChat.prodCast'), t('workChat.prodMusic'), t('workChat.prodOriginal')],
    fan: fans[0] ? [t('workChat.fanTalk', { name: fans[0].name }), t('workChat.fanSolo', { name: fans[0].name }), t('workChat.fanMeet', { name: fans[0].name })] : [],
  }
  const setting = place || whole && (world.reader_intro?.setting || world.world_setting)
  const groups: TopicGroup[] = dimensions.filter(([id]) => (id !== 'fan' || fans.length > 0) &&
    (id !== 'setting' || setting) && (id !== 'production' || world.work.origin === 'external')).map(([id, suffix, icon]) => ({ id, label: t(`workChat.dim${suffix}`), hint: t(`workChat.hint${suffix}`), icon, items: [] }))
  const seen = new Set<string>()
  function add(group: TopicGroup, question: string) {
    const key = questionKey(question)
    if (!key || seen.has(key) || group.items.length >= 5) return
    seen.add(key)
    group.items.push({ question, person: group.id === 'people' ? people.find(p => question.includes(p.name)) : undefined })
  }
  // Chapters publish editorial questions for the entire episode. A scene has no scene-specific list.
  const editorial = editorialReady && kind !== 'scene' ? publishedTopics(kind, world.work, chapter, locale) : []
  const episodeNumbers = new Set(chapters.flatMap(c => c.episode ? [
    String(c.episode), new Intl.NumberFormat('zh-CN-u-nu-hans', { useGrouping: false }).format(c.episode),
  ] : []))
  const outsideChapters = whole ? [] : readableChapters(world).filter(c => c.slug !== chapter?.slug)
  const outsideScenes = whole ? [] : world.scenes.filter(s => !chaptersInScope.has(s.chapter_slug))
  for (const q of editorial) {
    if ([...q.normalize('NFKC').matchAll(/(?:第\s*([\d零〇一二三四五六七八九十百千]+)\s*[集话話]|\bep(?:isodes?|\.)?\s*(\d+)\b|(?:제\s*)?(\d+)\s*[화회])/giu)].some(match => !episodeNumbers.has(match[1] ?? match[2] ?? match[3]))) continue
    if (outsideChapters.some(c => c.title && q.includes(c.title)) || outsideScenes.some(s =>
      s.title && q.includes(s.title) || s.place && q.includes(s.place) && !scenes.some(here => here.place === s.place))) continue
    if (!whole && world.characters.some(p => p.name && !people.includes(p) && q.includes(p.name))) continue
    const group = groups.find(g => g.id === classify(q, people, locale))
    if (group && (group.id !== 'fan' || fans.some(p => q.includes(p.name)))) add(group, q.trim())
  }
  for (const group of groups) for (const q of templates[group.id]) if (q) add(group, q)
  return groups
}

export function openingTopics(groups: TopicGroup[]) {
  return groups.filter(g => ['intro', 'people', 'plot', 'details'].includes(g.id)).map(g => ({
    category: g.label, icon: g.icon, question: g.items[0].question,
  }))
}
