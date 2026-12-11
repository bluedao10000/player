import { SourceText, ReaderLink, useDisplayHref } from '../global/reader-view'
import type { PublishedLocale } from '../i18n/registry'
import { messagesFor } from '../i18n/catalog'
import { useMessages, useReaderView } from '../i18n/provider'
import { Fragment } from 'react'
import { AnswerMedia } from './answer-gallery'
import { ViewportImage } from '../../lib/viewport-image'
import { useState } from 'react'
import { assertionLabel, explorationContentHref, explorationResponseLocale, type ExplorationCard, type ExplorationTurn } from '@anime/shared/exploration'
import { Icon } from '../post/icons'
import type { IconName } from '../post/icons'
import { AnswerActionBar, type SourceDrawerItem } from '../../components'
import { CitationExcerpt } from './citation-excerpt'
import './answer-research.css'

type LinkTo = (href: string) => string | undefined
type WebSearch = NonNullable<ExplorationTurn['research']>[number]



export function webUrl(value?: string) {
  if (!value?.startsWith('https://')) return undefined
  try {
    const url = new URL(value)
    const host = url.hostname.replace(/\.$/, '')
    if (url.username || url.password || url.port || !host.includes('.') ||
      /(^|\.)(localhost|localdomain|local|internal|lan|test)$|^[\d.]+$|:/i.test(host)) return undefined
    return url
  } catch {
    return undefined
  }
}

export function citationLink(card: ExplorationCard, linkTo: LinkTo) {
  if (card.kind === 'web') {
    const url = webUrl(card.href)
    return url && { href: url.href, target: '_blank', rel: 'noopener noreferrer' }
  }
  const href = explorationContentHref(card.href) && linkTo(card.href)
  return href ? { href } : undefined
}

function dateLabel(format: ReturnType<typeof messagesFor>['format'], value?: string) {
  if (!value) return undefined
  const time = new Date(value)
  if (!Number.isFinite(time.getTime())) return undefined
  return format.date(time, 'Asia/Shanghai', { year: 'numeric', month: 'long', day: 'numeric' })
}

function WebPreview({ card }: { card: ExplorationCard }) {
  const { t: copy, format } = useMessages()

  const url = webUrl(card.href)
  const image = webUrl(card.image)?.href
  const [failedImage, setFailedImage] = useState('')
  if (!url) return null
  const published = dateLabel(format, card.publishedAt)
  const retrieved = dateLabel(format, card.retrievedAt)
  return <ReaderLink className="wc-web-source" href={url.href} target="_blank" rel="noopener noreferrer">
    {image && image !== failedImage && <ViewportImage src={image} width={104} height={88} alt=""
      loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedImage(image)}/>}
    <span className="wc-web-body"><span className="wc-web-publisher"><SourceText>{card.source || url.hostname}</SourceText></span>
      <strong><SourceText>{card.title}</SourceText></strong>{card.text && <span className="wc-web-excerpt"><SourceText>{card.text}</SourceText></span>}
      <span className="wc-web-meta">{url.hostname}
        {published ? <time dateTime={card.publishedAt}>{copy('research.published')}{' '}{published}</time> :
          retrieved && <time dateTime={card.retrievedAt}>{retrieved}{' '}{copy('research.accessed')}</time>}
      </span></span>
    <Icon name="forward" size={14}/>
  </ReaderLink>
}



export function LocalCitations({
  turn,
  linkTo,
  onInspect,
}: {
  turn: ExplorationTurn
  linkTo: LinkTo
  onInspect?: (trigger: HTMLButtonElement) => void
}) {
  const { t: copy } = useMessages()
  const display = useDisplayHref()
  const localKinds: Record<string, string> = {
    character: copy('nav.characters'), person: copy('nav.characters'), scene: copy('research.scene'), relation: copy('research.relationship'), evidence: copy('research.passage'), chapter: copy('research.chapter'), work: copy('research.edition'),
  }

  const local = turn.cards?.filter(c => c.kind !== 'web') ?? []
  const hasResearch = Boolean(turn.research?.length || turn.cards?.length || turn.artifact)

  const sources: SourceDrawerItem[] = local.map(card => {
    const link = citationLink(card, linkTo)
    return {
      id: card.id,
      badge: assertionLabel(card, kind => copy(`labels.${kind}`)) ?? localKinds[card.kind] ?? copy('research.passage'),
      title: card.title,
      excerpt: card.text,
      localizedExcerpt: card.text && <CitationExcerpt href={card.href} original={card.text} />,
      href: link && display(link.href),
      target: link && 'target' in link ? link.target : undefined,
      rel: link && 'rel' in link ? link.rel : undefined,
    }
  })

  return (
    <AnswerActionBar
      className="wc-answer-foot"
      copyText={turn.answer || undefined}
      sources={sources}
      trailingIcon={<Icon name="forward" size={12} />}
      trailingAction={hasResearch && onInspect ? (
        <button
          className="wc-open-research"
          type="button"
          aria-label={copy('research.viewSourcesForTurn')}
          onClick={event => onInspect(event.currentTarget)}
        >
          <Icon name="compass" size={13} />
          <span>{turn.cards?.length ? copy('research.viewSourcesTrailing') + turn.cards.length : copy('research.viewSources')}</span>
          <Icon name="forward" size={11} />
        </button>
      ) : undefined}
    />
  )
}

