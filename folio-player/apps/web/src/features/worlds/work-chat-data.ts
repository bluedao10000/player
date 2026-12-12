import { chapterLabel, type ChapterCard, type CharacterCard, type WorldCard, type SceneCard, type WorldOverview } from '@anime/shared/knowledge'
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


export function mentionCandidates(people: CharacterCard[], query: string) {
  const needle = query.trim().normalize('NFKC').toLocaleLowerCase()
  return people.filter(person => person.name?.trim() && person.name.normalize('NFKC').toLocaleLowerCase().includes(needle))
}

export function prefixMention(draft: string, name: string, people: CharacterCard[]) {
  const existing = people.map(person => '@' + person.name + ' ').sort((a, b) => b.length - a.length)
    .find(prefix => draft.startsWith(prefix))
  return '@' + name + ' ' + (existing ? draft.slice(existing.length) : draft.replace(/^@[^\s@]*\s*/u, ''))
}

export function characterMatches(text: string, people: CharacterCard[], streamingTail = false) {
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
    if (person && !seen.has(name)) matches.push({ start, end: start + name.length, person })
    seen.add(name)
    start += name.length
  }
  return matches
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
  ['intro', '入门', 'book'], ['people', '人物', 'people'], ['plot', '剧情', 'compass'],
  ['details', '伏笔与细节', 'book'], ['setting', '世界观', 'compass'],
  ['production', '幕后', 'spark'], ['fan', '同人', 'spark'],
] as const
type Dimension = typeof dimensions[number]
type Topic = { question: string; person?: CharacterCard }
type TopicGroup = { id: Dimension[0]; label: Dimension[1]; icon: Dimension[2]; items: Topic[] }
export const productionTopics = /声优|配音|导演|编剧|作画|音乐|原著|定档|续作|近期动态|幕后|制作/

function classify(question: string, people: CharacterCard[]): Dimension[0] {
  if (/同人|演绎|对话/.test(question)) return 'fan'
  if (productionTopics.test(question)) return 'production'
  if (/入门|入坑|主角是谁|讲什么|从哪.*看/.test(question)) return 'intro'
  if (/伏笔|暗示|线索|暗线|细节/.test(question)) return 'details'
  if (/设定|制度|地点|世界观|时代/.test(question)) return 'setting'
  if (/人物|角色|动机|关系|谁|用意/.test(question) || people.some(p => question.includes(p.name))) return 'people'
  if (/走向|后来|后续|接下来|结局|转折|主线/.test(question)) return 'plot'
  return 'details'
}

export function topicGroups(world: WorldOverview, kind: ExplorationContextKind, chapter?: ChapterCard, scene?: SceneCard,
  { sceneCast = [], fanNames = [], editorialReady = true }: { sceneCast?: CharacterCard[]; fanNames?: string[]; editorialReady?: boolean } = {}) {
  const whole = kind === 'work'
  const chapters = whole ? readableChapters(world) : chapter ? [chapter] : []
  const chaptersInScope = new Set(chapters.map(c => c.slug))
  const scenes = kind === 'scene' ? (scene && chaptersInScope.has(scene.chapter_slug) ? [scene] : [])
    : world.scenes.filter(s => chaptersInScope.has(s.chapter_slug))
  const place = scenes.find(s => s.place)?.place
  const mentioned = new Set(whole ? [] : mentionedCharacters(world, chapter?.intro ?? ''))
  const people = world.characters.filter(p => p.name?.trim() && (whole || mentioned.has(p.slug) || sceneCast.some(c => c.slug === p.slug)))
  const fans = people.filter(p => fanNames.includes(p.name))
  const title = world.work.title
  const focus = whole ? '这部作品' : kind === 'chapter' ? '这一集' : '这一幕'
  const episode = chapters[0] && chapterLabel(world.work, chapters[0])
  const line = whole && world.storylines.find(l => l.title && l.chapters.length && l.chapters.every(c => chaptersInScope.has(c.slug)))?.title
  const first = people[0], second = people[1]
  const templates: Record<Dimension[0], (string | undefined | false)[]> = {
    intro: [whole && title && `没看过《${title}》，能不剧透地介绍一下吗？`, `${focus}主要讲什么？`, '从谁的视角理解这段故事比较容易？', '第一次看，可以先了解哪些背景？'],
    people: [first && `${first.name}是个怎样的人？`, second && `${second.name}和${first.name}是什么关系？`, ...people.slice(1, 4).map(p => `可以介绍一下${p.name}吗？`), '谁的选择最值得留意？', '怎样从台词理解人物的动机？', '人物之间的关系该怎么梳理？'],
    plot: [line && `“${line}”这条故事线是怎样展开的？`, kind !== 'scene' && episode && `${episode}在主线里起什么作用？`, scenes[0]?.title && `“${scenes[0].title}”这场戏怎样推动剧情？`, `${focus}的关键转折在哪里？`, '有哪些前因后果值得连起来看？', '能按事情发生的顺序梳理一遍吗？'],
    details: [`${focus}有哪些值得留意的伏笔？`, '哪些台词值得回头再听一次？', '第一次看时容易漏掉哪些细节？'],
    setting: [place && `${place}是个怎样的地方？`, '理解这段故事需要知道哪些背景？', '人物的生活受哪些规矩影响？', '故事发生在怎样的时代？'],
    production: [title && `《${title}》的导演是谁？`, '有哪些声优参与了配音？', '这部动画的音乐由谁负责？', '这部作品有原著吗？'],
    fan: fans[0] ? [`和${fans[0].name}来一段同人对话`, `请用${fans[0].name}的口吻写一段同人独白`, `以初次见到${fans[0].name}为题，写一段同人对话`] : [],
  }
  const setting = place || whole && (world.reader_intro?.setting || world.world_setting)
  const groups: TopicGroup[] = dimensions.filter(([id]) => (id !== 'fan' || fans.length > 0) &&
    (id !== 'setting' || setting) && (id !== 'production' || world.work.origin === 'external')).map(([id, label, icon]) => ({ id, label, icon, items: [] }))
  const seen = new Set<string>()
  function add(group: TopicGroup, question: string) {
    const key = questionKey(question)
    if (!key || seen.has(key) || group.items.length >= 5) return
    seen.add(key)
    group.items.push({ question, person: group.id === 'people' ? people.find(p => question.includes(p.name)) : undefined })
  }
  // Chapters publish editorial questions for the entire episode. A scene has no scene-specific list.
  const editorial = editorialReady && kind !== 'scene' ? companionTopics(kind, world.work, chapter) : []
  const episodeNumbers = new Set(chapters.flatMap(c => c.episode ? [
    String(c.episode), new Intl.NumberFormat('zh-CN-u-nu-hans', { useGrouping: false }).format(c.episode),
  ] : []))
  const outsideChapters = whole ? [] : readableChapters(world).filter(c => c.slug !== chapter?.slug)
  const outsideScenes = whole ? [] : world.scenes.filter(s => !chaptersInScope.has(s.chapter_slug))
  for (const q of editorial) {
    if ([...q.normalize('NFKC').matchAll(/第\s*([\d零〇一二三四五六七八九十百千]+)\s*[集话話]/gu)].some(match => !episodeNumbers.has(match[1]))) continue
    if (outsideChapters.some(c => c.title && q.includes(c.title)) || outsideScenes.some(s =>
      s.title && q.includes(s.title) || s.place && q.includes(s.place) && !scenes.some(here => here.place === s.place))) continue
    if (!whole && world.characters.some(p => p.name && !people.includes(p) && q.includes(p.name))) continue
    const group = groups.find(g => g.id === classify(q, people))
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
