import { SourceText, ReaderLink } from '../global/reader-view'
import { ChapterLabelText } from '../reader/chapter-label'
import { chapterFormat } from '../i18n/reader-labels'
import { useReaderView, useMessages } from '../i18n/provider'
import { isExplorationMedia, type ExplorationMedia, type ExplorationTurn } from '@anime/global-shared/exploration'
import type { WorldOverview } from '@anime/global-shared/knowledge'
import { chapterLabelDetails } from '@anime/global-shared/knowledge'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { Icon } from '../post/icons'
import { answerMaterials } from './answer-materials'

export function AnswerGallery({ world, turn, linkTo }: {
  world: WorldOverview
  turn: ExplorationTurn
  linkTo: (href: string) => string | undefined
}) {
  const { locale } = useReaderView()
  const { t: copy } = useMessages()

  const { plates, people, chapter } = answerMaterials(world, turn, locale)
  const label = chapter && chapterLabelDetails(world.work, chapter, chapterFormat(locale))
  const subjects = people.filter(p => turn.question.includes(p.name))
  const subject = subjects.length === 1 ? subjects[0] : undefined
  const otherPeople = people.filter(p => p !== subject)
  const excerpt = !plates.length && !people.length && turn.cards?.find(c => c.kind === 'evidence' && c.text && linkTo(c.href))
  return <>
    {subject && <ReaderLink className="wc-person-card" href={linkTo(subject.href)}>
      {subject.portrait && <ResponsiveArtwork reference={subject.portrait} alt="" width={88} height={100} widths={[240,480]} sizes="88px" loading="lazy"/>}
      <span><small>{copy('page.characters.title')}</small><strong><SourceText>{subject.name}</SourceText></strong>
        {subject.role && turn.cards.some(c => c.text.includes(subject.role)) && <span><SourceText>{subject.role}</SourceText></span>}</span>
      <Icon name="forward" size={17}/>
    </ReaderLink>}
    {!!plates.length && <div className="wc-plates" aria-label={copy('answer.illustrationsCitedInTheAnswer')}>
      {plates.map(plate => <ReaderLink className="wc-plate" key={plate.href + plate.image} href={linkTo(plate.href)}>
        <ResponsiveArtwork reference={plate.image} lang="zh-CN" data-source-text="" alt={plate.caption || plate.title} width={720} height={330}
          loading="lazy" sizes="auto, (max-width: 940px) min(94vw, 740px), min(62vw, 740px)" />
        <div className="wc-plate-caption">
          <span><small>{label?.text && <><ChapterLabelText label={label} />{plate.credit ? ' · ' : ''}</>}
            {plate.credit && (plate.creditOrigin === 'authored' ? <SourceText>{plate.credit}</SourceText> : plate.credit)}</small>
            <strong><SourceText>{plate.title}</SourceText></strong>{plate.caption && plate.caption !== plate.title && <span><SourceText>{plate.caption}</SourceText></span>}</span>
          <Icon name="forward" size={17}/>
        </div>
      </ReaderLink>)}
    </div>}
    {!!otherPeople.length && <nav className={plates.length || subject ? 'wc-answer-cast' : 'wc-cast-portraits'} aria-label={copy('answer.charactersMentionedInTheAnswer')}>{otherPeople.map(p =>
      <ReaderLink key={p.slug} href={linkTo(p.href)}>
        {p.portrait && <ResponsiveArtwork reference={p.portrait} alt="" width={96} height={96} widths={[240]} sizes="96px" loading="lazy"/>}
        <span><SourceText>{p.name}</SourceText></span>
      </ReaderLink>)}</nav>}
    {excerpt && <blockquote className="wc-excerpt"><SourceText>{excerpt.text}</SourceText>
      <cite><ReaderLink href={linkTo(excerpt.href)}><SourceText>{excerpt.title}</SourceText>{' '}{copy('answer.readOriginal')}{' '}<Icon name="forward" size={12}/></ReaderLink></cite>
    </blockquote>}
  </>
}

export function AnswerMedia({ media, linkTo }: {
  media: ExplorationMedia[]
  linkTo: (href: string) => string | undefined
}) {
  const { t: copy } = useMessages()

  const items = media.filter(isExplorationMedia)
  return items.map((item, index) => {
    switch (item.kind) {
      case 'character_card': {
        const person = item.person
        return <ReaderLink key={item.id} className="wc-person-card" href={linkTo(person.href)}>
          {person.portrait && <ResponsiveArtwork reference={person.portrait} alt="" width={88} height={100}
            widths={[240,480]} sizes="88px" loading="lazy"/>}
          <span><small>{copy('page.characters.title')}</small><strong><SourceText>{person.name}</SourceText></strong>{item.line && <span><SourceText>{item.line}</SourceText></span>}</span>
          <Icon name="forward" size={17}/>
        </ReaderLink>
      }
      case 'cast_strip':
        return <nav key={item.id} className="wc-cast-portraits" aria-label={copy('answer.charactersMentionedInTheAnswer')}>{item.people.map(person =>
          <ReaderLink key={person.slug} href={linkTo(person.href)}>
            {person.portrait && <ResponsiveArtwork reference={person.portrait} alt="" width={96} height={96}
              widths={[240]} sizes="96px" loading="lazy"/>}
            <span><SourceText>{person.name}</SourceText></span>
          </ReaderLink>)}</nav>
      case 'still': {
        if (items[index - 1]?.kind === 'still') return null
        const end = items.findIndex((entry, position) => position > index && entry.kind !== 'still')
        return <div key={item.id} className="wc-plates" aria-label={copy('answer.illustrationsCitedInTheAnswer')}>
          {items.slice(index, end === -1 ? undefined : end).map(plate => plate.kind === 'still' &&
            <ReaderLink key={plate.id} className="wc-plate" href={linkTo(plate.href)}>
              <ResponsiveArtwork reference={plate.image} lang="zh-CN" data-source-text="" alt={plate.caption} width={720} height={330}
                sizes="auto, (max-width: 940px) min(94vw, 740px), min(62vw, 740px)" loading="lazy"/>
              <div className="wc-plate-caption">
                <span>{plate.credit && <small><SourceText>{plate.credit}</SourceText></small>}<strong><SourceText>{plate.caption}</SourceText></strong></span>
                <Icon name="forward" size={17}/>
              </div>
            </ReaderLink>)}
        </div>
      }
    }
  })
}
