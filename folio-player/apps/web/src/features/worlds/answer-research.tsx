import { Fragment } from 'react'
import { AnswerMedia } from './answer-gallery'
import { ViewportImage } from '../../lib/viewport-image'
import { useState } from 'react'
import { assertionLabel, explorationContentHref, type ExplorationCard, type ExplorationTurn } from '@anime/shared/exploration'
import { Icon } from '../post/icons'
import type { IconName } from '../post/icons'
import { AnswerActionBar, type SourceDrawerItem } from '../../components'
import './answer-research.css'

type LinkTo = (href: string) => string | undefined
type WebSearch = NonNullable<ExplorationTurn['research']>[number]

const cardKinds = {
  answer: { title: '要点整理', icon: 'book' },
  character: { title: '角色档案', icon: 'user' },
  world: { title: '背景设定', icon: 'map' },
  timeline: { title: '时间线', icon: 'clock' },
} as const satisfies Record<string, { title: string; icon: IconName }>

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

function dateLabel(value?: string) {
  if (!value) return undefined
  const time = new Date(value)
  if (!Number.isFinite(time.getTime())) return undefined
  return time.toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric' })
}

function WebPreview({ card }: { card: ExplorationCard }) {
  const url = webUrl(card.href)
  const image = webUrl(card.image)?.href
  const [failedImage, setFailedImage] = useState('')
  if (!url) return null
  const published = dateLabel(card.publishedAt)
  const retrieved = dateLabel(card.retrievedAt)
  return <a className="wc-web-source" href={url.href} target="_blank" rel="noopener noreferrer">
    {image && image !== failedImage && <ViewportImage src={image} width={104} height={88} alt=""
      loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedImage(image)}/>}
    <span className="wc-web-body"><span className="wc-web-publisher">{card.source || url.hostname}</span>
      <strong>{card.title}</strong>{card.text && <span className="wc-web-excerpt">{card.text}</span>}
      <span className="wc-web-meta">{url.hostname}
        {published ? <time dateTime={card.publishedAt}>发布于 {published}</time> :
          retrieved && <time dateTime={card.retrievedAt}>{retrieved} 查阅</time>}
      </span></span>
    <Icon name="forward" size={14}/>
  </a>
}

const localKinds: Record<string, string> = {
  character: '角色', person: '角色', scene: '场景', relation: '关系', evidence: '片段', chapter: '章节', work: '版本',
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
  const local = turn.cards?.filter(c => c.kind !== 'web') ?? []
  const hasExternalResearch = Boolean(
    turn.research?.length || turn.cards?.some(c => c.kind === 'web') || turn.artifact,
  )
  const showInspect = Boolean(onInspect && (hasExternalResearch || (!local.length && turn.cards?.length)))

  const sources: SourceDrawerItem[] = local.map(card => {
    const link = citationLink(card, linkTo)
    return {
      id: card.id,
      badge: assertionLabel(card) ?? localKinds[card.kind] ?? '片段',
      title: card.title,
      excerpt: card.text,
      href: link?.href,
      target: link && 'target' in link ? link.target : undefined,
      rel: link && 'rel' in link ? link.rel : undefined,
    }
  })

  const inspectLabel = local.length > 0
    ? '查证记录'
    : turn.cards?.length
      ? '看出处 · ' + turn.cards.length
      : '看出处'

  return (
    <AnswerActionBar
      className="wc-answer-foot"
      copyText={turn.answer || undefined}
      sources={sources}
      trailingIcon={<Icon name="forward" size={12} />}
      trailingAction={showInspect && onInspect ? (
        <button
          className="wc-open-research"
          type="button"
          aria-label={'看这次的出处：' + turn.question}
          onClick={event => onInspect(event.currentTarget)}
        >
          <Icon name="compass" size={13} />
          <span>{inspectLabel}</span>
          <Icon name="forward" size={11} />
        </button>
      ) : undefined}
    />
  )
}

