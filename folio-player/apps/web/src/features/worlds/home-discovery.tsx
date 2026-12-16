import { canResizeImage, imageUrl, imageVariant, leadWidths } from '../../lib/images'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import type { discoverHome } from './discover'
import { useEffect, useRef } from 'react'
import { track } from '../analytics/events'
import { titleSize, homeDiscovery, type HomeUpdates } from './home-agent'
import { WeeklySection } from './weekly-section'
import { EpisodeWatchButton } from './episode-watch-entry'

function HomeArt({ reference, width, sizes, high, className, staticPage }: {
  reference?: string | null
  width: number
  sizes: string
  high?: boolean
  className?: string
  staticPage?: boolean
}) {
  const widths = width === 800 ? leadWidths : [240, width, 640]
  if (!staticPage) return <ResponsiveArtwork alt="" reference={reference} widths={widths} sizes={sizes}
    fetchPriority={high ? 'high' : undefined} className={className} />
  const src = imageUrl(reference)
  if (!src) return null
  const srcSet = canResizeImage(src) ? widths.map(size => `${imageVariant(src, size)} ${size}w`).join(', ') : undefined
  return <img alt="" className={className} src={imageVariant(src, width)} srcSet={srcSet} sizes={srcSet ? sizes : undefined}
    decoding="async" loading={high ? 'eager' : 'lazy'} fetchPriority={high ? 'high' : undefined} />
}

export function HomeDiscovery({ page, updates, staticPage }: {
  page: Awaited<ReturnType<typeof discoverHome>>
  updates: HomeUpdates
  staticPage?: boolean
}) {
  const { agent, hasLatest, recent, feature } = homeDiscovery(page, updates)
  const seen = useRef('')
  const hero = agent.episode?.href
  useEffect(() => {
    if (hero && seen.current !== hero) {
      seen.current = hero
      track('hero_impression', hero)
    }
  }, [hero])
  return <>
    <section className="folio-agent" data-size={titleSize(agent.heading)} aria-labelledby="home-agent-heading" data-latest={hasLatest || undefined}>
      <div className="folio-agent-art" aria-hidden="true" />
      {agent.image && <a className="folio-agent-cover" href={agent.href} aria-label={`${agent.heading} ${agent.accent}`}>
        <HomeArt reference={agent.image} width={800} sizes="(max-width: 650px) 85vw, min(72vw, 920px)" high staticPage={staticPage} />
      </a>}
      <div className="folio-agent-copy">
        {agent.label && <p className="folio-agent-label">{agent.label}</p>}
        <h1 id="home-agent-heading">{agent.episode ? <a href={agent.href}>{agent.heading}<span>{agent.accent}</span></a>
          : <>{agent.heading}<span>{agent.accent}</span></>}</h1>
        {agent.description && <p className="folio-agent-description">{agent.description}</p>}
        {agent.context && <p className="folio-agent-context" id="home-agent-context">{agent.context}</p>}
        {agent.episode ? <EpisodeWatchButton target={agent.episode} hero className="folio-agent-action" staticPage={staticPage} />
          : <a className="folio-agent-action" href={agent.href}
              aria-describedby={agent.context ? 'home-agent-context' : undefined}>{agent.action}</a>}
      </div>
    </section>
    {recent.length > 0 && <section className="folio-latest" aria-labelledby="latest-updates-heading">
      <h2 id="latest-updates-heading">最近可聊</h2>
      <ul className="folio-latest-list">
        {recent.map(item => <li key={item.key}>
          <a className="folio-latest-card" href={item.href}>
            <div className="folio-latest-cover"><HomeArt reference={item.image} width={360} sizes="210px" staticPage={staticPage} /></div>
            <strong>{item.title}</strong>
            <span>第 {item.episode.episode} 集</span>
          </a>
          <EpisodeWatchButton target={item.episode} className="folio-latest-button" staticPage={staticPage} />
        </li>)}
      </ul>
    </section>}
    {feature && <section className="folio-feature" aria-labelledby="featured-heading">
      <h2 id="featured-heading">精选作品</h2>
      <article className="folio-lead">
        <HomeArt reference={feature.image} width={800}
          sizes={feature.companions.length ? '(max-width: 650px) 100vw, min(68vw, 884px)' : 'min(100vw, 1280px)'}
          className="folio-art" high={!agent.image} staticPage={staticPage} />
        <div className="folio-copy">
          <h3><a href={feature.href}>{feature.title}</a></h3>
          {feature.description && <p>{feature.description}</p>}
          {feature.episode ? <EpisodeWatchButton target={feature.episode} className="folio-agent-action" staticPage={staticPage} />
            : <a className="folio-agent-action" href={feature.href}>{feature.action}</a>}
        </div>
      </article>
      {feature.companions.length > 0 && <div className="folio-companions">
        {feature.companions.map(work => <a href={work.href} key={work.slug}>
          <HomeArt reference={work.image} width={480} sizes="(max-width: 650px) calc(50vw - 20px), min(30vw, 384px)"
            className="folio-art" staticPage={staticPage} />
          <div><small>{work.edition}</small><strong>{work.title}</strong></div>
        </a>)}
      </div>}
    </section>}
    <WeeklySection updates={page.weekly} roleplay={updates.latest} />
  </>
}
