import { chapterLabel } from '@anime/shared/knowledge'
import type { ChapterCard, CharacterCard, SceneCard, WorldOverview } from '@anime/shared/knowledge'
import type { ExplorationPosition } from '@anime/shared/exploration'
import { naruto, type StoryTopic } from './work-chat-naruto'

export type StoryGuide = {
  opening: { title: string; text: string; question: string | null; characterSlugs: string[] }
  groups: { title: string; questions: string[] }[]
  positions: Map<string, ExplorationPosition>
}

export type GuideTopic = { question: string } & (
  | { kind: 'story'; story: StoryTopic }
  | { kind: 'chapter'; chapter: ChapterCard }
  | { kind: 'character'; person: CharacterCard }
  | { kind: 'scene'; scene: SceneCard; chapter: ChapterCard }
  | { kind: 'info'; title: string; text: string }
)
type Group = { title: string; topics: GuideTopic[] }

export function questionKey(text: string) {
  return text.normalize('NFKC').replace(/[\s，,。！？!?]+/gu, '')
}

// A chapter can appear in several storylines; conflicting identities aren't usable sources.
export function readableChapters(world: WorldOverview) {
  const chapters = new Map<string, ChapterCard | null>()
  for (const line of world.storylines) for (const chapter of line.chapters) {
    if (!chapter.slug || !chapter.title?.trim()) continue
    const prior = chapters.get(chapter.slug)
    if (prior === undefined) chapters.set(chapter.slug, chapter)
    else if (prior && (prior.episode !== chapter.episode || prior.title !== chapter.title)) chapters.set(chapter.slug, null)
  }
  // completed_scope describes the illustrated range, not the publication boundary.
  return [...chapters.values()].filter((c): c is ChapterCard => c !== null)
}

export function scopeOf(world: WorldOverview, chapterCount = readableChapters(world).length) {
  const scope = world.completed_scope
  if (world.work.format === 'film' && (scope || chapterCount)) return '全片可聊'
  if (!scope) return chapterCount ? `可聊 ${chapterCount} 篇` : ''
  const episodes = scope.first === scope.last ? scope.first : `${scope.first}–${scope.last}`
  return `可聊第 ${episodes} 集`
}

export function mentionedCharacters(world: WorldOverview, text: string) {
  return world.characters.filter(p => p.name?.trim() && text.includes(p.name) &&
    world.characters.filter(other => other.name === p.name).length === 1).map(p => p.slug)
}

// The composer sends text, not hidden IDs. Keep every displayed question unambiguous,
// even when several chapters have the same translated title or two people share a name.
function questionsFor<T>(items: T[], limit: number, label: (item: T) => string, question: (label: string, index: number, item: T) => string,
  qualify: (item: T, index: number) => string, topic: (item: T, question: string) => GuideTopic): GuideTopic[] {
  const names = items.map(item => questionKey(label(item)))
  const used = new Set<string>()
  return items.slice(0, limit).map((item, i) => {
    let name = label(item)
    if (names.indexOf(names[i]) !== names.lastIndexOf(names[i])) name = `${name}（${qualify(item, i)}）`
    while (used.has(questionKey(question(name, i, item)))) name += `（${i + 1}）`
    const q = question(name, i, item)
    used.add(questionKey(q))
    return topic(item, q)
  })
}

const episodePrompts = [
  (name: string) => `《${name}》一开场发生了什么？`,
  (name: string) => `聊到《${name}》，最出乎意料的是哪一处？`,
  (name: string) => `《${name}》里藏了哪些有意思的细节？`,
  (name: string) => `《${name}》这一集的核心冲突是什么？`,
  (name: string) => `回顾《${name}》，哪一幕最让人印象深刻？`,
]

const originalPrompts = [
  (name: string) => `《${name}》讲了一个怎样的故事？`,
  (name: string) => `《${name}》里最打动人的是哪一段？`,
  (name: string) => `《${name}》中有哪些值得细看的伏笔？`,
  (name: string) => `《${name}》的转折是怎么发生的？`,
  (name: string) => `聊聊《${name}》里角色之间的拉扯`,
]

const characterPrompts = [
  (name: string) => `${name}身上最反差的地方是什么？`,
  (name: string) => `${name}在故事里扮演着怎样的位置？`,
  (name: string) => `聊聊${name}，为什么让人印象这么深？`,
  (name: string) => `${name}和其他角色之间的关系怎么样？`,
  (name: string) => `${name}做过哪些最关键的决定？`,
]

const scenePrompts = [
  (name: string) => `「${name}」这场戏最精彩的地方在哪？`,
  (name: string) => `「${name}」里大家各自的反应是什么？`,
  (name: string) => `事情是怎么一步步发展到「${name}」的？`,
]

