import { chapterLabel, type ChapterCard, type CharacterCard, type WorldCard, type WorldOverview } from '@anime/shared/knowledge'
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

const starterKinds = [
  { category: '伏笔', icon: 'book', match: /伏笔|暗示|线索|暗线/ },
  { category: '人物', icon: 'people', match: /人物|角色|动机|关系|谁/ },
  { category: '走向', icon: 'compass', match: /走向|后来|后续|接下来|结局/ },
  { category: '同人', icon: 'spark', match: /同人|演绎|对话/ },
] as const

const templates = {
  work: ['这部作品有哪些值得留意的伏笔？', '哪些角色关系牵动了主线？', '故事的转折点在哪里？', '挑一个角色，来段同人对话'],
  chapter: ['这一集埋了哪些伏笔？', '这一集里谁的选择最关键？', '这一集会怎样影响后面的剧情？', '指定一个本集角色，来段同人对话'],
  scene: ['这一幕里有哪些容易错过的线索？', '这一幕里的人物各有什么打算？', '这场戏怎样推动了剧情？', '让这幕里的角色再聊几句吧'],
}

export function starterTopics(kind: ExplorationContextKind, work: Pick<WorldCard, 'companion_topics'>, chapter?: ChapterCard) {
  type Starter = { category: string; icon: typeof starterKinds[number]['icon']; question: string }
  const result: Starter[] = []
  const seen = new Set<string>()
  function add(question: string, metadata: Pick<Starter, 'category' | 'icon'>) {
    const key = questionKey(question)
    if (!key || seen.has(key) || result.length === 4) return
    seen.add(key)
    result.push({ category: metadata.category, icon: metadata.icon, question: question.trim() })
  }
  for (const question of companionTopics(kind, work, chapter)) {
    const match = starterKinds[3].match.test(question) ? starterKinds[3] : starterKinds.find(item => item.match.test(question))
    add(question, match ?? { category: '推荐', icon: 'spark' })
  }
  const missing = starterKinds.filter(item => !result.some(topic => topic.category === item.category))
  for (const item of [...missing, ...starterKinds]) add(templates[kind][starterKinds.indexOf(item)], item)
  return result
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
