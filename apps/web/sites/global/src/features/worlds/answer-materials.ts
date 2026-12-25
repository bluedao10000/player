import type { PublishedLocale } from '../i18n/registry'
import { messagesFor } from '../i18n/catalog'
import type { ExplorationTurn } from '@anime/global-shared/exploration'
import type { WorldOverview } from '@anime/global-shared/knowledge'
import { mentionedCharacters, readableChapters } from './work-chat-data'

type Illustration = {
  position?: number
  image: string
  title: string
  caption: string
  credit: string
  creditOrigin: 'authored' | 'generated'
  href: string
}

export function answerMaterials(world: WorldOverview, turn: ExplorationTurn, locale: PublishedLocale = 'zh') {
  const { t: copy } = messagesFor(locale)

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
      caption: scene.image_caption || scene.place, credit: scene.image_credit || '', creditOrigin: 'authored', href: passage?.href || scene.href })
  }
  for (const pick of world.completed_scope?.picks ?? []) {
    if (!chapter || pick.chapter !== chapter.slug || plates.some(p => p.image === pick.image)) continue
    const passage = cards.find(c => c.kind === 'evidence' && c.href.startsWith(chapter.href + '#') &&
      (c.href === chapter.href + '#reading-' + pick.block || c.id.endsWith('/evidence/' + pick.block)))
    if (passage) plates.push({ position: passage.position, image: pick.image, title: pick.name, caption: chapter.title,
      credit: copy('answer.sceneIllustration'), creditOrigin: 'generated', href: passage.href })
  }
  plates.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity))

  const citedNames = mentionedCharacters(world, cards.map(c => c.text).join('\n'))
  const people = world.characters.filter(p => cards.some(c => c.href === p.href) ||
    (citedNames.includes(p.slug) && turn.answer.includes(p.name)))
  return { plates, people, scenes, chapter }
}
