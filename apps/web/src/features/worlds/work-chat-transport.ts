import { KnowledgeError, worldChapter, worldCharacter, type ChapterCard, type WorldCard, type WorldOverview } from '@anime/shared/knowledge'
import { chapterReading } from '../reader/chapter-reading'
import { mentionedCharacters, questionKey, readableChapters, storyPlan, type GuideTopic } from './work-chat-data'

export type StoryAnswer = {
  title: string
  paragraphs: string[]
  followUps: string[]
  context: { description: string; chapterSlugs: string[]; characterSlugs: string[]; sceneSlugs: string[] }
}
export type StoryTurn = { question: string; answer?: StoryAnswer; error?: string }
export type StoryChatTransport = {
  send: (world: WorldOverview, history: StoryTurn[], signal: AbortSignal) => Promise<StoryAnswer>
}
type Reply = Omit<StoryAnswer, 'followUps'>

function context(description: string, chapterSlugs: string[] = [], characterSlugs: string[] = [], sceneSlugs: string[] = []) {
  return { description, chapterSlugs, characterSlugs, sceneSlugs }
}
function unavailable(text: string): Reply {
  return { title: '这段还没找到', paragraphs: [text], context: context('没找到对应的章节。') }
}
function sameEdition(expected: WorldCard, actual: WorldCard) {
  return actual?.slug === expected.slug && actual.work_id === expected.work_id && actual.revision === expected.revision &&
    actual.origin === expected.origin && actual.format === expected.format && actual.edition_label === expected.edition_label
}
function sameChapter(a: ChapterCard, b: ChapterCard) {
  return a.slug === b?.slug && a.episode === b.episode && a.title === b.title
}

async function resolveTopic(world: WorldOverview, topic: GuideTopic, openingText: string): Promise<Reply | null> {
  switch (topic.kind) {
    case 'story': {
      const s = topic.story
      return { title: s.title, paragraphs: s.paragraphs, context: context(s.description, s.chapters.map(c => c.slug),
        s.characters.filter(slug => world.characters.some(p => p.slug === slug)),
        s.chapters.filter(ref => world.scenes.some(scene => scene.slug === ref.scene && scene.chapter_slug === ref.slug)).map(ref => ref.scene)) }
    }
    case 'info': return { title: topic.title, paragraphs: [topic.text], context: context('来自作品介绍。') }
    case 'scene': return { title: topic.scene.title, paragraphs: [`这一幕发生在${topic.scene.place}。`],
      context: context(topic.scene.title, [topic.chapter.slug], [], [topic.scene.slug]) }
    case 'chapter': {
      const page = await worldChapter(world.work.slug, topic.chapter.slug)
      if (!sameEdition(world.work, page.work) || !sameChapter(topic.chapter, page.chapter)) return null
      // No published edition, no external excerpt. Original works also have public
      // authored blocks; never substitute research or raw material for a frozen [].
      if (page.reader_passages == null && !(world.work.origin === 'original' && page.content_kind === 'original')) return null
      const reading = chapterReading({ ...page, research: null })
      const blocks = (reading.blocks ?? []).filter(b => b.text?.trim() && b.text.trim() !== openingText.trim()).slice(0, 2)
      if (!blocks.length) return null
      const paragraphs = blocks.map(b => b.text)
      const scenes = world.scenes.filter(s => s.chapter_slug === topic.chapter.slug &&
        blocks.some(b => b.anchors?.includes(`passage-${s.slug}`)))
      return { title: topic.chapter.title, paragraphs, context: context(`节选自《${topic.chapter.title}》。`, [topic.chapter.slug],
        mentionedCharacters(world, paragraphs.join('\n')), scenes.map(s => s.slug)) }
    }
    case 'character': {
      const page = await worldCharacter(world.work.slug, topic.person.slug)
      if (!sameEdition(world.work, page.work) || page.character?.slug !== topic.person.slug || page.character.name !== topic.person.name) return null
      const chapters = readableChapters(world).filter(c => page.appearances?.some(a => sameChapter(c, a))).slice(0, 3)
      const intro = [page.character.role, page.intro].map(s => s?.trim()).find(s => s && s !== openingText.trim())
      const paragraphs = intro ? [intro] : []
      if (chapters.length) paragraphs.push(`${topic.person.name}在${chapters.map(c => `《${c.title}》`).join('、')}中出场。`)
      if (!paragraphs.length) return null
      return { title: topic.person.name, paragraphs, context: context('来自角色图鉴。', chapters.map(c => c.slug), [topic.person.slug]) }
    }
  }
}

function matches(topic: GuideTopic, keys: Set<string>) {
  return keys.has(questionKey(topic.question)) || (topic.kind === 'story' && topic.story.aliases.some(a => keys.has(questionKey(a))))
}
function followUp(topics: GuideTopic[], history: StoryTurn[], reply: Reply, selected?: GuideTopic) {
  const seen = new Set(history.map(t => questionKey(t.question)))
  const rest = topics.filter(t => !matches(t, seen) && !(selected && t.kind === 'story' && t.story.overview))
  const { chapterSlugs, sceneSlugs, characterSlugs } = reply.context
  const related = rest.find(t => t.kind === 'character' && characterSlugs.includes(t.person.slug))
    ?? rest.find(t => t.kind === 'scene' && sceneSlugs.includes(t.scene.slug))
    ?? rest.find(t => (t.kind === 'story' && t.story.chapters.some(c => chapterSlugs.includes(c.slug))) ||
      ((t.kind === 'chapter' || t.kind === 'scene') && chapterSlugs.includes(t.chapter.slug)))
  const next = related ?? rest[0]
  return next ? [next.question] : []
}

// The shared reader client has its own network timeout. Stop delivery to this
// conversation immediately on cancellation, without cancelling another reader.
function deliver<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

export const publishedStoryTransport: StoryChatTransport = {
  async send(world, history, signal) {
    signal.throwIfAborted()
    const { opening, groups } = storyPlan(world)
    const topics = groups.flatMap(g => g.topics)
    const query = new Set([questionKey(history.at(-1)?.question ?? '')])
    const candidates = topics.filter(t => matches(t, query))
    const selected = candidates.length === 1 ? candidates[0] : undefined
    let reply: Reply | null = null
    if (selected) {
      try { reply = await deliver(resolveTopic(world, selected, opening.text), signal) }
      catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof KnowledgeError && error.status === 404)) throw error
      }
    }
    signal.throwIfAborted()
    reply ??= unavailable(selected ? '这段暂时读不到，换个话题聊聊看。' : '这一块还没找到对应剧情，可以说说你想聊哪一段，或者哪个角色。')
    return { ...reply, followUps: followUp(topics, history, reply, selected) }
  },
}