export function CitedWebPages({ turn }: { turn: ExplorationTurn }) {
  const { t: copy } = useMessages()

  const sources = turn.cards?.filter(c => c.kind === 'web' && webUrl(c.href))
  if (!sources?.length) return null
  return <section className="wc-web-pages" aria-label={copy('research.webPagesCitedInTheAnswer')}>
    <h3>{copy('research.citedWebPages')}</h3>
    {sources.map(card => <WebPreview key={card.id} card={card}/>)}
  </section>
}

function answerParagraphs(answer: string) {
  const lines = answer.split(/\r?\n/)
  const paragraphs: string[] = []
  let start = 0
  for (let index = 0; index <= lines.length; index++) {
    // Use Unicode White_Space, as in Go's strings.TrimSpace.
    if (index < lines.length && !/^\p{White_Space}*$/u.test(lines[index])) continue
    if (index > start) paragraphs.push(lines.slice(start, index).join('\n'))
    start = index + 1
  }
  return paragraphs
}

export function AnswerContent({ turn, linkTo, paragraphClass }: { turn: ExplorationTurn; linkTo: LinkTo; paragraphClass?: string }) {
  const { locale } = useReaderView()
  const { t: copy } = useMessages()
  const answerLang = explorationResponseLocale(turn.response_locale) ?? 'zh-CN'

  const cardKinds = {
    answer: { title: copy('research.keyPoints'), icon: 'book' },
    character: { title: copy('research.characterProfile'), icon: 'user' },
    world: { title: copy('research.background'), icon: 'map' },
    timeline: { title: copy('research.timeline'), icon: 'clock' },
  } as const satisfies Record<string, { title: string; icon: IconName }>
  const cardsByID = new Map((turn.cards ?? []).map((card, index) => [card.id, { card, number: index + 1 }]))
  function paragraphCitations(paragraph: number) {

    const ids = new Set(turn.bindings?.filter(binding => binding.paragraph === paragraph).flatMap(binding => binding.cardIds))
    return [...ids].flatMap(id => {
      const source = cardsByID.get(id)
      const link = source && citationLink(source.card, linkTo)
      if (!source || !link) return []
      return [<sup key={id}>{' '}
        <ReaderLink {...link} aria-label={copy('research.sourcesTrailing') + source.number + (locale === 'zh' ? ' · ' + source.card.title : '')}>[{source.number}]</ReaderLink>
      </sup>]
    })
  }
  const liveMedia = Array.isArray(turn.media) ? turn.media : []
  const paragraph = turn.answer && ((turn.streamVersion === 1 || turn.outcome)
    ? answerParagraphs(turn.answer).map((text, index) =>
      <Fragment key={index}>
        <p className={paragraphClass}><span lang={answerLang}>{text}</span>{paragraphCitations(index + 1)}</p>
        <AnswerMedia media={liveMedia.filter(item => item?.afterParagraph === index + 1)} linkTo={linkTo}/>
      </Fragment>)
    : <p className={paragraphClass} lang={answerLang}>{turn.answer}</p>)
  const { artifact } = turn
  if (turn.status !== 'completed' || !artifact || !Object.hasOwn(cardKinds, artifact.kind)) return paragraph
  const kind = cardKinds[artifact.kind]
  const cards = new Map(turn.cards.map((c, index) => [c.id, { card: c, number: index + 1 }]))
  const items = artifact.items.map(item => {
    const sources = [...new Set(item.cardIds)].flatMap(id => {
      const source = cards.get(id)
      const link = source && citationLink(source.card, linkTo)
      return source && link ? [{ ...source, link }] : []
    })
    return { ...item, sources }
  }).filter(item => item.sources.length)
  if (!items.length) return paragraph

  // Pi's extract mode may prefix a quoted news headline with its publication date.
  // Compare complete, ordered rows after resolving their links, so an unavailable
  // citation, an extra sentence or an attribution always keeps the original prose.
  const excerpts = items.map(item => item.text)
  const datedExcerpts = items.map(item => item.sources.some(({ card }) =>
    card.kind === 'web' && card.publishedAt?.slice(0, 10) === item.label)
      ? item.label + messagesFor('zh').t('research.reportLeading') + item.text : item.text)
  const datedOnce = items.map((item, i) => item.text.startsWith(item.label) ? item.text : datedExcerpts[i])
  const legacy = !turn.streamVersion && !turn.outcome
  const covered = legacy &&
    [excerpts, datedExcerpts, datedOnce].some(rows => rows.join('\n') === turn.answer?.trim())
  return <>{!covered && paragraph}<section className={'wc-knowledge-card wc-k-' + artifact.kind} aria-label={kind.title}>
    <header><small><Icon name={kind.icon} size={14}/>{kind.title}</small><h3>{legacy
      ? <SourceText>{artifact.title}</SourceText> : <span lang={answerLang}>{artifact.title}</span>}</h3></header>
    <ol>{items.map((item, i) => <li key={i}>
      <strong>{legacy ? <SourceText>{item.label}</SourceText> : <span lang={answerLang}>{item.label}</span>}</strong>
      {covered || item.sources.some(({ card }) => card.text === item.text)
        ? <p><SourceText>{item.text}</SourceText></p> : <p lang={answerLang}>{item.text}</p>}
      <div className="wc-item-citations">{item.sources.map(({ card, number, link }) =>
        <ReaderLink key={card.id} {...link} title={locale === 'zh' ? card.title : undefined} aria-label={locale === 'zh' ? copy('research.viewSource') + card.title : copy('research.viewSources')}>
          <Icon name={card.kind === 'web' ? 'compass' : 'book'} size={12}/>{number} · {card.kind === 'web' ? webUrl(card.href)?.hostname : <SourceText>{card.title}</SourceText>}
        </ReaderLink>)}</div>
    </li>)}</ol>
  </section></>
}

