import { isExplorationMedia, type ExplorationMedia, type ExplorationTurn } from '@anime/shared/exploration'
import type { WorldOverview } from '@anime/shared/knowledge'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { Icon } from '../post/icons'
import { answerMaterials } from './answer-materials'

export function AnswerGallery({ world, turn, linkTo }: {
  world: WorldOverview
  turn: ExplorationTurn
  linkTo: (href: string) => string | undefined
}) {
  const { plates, people, chapter } = answerMaterials(world, turn)
  const subjects = people.filter(p => turn.question.includes(p.name))
  const subject = subjects.length === 1 ? subjects[0] : undefined
  const otherPeople = people.filter(p => p !== subject)
  const excerpt = !plates.length && !people.length && turn.cards?.find(c => c.kind === 'evidence' && c.text && linkTo(c.href))
  return <>
    {subject && <a className="wc-person-card" href={linkTo(subject.href)}>
      {subject.portrait && <ResponsiveArtwork reference={subject.portrait} alt="" width={88} height={100} widths={[240,480]} sizes="88px" loading="lazy"/>}
      <span><small>角色图鉴</small><strong>{subject.name}</strong>
        {subject.role && turn.cards.some(c => c.text.includes(subject.role)) && <span>{subject.role}</span>}</span>
      <Icon name="forward" size={17}/>
    </a>}
    {!!plates.length && <div className="wc-plates" aria-label="回答引用的插画">
      {plates.map(plate => <a className="wc-plate" key={plate.href + plate.image} href={linkTo(plate.href)}>
        <ResponsiveArtwork reference={plate.image} alt={plate.caption || plate.title} width={720} height={330}
          loading="lazy" sizes="auto, (max-width: 940px) min(94vw, 740px), min(62vw, 740px)" />
        <div className="wc-plate-caption">
          <span><small>{[chapter?.label, plate.credit].filter(Boolean).join(' · ')}</small>
            <strong>{plate.title}</strong>{plate.caption && plate.caption !== plate.title && <span>{plate.caption}</span>}</span>
          <Icon name="forward" size={17}/>
        </div>
      </a>)}
    </div>}
    {!!otherPeople.length && <nav className={plates.length || subject ? 'wc-answer-cast' : 'wc-cast-portraits'} aria-label="回答中的角色">{otherPeople.map(p =>
      <a key={p.slug} href={linkTo(p.href)}>
        {p.portrait && <ResponsiveArtwork reference={p.portrait} alt="" width={96} height={96} widths={[240]} sizes="96px" loading="lazy"/>}
        <span>{p.name}</span>
      </a>)}</nav>}
    {excerpt && <blockquote className="wc-excerpt">{excerpt.text}
      <cite><a href={linkTo(excerpt.href)}>{excerpt.title} · 阅读原文 <Icon name="forward" size={12}/></a></cite>
    </blockquote>}
  </>
}

export function AnswerMedia({ media, linkTo }: {
  media: ExplorationMedia[]
  linkTo: (href: string) => string | undefined
}) {
  const items = media.filter(isExplorationMedia)
  return items.map((item, index) => {
    switch (item.kind) {
      case 'character_card': {
        const person = item.person
        return <a key={item.id} className="wc-person-card" href={linkTo(person.href)}>
          {person.portrait && <ResponsiveArtwork reference={person.portrait} alt="" width={88} height={100}
            widths={[240,480]} sizes="88px" loading="lazy"/>}
          <span><small>角色图鉴</small><strong>{person.name}</strong>{item.line && <span>{item.line}</span>}</span>
          <Icon name="forward" size={17}/>
        </a>
      }
      case 'cast_strip':
        return <nav key={item.id} className="wc-cast-portraits" aria-label="回答中的角色">{item.people.map(person =>
          <a key={person.slug} href={linkTo(person.href)}>
            {person.portrait && <ResponsiveArtwork reference={person.portrait} alt="" width={96} height={96}
              widths={[240]} sizes="96px" loading="lazy"/>}
            <span>{person.name}</span>
          </a>)}</nav>
      case 'still': {
        if (items[index - 1]?.kind === 'still') return null
        const end = items.findIndex((entry, position) => position > index && entry.kind !== 'still')
        return <div key={item.id} className="wc-plates" aria-label="回答引用的插画">
          {items.slice(index, end === -1 ? undefined : end).map(plate => plate.kind === 'still' &&
            <a key={plate.id} className="wc-plate" href={linkTo(plate.href)}>
              <ResponsiveArtwork reference={plate.image} alt={plate.caption} width={720} height={330}
                sizes="auto, (max-width: 940px) min(94vw, 740px), min(62vw, 740px)" loading="lazy"/>
              <div className="wc-plate-caption">
                <span>{plate.credit && <small>{plate.credit}</small>}<strong>{plate.caption}</strong></span>
                <Icon name="forward" size={17}/>
              </div>
            </a>)}
        </div>
      }
    }
  })
}
