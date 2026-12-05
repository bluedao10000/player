import type { ExplorationTurn } from '@anime/shared/exploration'
import type { WorldOverview } from '@anime/shared/knowledge'
import { mentionedCharacters, questionKey, readableChapters } from './work-chat-data'

type Illustration = {
  position?: number
  image: string
  title: string
  caption: string
  credit: string
  href: string
}

export function answerMaterials(world: WorldOverview, turn: ExplorationTurn) {
  const plates: Illustration[] = []
  const cards = turn.cards?.filter(card => card.kind !== 'web') ?? []
  const chapter = readableChapters(world).find(c => c.slug === turn.chapter)
  if (!cards.length || turn.revision === undefined || turn.revision !== world.work.revision)
    return { plates, people: [], scenes: [], chapter: undefined }

  const scenes = world.scenes.filter(s => s.chapter_slug === turn.chapter && cards.some(c =>
    c.href === s.href || chapter && c.href === chapter.href + '#passage-' + s.slug))
  for (const scene of scenes) {
    const passage = chapter && cards.find(c => c.href === chapter.href + '#passage-' + scene.slug)
    const citation = passage ?? cards.find(c => c.href === scene.href)
    if (scene.image) plates.push({ position: citation?.position, image: scene.image, title: scene.title,
      caption: scene.image_caption || scene.place, credit: scene.image_credit || '', href: passage?.href || scene.href })
  }
  for (const pick of world.completed_scope?.picks ?? []) {
    if (!chapter || pick.chapter !== chapter.slug || plates.some(p => p.image === pick.image)) continue
    const passage = cards.find(c => c.kind === 'evidence' && c.href.startsWith(chapter.href + '#') &&
      (c.href === chapter.href + '#reading-' + pick.block || c.id.endsWith('/evidence/' + pick.block)))
    if (passage) plates.push({ position: passage.position, image: pick.image, title: pick.name, caption: chapter.title, credit: '场景插画', href: passage.href })
  }
  plates.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity))

  const citedNames = mentionedCharacters(world, cards.map(c => c.text).join('\n'))
  const people = world.characters.filter(p => cards.some(c => c.href === p.href) ||
    (citedNames.includes(p.slug) && turn.answer.includes(p.name)))
  return { plates, people, scenes, chapter }
}

export function nextStoryQuestions(world: WorldOverview, turns: ExplorationTurn[]) {
  const last = turns.at(-1)
  if (last?.status !== 'completed') return []
  const { scenes, people, chapter } = answerMaterials(world, last)
  const candidates = [
    scenes[0] && `「${scenes[0].title}」这场戏还藏着什么细节？`,
    people[0] && `${people[0].name}在后面还有哪些亮眼表现？`,
    chapter && last.cards.some(c => c.href.startsWith(chapter.href + '#')) &&
      `《${chapter.title}》这一集里有哪些容易忽略的伏笔？`,
  ]
  const asked = new Set(turns.map(t => questionKey(t.question)))
  return candidates.filter((q): q is string => typeof q === 'string' && !asked.has(questionKey(q))).slice(0, 2)
}