export function OutcomeAction({ turn, locked, onRetry }: {
  turn: ExplorationTurn
  locked: boolean
  onRetry: () => void
}) {
  const { t: copy } = useMessages()

  return turn.status === 'failed' ? <p className="wc-retry">{copy('research.conversationCouldNotBeLoaded')}{' '}<button type="button" disabled={locked} onClick={onRetry}>{copy('research.retry')}</button></p> : null
}

function searchState(search: WebSearch, turn: ExplorationTurn, locale: PublishedLocale = 'zh') {
  const { t: copy } = messagesFor(locale)

  if (search.status === 'searching') return turn.status === 'running' ? copy('research.searching') : copy('research.finished')
  if (search.status === 'failed') return copy('research.searchFailed')
  if (search.status === 'interrupted') return copy('research.stopped')
  return search.cards.length ? search.cards.length + copy('research.resultsLeading') : copy('research.noResults')
}

export function ResearchPanel({ turn, linkTo }: { turn: ExplorationTurn; linkTo: LinkTo }) {
  const { locale } = useReaderView()
  const { t: copy } = useMessages()
  const cardKinds = {
    answer: { title: copy('research.keyPoints'), icon: 'book' },
    character: { title: copy('research.characterProfile'), icon: 'user' },
    world: { title: copy('research.background'), icon: 'map' },
    timeline: { title: copy('research.timeline'), icon: 'clock' },
  } as const satisfies Record<string, { title: string; icon: IconName }>

  const searches = turn.research ?? []
  const cited = new Set(turn.cards.map(c => c.id))
  const local = turn.cards.filter(c => c.kind !== 'web' && citationLink(c, linkTo))
  const card = turn.artifact && Object.hasOwn(cardKinds, turn.artifact.kind) && cardKinds[turn.artifact.kind]
  return <section className="wc-research" aria-label={copy('research.sourcesConsulted')}>
    <header><span>{copy('research.researchActivity')}</span><h3><SourceText>{turn.question}</SourceText></h3></header>
    <ol className="wc-search-log">
      {local.length > 0 && <li><Icon name="book" size={15}/><details>
        <summary>{copy('research.sourcesFromTheWork')}{' '}<small>{local.length}{' '}{copy('research.sources')}</small></summary>
        <ul>{local.map(c => <li key={c.id}><ReaderLink {...citationLink(c, linkTo)}><SourceText>{c.title}</SourceText></ReaderLink></li>)}</ul>
      </details></li>}
      {searches.map((search, i) => <li key={search.id ?? i}>
        <Icon name="compass" size={15}/><div>
          <div className="wc-search-heading"><strong>{copy('research.webSearch')}</strong><small>{searchState(search, turn, locale)}</small></div>
          {search.query && <p className="wc-search-query"><SourceText>{search.query}</SourceText></p>}
          {search.cards.length > 0 && <details className="wc-search-results">
            <summary>{copy('research.viewSearchResults')}</summary>
            <ul>{search.cards.filter(c => c.kind === 'web' && webUrl(c.href)).map(c =>
              <li key={c.id}>{cited.has(c.id) && <small>{copy('research.cited')}</small>}<WebPreview card={c}/></li>)}</ul>
          </details>}
        </div>
      </li>)}
      {card && turn.status === 'completed' && <li><Icon name="check" size={15}/><strong>{copy('research.summarizedAs')}{card.title}</strong></li>}
    </ol>
  </section>
}