function editionPlan(world: WorldOverview, chapters: ChapterCard[]) {
  const { work } = world
  const original = work.origin === 'original', film = work.format === 'film'
  const first = chapters[0]
  const premise = world.reader_intro?.premise?.trim() || work.intro?.trim()
  const setting = world.reader_intro?.setting?.trim() || world.world_setting?.trim()
  const text = first?.intro?.trim() || (first ? premise || `从《${first.title}》开始读。` :
    (premise || setting || world.characters.length ? `先认识《${work.title}》。` : '章节还在整理中。'))
  const chapterTopics = questionsFor(chapters, 5, c => c.title,
    (name, i) => (original ? originalPrompts : episodePrompts)[i % episodePrompts.length](name),
    (c, i) => chapterLabel(work, c) || `第 ${i + 1} 篇`, (chapter, question) => ({ kind: 'chapter', chapter, question }))
  if (chapterTopics.length && !original) chapterTopics[0].question = film ? '电影开场讲了什么？' : '这集一上来发生了什么？'
  const people = world.characters.filter(p => p.slug && p.name?.trim())
  const characterTopics = questionsFor(people, 5, p => p.name,
    (name, i) => characterPrompts[i % characterPrompts.length](name),
    (p, i) => p.role || `角色 ${i + 1}`, (person, question) => ({ kind: 'character', person, question }))
  const scenes = world.scenes.filter(s => s.slug && s.title?.trim() && s.place?.trim() && chapters.some(c => c.slug === s.chapter_slug))
  const sceneTopics = questionsFor(scenes, 3, s => s.title,
    (name, i) => scenePrompts[i % scenePrompts.length](name),
    (s, i) => chapters.find(c => c.slug === s.chapter_slug)?.title || `场景 ${i + 1}`,
    (scene, question) => ({ kind: 'scene', scene, chapter: chapters.find(c => c.slug === scene.chapter_slug)!, question }))
  const groups: Group[] = [
    { title: original ? '故事看点' : film ? '聊电影' : '剧集看点', topics: chapterTopics },
    { title: '聊角色', topics: characterTopics }, { title: '名场面', topics: sceneTopics },
  ]
  const info: GuideTopic[] = []
  if (setting && setting !== text) info.push({ kind: 'info', title: '故事背景', text: setting, question: '这部作品的世界观和氛围是怎样的？' })
  if (premise && premise !== text && premise !== setting) info.push({ kind: 'info', title: '作品简介', text: premise, question: '没看过这部，能用几句话安利一下吗？' })
  if (info.length) groups.push({ title: '入坑速览', topics: info })
  return {
    opening: { title: first?.title || work.title, text, characterSlugs: mentionedCharacters(world, text),
      question: groups.flatMap(g => g.topics)[0]?.question ?? null },
    groups: groups.filter(g => g.topics.length),
  }
}

export function storyPlan(world: WorldOverview) {
  const chapters = readableChapters(world)
  if (world.work.slug !== 'naruto-tv-2002' || world.work.format === 'film' || world.work.origin === 'original') return editionPlan(world, chapters)
  const available = (story: StoryTopic) => story.chapters.every(ref => chapters.some(c => c.slug === ref.slug &&
    (c.episode == null || c.episode === ref.episode)) && (!world.completed_scope ||
    (world.completed_scope.first <= ref.episode && ref.episode <= world.completed_scope.last)))
  const groups: Group[] = naruto.groups.map(g => ({ title: g.title, topics: g.topics.filter(available)
    .map(story => ({ kind: 'story' as const, story, question: story.question })) })).filter(g => g.topics.length)
  if (!groups.length) return { opening: { title: world.work.title, text: world.work.intro?.trim() || '这段剧情暂时没法读。',
    question: null, characterSlugs: [] }, groups }
  const { title, text, topic } = naruto.opening
  const first = groups[0].topics[0]
  const source = first.kind === 'story' ? chapters.find(c => c.slug === first.story.chapters[0].slug) : undefined
  const opening = available(topic) ? { title, text, question: topic.question,
    characterSlugs: topic.characters.filter(slug => world.characters.some(p => p.slug === slug)) } : {
    title: source?.title || world.work.title, text: source?.intro || world.work.intro || `从《${source?.title || world.work.title}》开始读。`,
    question: first.question, characterSlugs: [],
  }
  return { opening, groups }
}

export function getStoryGuide(world: WorldOverview): StoryGuide {
  const { opening, groups } = storyPlan(world)
  const positions = new Map<string, ExplorationPosition>()
  for (const { topics } of groups) {
    for (const topic of topics) {
      if (topic.kind === 'chapter' || topic.kind === 'scene') {
        positions.set(topic.question, { chapter: topic.chapter.slug, scene: topic.kind === 'scene' ? topic.scene.slug : '' })
      } else if (topic.kind === 'story') {
        const target = topic.story.chapters.at(-1)
        if (target) positions.set(topic.question, { chapter: target.slug, scene: '' })
      }
    }
  }
  return { opening, groups: groups.map(g => ({ title: g.title, questions: g.topics.map(t => t.question) })), positions }
}