export function CitedWebPages({ turn }: { turn: ExplorationTurn }) {
  const sources = turn.cards?.filter(c => c.kind === 'web' && webUrl(c.href))
  if (!sources?.length) return null
  return <section className="wc-web-pages" aria-label="回答引用的网页">
    <h3>这次引用的网页</h3>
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
  const cardsByID = new Map((turn.cards ?? []).map((card, index) => [card.id, { card, number: index + 1 }]))
  function paragraphCitations(paragraph: number) {
    const ids = new Set(turn.bindings?.filter(binding => binding.paragraph === paragraph).flatMap(binding => binding.cardIds))
    return [...ids].flatMap(id => {
      const source = cardsByID.get(id)
      const link = source && citationLink(source.card, linkTo)
      if (!source || !link) return []
      return [<sup key={id}>{' '}
        <a {...link} aria-label={'出处 ' + source.number + ' · ' + source.card.title}>[{source.number}]</a>
      </sup>]
    })
  }
  const liveMedia = new Map<number, NonNullable<ExplorationTurn['media']>>()
  for (const item of Array.isArray(turn.media) ? turn.media : []) {
    if (!item) continue
    const group = liveMedia.get(item.afterParagraph) ?? []
    group.push(item)
    liveMedia.set(item.afterParagraph, group)
  }
  const paragraph = turn.answer && ((turn.streamVersion === 1 || turn.outcome || Array.isArray(turn.media))
    ? answerParagraphs(turn.answer).map((text, index) =>
      <Fragment key={index}>
        <p className={paragraphClass}>{text}{paragraphCitations(index + 1)}</p>
        <AnswerMedia media={liveMedia.get(index + 1) ?? []} linkTo={linkTo}
          exposure={turn.liveMediaExposure ? { turn: turn.id, assets: turn.liveMediaExposure } : undefined}/>
      </Fragment>)
    : <p className={paragraphClass}>{turn.answer}</p>)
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
      ? item.label + ' 报道：' + item.text : item.text)
  const datedOnce = items.map((item, i) => item.text.startsWith(item.label) ? item.text : datedExcerpts[i])
  const covered = !turn.streamVersion && !turn.outcome &&
    [excerpts, datedExcerpts, datedOnce].some(rows => rows.join('\n') === turn.answer?.trim())
  return <>{!covered && paragraph}<section className={'wc-knowledge-card wc-k-' + artifact.kind} aria-label={kind.title}>
    <header><small><Icon name={kind.icon} size={14}/>{kind.title}</small><h3>{artifact.title}</h3></header>
    <ol>{items.map((item, i) => <li key={i}>
      <strong>{item.label}</strong><p>{item.text}</p>
      <div className="wc-item-citations">{item.sources.map(({ card, number, link }) =>
        <a key={card.id} {...link} title={card.title} aria-label={'查看出处：' + card.title}>
          <Icon name={card.kind === 'web' ? 'compass' : 'book'} size={12}/>{number} · {card.kind === 'web' ? webUrl(card.href)?.hostname : card.title}
        </a>)}</div>
    </li>)}</ol>
  </section></>
}

export function OutcomeAction({ turn, locked, onRetry }: {
  turn: ExplorationTurn
  locked: boolean
  onRetry: () => void
}) {
  return turn.status === 'failed' ? <p className="wc-retry">对话暂时加载不出来。 <button type="button" disabled={locked} onClick={onRetry}>重试</button></p> : null
}

function searchState(search: WebSearch, turn: ExplorationTurn) {
  if (search.status === 'searching') return turn.status === 'running' ? '搜索中' : '已结束'
  if (search.status === 'failed') return '搜索失败'
  if (search.status === 'interrupted') return '已停止'
  return search.cards.length ? search.cards.length + ' 条结果' : '未找到结果'
}

export function ResearchPanel({ turn, linkTo }: { turn: ExplorationTurn; linkTo: LinkTo }) {
  const searches = turn.research ?? []
  const cited = new Set(turn.cards.map(c => c.id))
  const local = turn.cards.filter(c => c.kind !== 'web' && citationLink(c, linkTo))
  const card = turn.artifact && Object.hasOwn(cardKinds, turn.artifact.kind) && cardKinds[turn.artifact.kind]
  return <section className="wc-research" aria-label="这次查过的出处">
    <header><span>这次查了什么</span><h3>{turn.question}</h3></header>
    <ol className="wc-search-log">
      {local.length > 0 && <li><Icon name="book" size={15}/><details>
        <summary>作品里的出处 <small>{local.length} 处</small></summary>
        <ul>{local.map(c => <li key={c.id}><a {...citationLink(c, linkTo)}>{c.title}</a></li>)}</ul>
      </details></li>}
      {searches.map((search, i) => <li key={search.id ?? i}>
        <Icon name="compass" size={15}/><div>
          <div className="wc-search-heading"><strong>联网搜索</strong><small>{searchState(search, turn)}</small></div>
          {search.query && <p className="wc-search-query">{search.query}</p>}
          {search.cards.length > 0 && <details className="wc-search-results">
            <summary>查看搜索结果</summary>
            <ul>{search.cards.filter(c => c.kind === 'web' && webUrl(c.href)).map(c =>
              <li key={c.id}>{cited.has(c.id) && <small>已引用</small>}<WebPreview card={c}/></li>)}</ul>
          </details>}
        </div>
      </li>)}
      {card && turn.status === 'completed' && <li><Icon name="check" size={15}/><strong>已整理为{card.title}</strong></li>}
    </ol>
  </section>
}
