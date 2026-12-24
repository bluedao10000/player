import { useState } from 'react'
import { canResizeImage, imageUrl, imageVariant, leadWidths } from '../../lib/images'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import type { discoverHome } from './discover'
import { titleSize, homeDiscovery, type HomeUpdates } from './home-agent'
import { WeeklySection } from './weekly-section'
import { EpisodeWatchButton, watchEpisodeHref } from './episode-watch-entry'
import type { LatestUpdate } from './latest-updates'

type FeedView = 'all' | 'featured'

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

function workSlugFromHref(href: string) {
  const match = /^\/work\/([a-z0-9-]+)\//.exec(href)
  return match?.[1]
}

export function HomeDiscovery({ page, updates, staticPage }: {
  page: Awaited<ReturnType<typeof discoverHome>>
  updates: HomeUpdates
  staticPage?: boolean
}) {
  const [view, setView] = useState<FeedView>('all')
  const [query, setQuery] = useState('')
  const { agent, hasLatest, recent, feature } = homeDiscovery(page, updates)
  const portraits = page.portraits ?? []
  const latestItems = updates.latest ?? []

  const latestByWork = new Map<string, LatestUpdate>()
  for (const item of latestItems) {
    if (!latestByWork.has(item.work)) latestByWork.set(item.work, item)
  }

  const portraitByWork = new Map<string, (typeof portraits)[number]>()
  for (const person of portraits) {
    const slug = workSlugFromHref(person.href)
    if (slug && !portraitByWork.has(slug)) portraitByWork.set(slug, person)
  }

  const normalizedQuery = query.trim().toLocaleLowerCase()
  const matchesQuery = (...fields: (string | undefined)[]) =>
    !normalizedQuery || fields.some(field => field?.toLocaleLowerCase().includes(normalizedQuery))

  const leadPortrait = agent.episode ? portraitByWork.get(agent.episode.work) : undefined
  const filteredRecent = recent.filter(item => {
    const cast = portraitByWork.get(item.episode.work)
    return matchesQuery(item.title, item.episode.hook, cast?.title)
  })
  const leadMatches = matchesQuery(agent.heading, agent.description, leadPortrait?.title)
  const showCommunityTop = portraits.length > 0 || hasLatest
  const showSegmented = !staticPage && (recent.length > 0 && Boolean(feature))

  return <div className="folio-home-community" data-view={view}>
    {showCommunityTop && (
      <div className="folio-community-bar">
        <div className="folio-community-head">
          <p className="folio-community-prompt">看完这一集，找谁聊聊？</p>
          <div className="folio-community-tools">
            <form className="folio-home-search" action="/works" method="get" role="search">
              <input
                type="search"
                name="q"
                value={query}
                onChange={event => setQuery(event.currentTarget.value)}
                maxLength={80}
                placeholder="搜番剧或角色名…"
                aria-label="搜索番剧或角色"
              />
            </form>
            {portraits.length > 0 && <a className="folio-community-more" href="/characters">全部角色</a>}
          </div>
        </div>

        {portraits.length > 0 && (
          <nav className="folio-char-dock" aria-label="选角色直接聊">
            {portraits.map(person => {
              const slug = workSlugFromHref(person.href)
              const episode = slug ? latestByWork.get(slug) : undefined
              const targetHref = episode ? watchEpisodeHref(episode) : person.href
              return (
                <a className="folio-char-pill" href={targetHref} key={person.href}>
                  <span className="folio-char-ring" data-live={episode ? 'true' : undefined}>
                    <span className="folio-char-ring-inner">
                      {person.image ? (
                        <HomeArt reference={person.image} width={240} sizes="64px" high staticPage={staticPage} />
                      ) : (
                        <span className="folio-char-fallback" aria-hidden="true">{person.title.slice(0, 1)}</span>
                      )}
                    </span>
                  </span>
                  <strong>{person.title}</strong>
                  <span>{episode ? `聊第 ${episode.episode} 集` : person.work}</span>
                </a>
              )
            })}
          </nav>
        )}

        {showSegmented && (
          <div className="folio-seg-bar">
            <div className="folio-seg" role="tablist" aria-label="切换首页视角">
              <button
                type="button"
                role="tab"
                aria-selected={view === 'all'}
                onClick={() => setView('all')}
              >
                刚更新可聊
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === 'featured'}
                onClick={() => setView('featured')}
              >
                编辑精选
              </button>
            </div>
            <span className="folio-seg-count">{latestItems.length} 个可聊分集</span>
          </div>
        )}

        {normalizedQuery && (
          <div className="folio-search-banner" role="status">
            <span>
              首页匹配 {(leadMatches ? 1 : 0) + filteredRecent.length} 个分集
            </span>
            <div>
              <a href={'/works?q=' + encodeURIComponent(query.trim())}>
                去全部 {page.total || ''} 部作品中搜「{query.trim()}」
              </a>
              <button type="button" onClick={() => setQuery('')}>清除</button>
            </div>
          </div>
        )}
      </div>
    )}

    <section
      className="folio-agent"
      data-size={titleSize(agent.heading)}
      aria-labelledby="home-agent-heading"
      data-latest={hasLatest || undefined}
      hidden={(view === 'featured' && Boolean(feature)) || (Boolean(normalizedQuery) && !leadMatches)}
    >
      <div className="folio-agent-art" aria-hidden="true" />
      {agent.image && <a className="folio-agent-cover" href={agent.href} aria-label={`${agent.heading} ${agent.accent}`}>
        <HomeArt reference={agent.image} width={800} sizes="(max-width: 650px) 94vw, min(52vw, 660px)" high staticPage={staticPage} />
      </a>}
      <div className="folio-agent-copy">
        {agent.label && <p className="folio-agent-label">{agent.label}</p>}
        <h1 id="home-agent-heading">{agent.episode ? <a href={agent.href}>{agent.heading}<span>{agent.accent}</span></a>
          : <>{agent.heading}<span>{agent.accent}</span></>}</h1>
        {agent.description && <p className="folio-agent-description">{agent.description}</p>}
        {leadPortrait && (
          <div className="folio-agent-cast">
            {leadPortrait.image && (
              <span className="folio-mini-av">
                <HomeArt reference={leadPortrait.image} width={240} sizes="32px" staticPage={staticPage} />
              </span>
            )}
            <p><strong>{leadPortrait.title}</strong> · {leadPortrait.subtitle}</p>
          </div>
        )}
        {agent.context && <p className="folio-agent-context" id="home-agent-context">{agent.context}</p>}
        {agent.episode ? <EpisodeWatchButton target={agent.episode} className="folio-agent-action" staticPage={staticPage} />
          : <a className="folio-agent-action" href={agent.href}
              aria-describedby={agent.context ? 'home-agent-context' : undefined}>{agent.action}</a>}
      </div>
    </section>

    {recent.length > 0 && <section
      className="folio-latest"
      aria-labelledby="latest-updates-heading"
      hidden={view === 'featured' && Boolean(feature)}
    >
      <div className="folio-feed-head">
        <h2 id="latest-updates-heading">最近可聊</h2>
        <span className="folio-feed-count">{filteredRecent.length} 部新更</span>
      </div>
      {filteredRecent.length > 0 ? (
        <ul className="folio-latest-list">
          {filteredRecent.map(item => {
            const cast = portraitByWork.get(item.episode.work)
            return <li key={item.key}>
              <a className="folio-latest-card" href={item.href}>
                <div className="folio-latest-cover"><HomeArt reference={item.image} width={360} sizes="(max-width: 680px) 92vw, (max-width: 1050px) 45vw, 380px" staticPage={staticPage} /></div>
                <div className="folio-latest-body">
                  <div className="folio-latest-meta">
                    <strong>{item.title}</strong>
                    <span>第 {item.episode.episode} 集</span>
                  </div>
                  <p className="folio-latest-hook">{item.episode.hook ?? '看完这一集，挑一幕意难平的剧情，找当时的角色聊聊。'}</p>
                </div>
              </a>
              <div className="folio-latest-foot">
                <EpisodeWatchButton target={item.episode} className="folio-latest-button" staticPage={staticPage} />
                {cast?.image && (
                  <a className="folio-latest-cast" href={cast.href} aria-label={cast.title}>
                    <span className="folio-mini-av"><HomeArt reference={cast.image} width={240} sizes="24px" staticPage={staticPage} /></span>
                    <span>{cast.title}</span>
                  </a>
                )}
              </div>
            </li>
          })}
        </ul>
      ) : (
        <p className="folio-filter-empty">当前筛选下没有匹配分集，可以清除关键词或前往作品目录查找。</p>
      )}
    </section>}

    {feature && <section className="folio-feature" aria-labelledby="featured-heading">
      <div className="folio-feed-head folio-feature-head">
        <h2 id="featured-heading">精选作品</h2>
        <a href="/works">浏览全部作品</a>
      </div>
      <div className="folio-feature-grid">
        <article className="folio-lead">
          <div className="folio-lead-media">
            <HomeArt reference={feature.image} width={800}
              sizes={feature.companions.length ? '(max-width: 650px) 100vw, min(48vw, 620px)' : 'min(100vw, 1280px)'}
              className="folio-art" high={!agent.image} staticPage={staticPage} />
          </div>
          <div className="folio-copy">
            <h3><a href={feature.href}>{feature.title}</a></h3>
            {feature.description && <p>{feature.description}</p>}
            {feature.episode ? <EpisodeWatchButton target={feature.episode} className="folio-agent-action" staticPage={staticPage} />
              : <a className="folio-agent-action" href={feature.href}>{feature.action}</a>}
          </div>
        </article>
        {feature.companions.length > 0 && <div className="folio-companions">
          {feature.companions.map(work => <a href={work.href} key={work.slug}>
            <div className="folio-companion-media">
              <HomeArt reference={work.image} width={480} sizes="(max-width: 650px) calc(50vw - 20px), min(28vw, 340px)"
                className="folio-art" staticPage={staticPage} />
            </div>
            <div className="folio-companion-copy">
              <small>{work.edition}</small>
              <strong>{work.title}</strong>
            </div>
          </a>)}
        </div>}
      </div>
    </section>}

    <WeeklySection updates={page.weekly} roleplay={updates.latest} />
  </div>
}
