import { useEffect, useRef, useState } from 'react'
import { canResizeImage, imageUrl, imageVariant, leadWidths } from '../../lib/images'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import type { discoverHome } from './discover'
import { titleSize, homeDiscovery, type HomeUpdates } from './home-agent'
import { WeeklySection } from './weekly-section'
import { EpisodeWatchButton } from './episode-watch-entry'
import { workRoleplayLinks } from './roleplay-status'
import type { LatestUpdate } from './latest-updates'
import { consumeInitialHomeSearch, type InitialHomeSearch } from './home-search-handoff'

export type FeedView = 'all' | 'featured'

type VerifiedCastLink = { href: string; episode: number }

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
  return /^\/work\/([a-z0-9-]+)(?:\/|$)/.exec(href)?.[1]
}

function characterSlugFromHref(href: string) {
  return /^\/work\/[a-z0-9-]+\/character\/([a-z0-9-]+)$/.exec(href)?.[1]
}

function includesQuery(query: string, fields: (string | undefined)[]) {
  if (!query) return true
  return fields.some(field => field?.toLocaleLowerCase().includes(query))
}

export function homeFilterState(
  page: Awaited<ReturnType<typeof discoverHome>>,
  updates: HomeUpdates,
  view: FeedView,
  rawQuery: string,
) {
  const discovery = homeDiscovery(page, updates)
  const { agent, hasLatest, recent, feature } = discovery
  const portraits = page.portraits ?? []
  const covers = page.covers ?? []
  const scenes = page.scenes ?? []
  const latestItems = updates.latest ?? []
  const portraitSources = page.portraitSources ?? {}
  const normalizedQuery = rawQuery.trim().toLocaleLowerCase()
  const isSearching = Boolean(normalizedQuery)
  const inFeaturedView = view === 'featured' && Boolean(feature)

  const portraitByWork = new Map<string, (typeof portraits)[number]>()
  for (const person of portraits) {
    const slug = person.workSlug ?? workSlugFromHref(person.href)
    if (slug && !portraitByWork.has(slug)) portraitByWork.set(slug, person)
  }

  const workCardBySlug = new Map<string, (typeof covers)[number]>()
  for (const card of [...(page.featured ?? []), ...covers]) {
    if (card?.slug && !workCardBySlug.has(card.slug)) workCardBySlug.set(card.slug, card)
  }

  const characterTermsForWork = (slug?: string) => {
    if (!slug) return []
    const terms: string[] = []
    const card = workCardBySlug.get(slug)
    if (card?.characters) terms.push(...card.characters)
    const source = portraitSources[slug]
    if (source?.characters) terms.push(...source.characters.map(c => c.name))
    const portrait = portraitByWork.get(slug)
    if (portrait) terms.push(portrait.title, portrait.subtitle)
    return terms
  }

  const agentWorkSlug = agent.episode?.work ?? workSlugFromHref(agent.href)
  const leadPortrait = agentWorkSlug ? portraitByWork.get(agentWorkSlug) : undefined
  const agentMatches = includesQuery(normalizedQuery, [
    agent.heading,
    agent.description,
    agent.context,
    ...characterTermsForWork(agentWorkSlug),
  ])
  const showAgent = !inFeaturedView && (!isSearching || agentMatches)

  const matchingRecent = recent.filter(item =>
    includesQuery(normalizedQuery, [
      item.title,
      item.episode.hook,
      ...characterTermsForWork(item.episode.work),
    ]),
  )
  const visibleRecent = inFeaturedView ? [] : (isSearching ? matchingRecent : recent)

  const shownEpisodeWorks = new Set<string>()
  if (showAgent && agentWorkSlug) shownEpisodeWorks.add(agentWorkSlug)
  for (const item of visibleRecent) shownEpisodeWorks.add(item.episode.work)

  const featureWorkSlug = feature ? (feature.episode?.work ?? workSlugFromHref(feature.href)) : undefined
  const featureMatches = Boolean(feature) && includesQuery(normalizedQuery, [
    feature?.title,
    feature?.description,
    ...characterTermsForWork(featureWorkSlug),
  ])
  const showFeatureLead = Boolean(feature) && (
    !isSearching || (featureMatches && (inFeaturedView || !featureWorkSlug || !shownEpisodeWorks.has(featureWorkSlug)))
  )

  const matchingCompanions = (feature?.companions ?? []).filter(work =>
    includesQuery(normalizedQuery, [
      work.title,
      work.edition,
      work.intro,
      ...characterTermsForWork(work.slug),
    ]) && (inFeaturedView || !shownEpisodeWorks.has(work.slug)),
  )
  const visibleCompanions = feature ? (isSearching ? matchingCompanions : feature.companions) : []
  const showFeatureSection = Boolean(feature) && (!isSearching || showFeatureLead || visibleCompanions.length > 0)

  const shownAllWorks = new Set<string>(shownEpisodeWorks)
  if (showFeatureLead && featureWorkSlug) shownAllWorks.add(featureWorkSlug)
  for (const work of visibleCompanions) shownAllWorks.add(work.slug)

  const visibleCovers = inFeaturedView
    ? []
    : isSearching
      ? covers.filter(w =>
          !shownAllWorks.has(w.slug) &&
          includesQuery(normalizedQuery, [w.title, w.edition, w.intro, ...characterTermsForWork(w.slug)]),
        )
      : covers

  const visibleScenes = inFeaturedView
    ? []
    : isSearching
      ? scenes.filter(scene =>
          includesQuery(normalizedQuery, [
            scene.title,
            scene.work,
            scene.place,
            ...characterTermsForWork(workSlugFromHref(scene.href)),
          ]),
        )
      : scenes

  const featuredWorkSlugs = new Set<string>()
  if (featureWorkSlug) featuredWorkSlugs.add(featureWorkSlug)
  for (const work of feature?.companions ?? []) featuredWorkSlugs.add(work.slug)

  const visibleDockPortraits = portraits.filter(person => {
    const slug = person.workSlug ?? workSlugFromHref(person.href)
    if (inFeaturedView && isSearching && (!slug || !featuredWorkSlugs.has(slug))) return false
    return includesQuery(normalizedQuery, [person.title, person.subtitle, person.work])
  })

  const matchedCharacterCount = isSearching ? visibleDockPortraits.length : 0
  const matchedContentCount = isSearching
    ? (showAgent ? 1 : 0) +
      visibleRecent.length +
      (showFeatureLead ? 1 : 0) +
      visibleCompanions.length +
      visibleCovers.length +
      visibleScenes.length
    : 0

  return {
    agent,
    hasLatest,
    recent,
    feature,
    portraits,
    latestItems,
    portraitByWork,
    leadPortrait,
    normalizedQuery,
    isSearching,
    inFeaturedView,
    showAgent,
    visibleRecent,
    showFeatureLead,
    visibleCompanions,
    showFeatureSection,
    visibleCovers,
    visibleScenes,
    visibleDockPortraits,
    matchedCharacterCount,
    matchedContentCount,
    totalMatches: matchedCharacterCount + matchedContentCount,
  }
}

