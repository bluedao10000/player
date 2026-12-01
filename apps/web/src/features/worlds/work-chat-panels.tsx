import type { ChapterCard, CharacterCard, WorldOverview } from '@anime/shared/knowledge'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { SectionHeader } from '../post/design'
import { Icon } from '../post/icons'
import type { ExplorationCard } from '@anime/shared/exploration'
import { readableChapters } from './work-chat-data'

type LinkTo = (href: string) => string | undefined

export function scopeOf(world: WorldOverview) {
  const scope = world.completed_scope
  if (!scope) {
    const chapters = readableChapters(world).length
    return chapters ? `可聊 ${chapters} 章` : '作品资料'
  }
  return world.work.format === 'film' ? '全片可聊' : `可聊第 ${scope.first}–${scope.last} 集`
}

function Chapters({ chapters, film, linkTo }: { chapters: ChapterCard[]; film: boolean; linkTo: LinkTo }) {
  return <ul className="wc-list">{chapters.map(c => <li key={c.slug}>
    <a href={linkTo(c.href)}>{!film && <small>{c.label}</small>}{c.title}</a>
  </li>)}</ul>
}
function Cast({ people, linkTo }: { people: CharacterCard[]; linkTo: LinkTo }) {
  return <ul className="wc-list wc-cast">{people.map(p => <li key={p.slug}><a href={linkTo(p.href)}>
    {p.portrait ? <ResponsiveArtwork reference={p.portrait} widths={[240]} sizes="36px" width={36} height={36} loading="lazy" alt="" /> : <span className="wc-initial" aria-hidden="true">{p.name[0]}</span>}
    <span>{p.name}<small>{p.role}</small></span>
  </a></li>)}</ul>
}
export function WorkInfo({ world, toStory, linkTo }: { world: WorldOverview; toStory: () => void; linkTo: LinkTo }) {
  const { work, completed_scope } = world
  const chapters = readableChapters(world)
  return <div className="wc-info">
    <ResponsiveArtwork className="wc-cover" reference={work.hero_asset_key} sizes="220px" widths={[240,480]} alt="" />
    <p className="wc-book-title">{work.title}</p><small>{work.edition_label}</small>
    <nav aria-label="作品导航" className="wc-index">
      <button type="button" onClick={toStory}><Icon name="book" size={16}/>聊剧情</button>
      <details open><summary>章节目录</summary>{chapters.length ? <Chapters linkTo={linkTo} chapters={chapters} film={work.format === 'film'}/> : <p>章节还在整理中。</p>}</details>
      {!!world.characters.length && <details><summary>角色图鉴</summary><Cast linkTo={linkTo} people={world.characters}/></details>}
      {!!world.scenes.length && <details><summary>故事中的场景</summary><ul className="wc-list">{world.scenes.map(s => <li key={s.slug}><a href={linkTo(s.href)}>{s.title}</a></li>)}</ul></details>}
    </nav>
    <p className="wc-range">{scopeOf(world)}</p>
    {!!completed_scope?.picks.length && <details><summary>章节插画</summary><ul className="wc-list">{completed_scope.picks.map(p => {
      const chapter = chapters.find(c => c.slug === p.chapter)
      return chapter && <li key={p.anchor}><a href={linkTo(`${chapter.href}#illustration-${p.anchor}`)}>{p.name}</a></li>
    })}</ul></details>}
  </div>
}

export function StoryClues({ world, cards, openingCharacters, linkTo }: {
  world: WorldOverview; cards?: ExplorationCard[]; openingCharacters: string[]; linkTo: LinkTo
}) {
  const passages = cards?.filter(card => card.kind === 'evidence' && linkTo(card.href)) ?? []
  const cast = cards
    ? world.characters.filter(person => cards.some(card => card.href === person.href))
    : world.characters.filter(person => openingCharacters.includes(person.slug))
  const scenes = world.scenes.filter(scene => cards?.some(card => card.href === scene.href))
  const premise = world.reader_intro?.premise || world.work.intro
  const setting = world.reader_intro?.setting || world.world_setting
  const storylines = world.storylines.filter(line => line.intro)
  return <div className="wc-clues">
    {passages.length > 0 && <section><SectionHeader>这段出自</SectionHeader>
      <ul className="wc-list">{passages.map(card => <li key={card.id}><a href={linkTo(card.href)}>
        {card.title}<small>{card.text}</small>
      </a></li>)}</ul>
    </section>}
    {!!cast.length && <section><SectionHeader>{cards ? '聊到的角色' : '主要角色'}</SectionHeader><Cast linkTo={linkTo} people={cast}/></section>}
    {!!scenes.length && <details><summary>相关场景</summary><ul className="wc-list">{scenes.map(s => <li key={s.slug}><a href={linkTo(s.href)}>{s.title}</a></li>)}</ul></details>}
    {(premise || setting || storylines.length > 0) && <details><summary>作品资料</summary>
      {premise && <p>{premise}</p>}
      {setting && <section><SectionHeader>故事背景</SectionHeader><p>{setting}</p></section>}
      {storylines.map(line => <section key={line.slug}><SectionHeader>{line.title}</SectionHeader><p>{line.intro}</p></section>)}
    </details>}
  </div>
}