export function HomeDiscovery({ page, updates, staticPage, searchControl }: {
  page: Awaited<ReturnType<typeof discoverHome>>
  updates: HomeUpdates
  staticPage?: boolean
  searchControl?: {
    query: string
    setQuery: (value: string) => void
    view: FeedView
    setView: (value: FeedView) => void
    initialSearch?: InitialHomeSearch
  }
}) {
  const [fallbackInitial] = useState<InitialHomeSearch | undefined>(() =>
    staticPage || searchControl ? undefined : consumeInitialHomeSearch(),
  )
  const [localQuery, setLocalQuery] = useState(() => fallbackInitial?.value ?? '')
  const [localView, setLocalView] = useState<FeedView>('all')
  const query = searchControl ? searchControl.query : localQuery
  const setQuery = searchControl ? searchControl.setQuery : setLocalQuery
  const view = searchControl ? searchControl.view : localView
  const setView = searchControl ? searchControl.setView : setLocalView
  const initialSearch = searchControl ? searchControl.initialSearch : fallbackInitial
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (staticPage || !initialSearch?.focused) return
    const input = searchInputRef.current
    if (!input) return
    input.focus({ preventScroll: true })
    if (initialSearch.start !== null && initialSearch.end !== null) {
      try {
        input.setSelectionRange(initialSearch.start, initialSearch.end)
      } catch {}
    }
  }, [staticPage, initialSearch])

  const state = homeFilterState(page, updates, view, query)
  const {
    agent, hasLatest, recent, feature, portraits, latestItems, portraitByWork, leadPortrait,
    isSearching, inFeaturedView, showAgent, visibleRecent, showFeatureLead, visibleCompanions,
    showFeatureSection, visibleDockPortraits, matchedCharacterCount, matchedContentCount, totalMatches,
  } = state

  const latestSignature = latestItems.map(item => `${item.work}:${item.chapter}:${item.revision}`).join('|')
  const [verified, setVerified] = useState<{
    page: typeof page
    signature: string
    links: Map<string, VerifiedCastLink>
  }>()

  useEffect(() => {
    if (staticPage || portraits.length === 0) return
    const controller = new AbortController()
    const latestByWork = new Map<string, LatestUpdate>()
    for (const item of latestItems) {
      if (!latestByWork.has(item.work)) latestByWork.set(item.work, item)
    }

    const sources = page.portraitSources ?? {}
    const targets = portraits
      .map(person => {
        const workSlug = person.workSlug ?? workSlugFromHref(person.href)
        const charSlug = person.slug ?? characterSlugFromHref(person.href)
        if (!workSlug || !charSlug) return null
        const source = sources[workSlug]
        const chapters = [...(source?.chapters ?? [])]
        const latestEp = latestByWork.get(workSlug)
        if (latestEp) {
          const existingIndex = chapters.findIndex(c => c.slug === latestEp.chapter)
          if (existingIndex >= 0) chapters.splice(existingIndex, 1)
          chapters.push({ slug: latestEp.chapter, episode: latestEp.episode })
        }
        if (chapters.length === 0) return null
        const characters = source?.characters?.length
          ? source.characters
          : [{ slug: charSlug, name: person.title }]
        return { href: person.href, workSlug, charSlug, chapters, characters }
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)

    if (targets.length === 0) return

    const collected = new Map<string, VerifiedCastLink>()
    void Promise.all(
      targets.map(async target => {
        const links = await workRoleplayLinks(
          target.workSlug,
          target.chapters,
          target.characters,
          controller.signal,
          undefined,
          [target.charSlug],
        )
        if (controller.signal.aborted) return
        const match = links.get(target.charSlug)
        if (!match) return
        collected.set(target.href, match)
        setVerified({ page, signature: latestSignature, links: new Map(collected) })
      }),
    )

    return () => controller.abort()
  }, [staticPage, page, portraits, latestItems, latestSignature])

  const activeVerified = verified && verified.page === page && verified.signature === latestSignature
    ? verified.links
    : undefined

  const showCommunityTop = portraits.length > 0 || hasLatest
  const showSegmented = recent.length > 0 && Boolean(feature)

  const matchParts: string[] = []
  if (matchedCharacterCount > 0) matchParts.push(`${matchedCharacterCount} 位角色`)
  if (matchedContentCount > 0) matchParts.push(`${matchedContentCount} 项内容`)

  return <div className="folio-home-community" data-view={view}>
    {showCommunityTop && (
      <div className="folio-community-bar">
        <div className="folio-community-head">
          <p className="folio-community-prompt">看完这一集，找谁聊聊？</p>
          <div className="folio-community-tools">
            <form className="folio-home-search" action="/works" method="get" role="search">
              <input
                ref={searchInputRef}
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

        {visibleDockPortraits.length > 0 && (
          <nav className="folio-char-dock" aria-label="选角色直接聊">
            {visibleDockPortraits.map(person => {
              const verifiedLink = activeVerified?.get(person.href)
              const targetHref = verifiedLink?.href ?? person.href
              return (
                <a className="folio-char-pill" href={targetHref} key={person.href}>
                  <span className="folio-char-ring" data-live={verifiedLink ? 'true' : undefined}>
                    <span className="folio-char-ring-inner">
                      {person.image ? (
                        <HomeArt reference={person.image} width={240} sizes="64px" high staticPage={staticPage} />
                      ) : (
                        <span className="folio-char-fallback" aria-hidden="true">{person.title.slice(0, 1)}</span>
                      )}
                    </span>
                  </span>
                  <strong>{person.title}</strong>
                  <span>{verifiedLink ? `聊第 ${verifiedLink.episode} 集` : person.work}</span>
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

        {isSearching && (
          <div className="folio-search-banner" role="status" data-result-count={totalMatches}>
            <span>
              {totalMatches > 0
                ? `${inFeaturedView ? '编辑精选' : '首页'}匹配 ${matchParts.join('、')}`
                : `${inFeaturedView ? '编辑精选' : '首页'}未找到「${query.trim()}」`}
            </span>
            <div>
              <a href={'/works?q=' + encodeURIComponent(query.trim())}>
                在全部作品与角色中搜「{query.trim()}」
              </a>
              <button type="button" onClick={() => setQuery('')}>清除</button>
            </div>
          </div>
        )}

        {isSearching && totalMatches === 0 && (
          <p className="folio-filter-empty">
            当前视图下没有匹配结果。可以按回车搜索全部作品与角色，或清除关键词。
          </p>
        )}
      </div>
    )}

    <section
      className="folio-agent"
      data-size={titleSize(agent.heading)}
      aria-labelledby="home-agent-heading"
      data-latest={hasLatest || undefined}
      hidden={!showAgent}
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
      hidden={inFeaturedView || (isSearching && visibleRecent.length === 0)}
    >
      <div className="folio-feed-head">
        <h2 id="latest-updates-heading">最近可聊</h2>
        <span className="folio-feed-count">{visibleRecent.length} 部新更</span>
      </div>
      <ul className="folio-latest-list">
        {visibleRecent.map(item => {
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
                <a className="folio-latest-cast" href={activeVerified?.get(cast.href)?.href ?? cast.href} aria-label={cast.title}>
                  <span className="folio-mini-av"><HomeArt reference={cast.image} width={240} sizes="24px" staticPage={staticPage} /></span>
                  <span>{cast.title}</span>
                </a>
              )}
            </div>
          </li>
        })}
      </ul>
    </section>}

    {feature && <section className="folio-feature" aria-labelledby="featured-heading" hidden={!showFeatureSection}>
      <div className="folio-feed-head folio-feature-head">
        <h2 id="featured-heading">精选作品</h2>
        <a href="/works">浏览全部作品</a>
      </div>
      <div className="folio-feature-grid">
        {showFeatureLead && (
          <article className="folio-lead">
            <div className="folio-lead-media">
              <HomeArt reference={feature.image} width={800}
                sizes={visibleCompanions.length ? '(max-width: 650px) 100vw, min(48vw, 620px)' : 'min(100vw, 1280px)'}
                className="folio-art" high={!agent.image} staticPage={staticPage} />
            </div>
            <div className="folio-copy">
              <h3><a href={feature.href}>{feature.title}</a></h3>
              {feature.description && <p>{feature.description}</p>}
              {feature.episode ? <EpisodeWatchButton target={feature.episode} className="folio-agent-action" staticPage={staticPage} />
                : <a className="folio-agent-action" href={feature.href}>{feature.action}</a>}
            </div>
          </article>
        )}
        {visibleCompanions.length > 0 && <div className="folio-companions">
          {visibleCompanions.map(work => <a href={work.href} key={work.slug}>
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

    {!isSearching && !inFeaturedView && <WeeklySection updates={page.weekly} roleplay={updates.latest} />}
  </div>
}
