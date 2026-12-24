import { useEffect, useState } from 'react'
import { thumbnailWidths } from '../../lib/images'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { Layout, SectionHeader } from '../post/design'
import { Icon } from '../post/icons'
import type {
  DiscoverCard,
  Directory,
  Portrait,
  discoverDirectory,
  discoverHome,
  discoverySearch,
} from './discover'
import { HomeDiscovery, homeFilterState, type FeedView } from './home-discovery'
import { consumeInitialHomeSearch, readLiveHomeSearch, type InitialHomeSearch } from './home-search-handoff'
import { useLatestUpdates } from './use-latest-updates'
import './discover.css'
import './home-agent.css'

const stripSizes = '(max-width: 650px) 42vw, (max-width: 920px) 22vw, min(16vw, 200px)'
const sceneSizes = '(max-width: 650px) 100vw, min(50vw, 632px)'

function DiscoverImage({ reference, sizes, widths = thumbnailWidths, loading = 'lazy', ...imgProps }: {
  reference: string | null | undefined
  sizes?: string
  widths?: readonly number[]
  className?: string
  loading?: 'lazy' | 'eager'
  fetchPriority?: 'high' | 'low'
}) {
  return <ResponsiveArtwork alt="" {...imgProps} reference={reference} sizes={sizes}
    loading={loading} widths={widths} />
}

function WorkTile({ work, sizes }: { work: DiscoverCard; sizes?: string }) {
  return (
    <a className="folio-tile" href={work.href}>
      <div className="folio-cover">
        <DiscoverImage reference={work.image} sizes={sizes} loading="lazy" />
      </div>
      <small>{work.edition}</small>
      <strong>{work.title}</strong>
      <p>{work.chapters} 集</p>
    </a>
  )
}
function PortraitTile({ person, sizes }: { person: Portrait; sizes?: string }) {
  return (
    <a className="folio-person" href={person.href}>
      <div className="folio-portrait">
        {person.image ? (
          <DiscoverImage reference={person.image} sizes={sizes} loading="lazy" />
        ) : (
          <Icon name="people" size={36} />
        )}
      </div>
      <small>{person.work}</small>
      <strong>{person.title}</strong>
      <p>{person.subtitle}</p>
    </a>
  )
}
export function DiscoverHome({
  page,
}: {
  page: Awaited<ReturnType<typeof discoverHome>>
}) {
  const updates = useLatestUpdates(page)
  const [mountSearch] = useState<InitialHomeSearch | undefined>(() => consumeInitialHomeSearch())
  const [preHydrateSearch] = useState<InitialHomeSearch | undefined>(() => mountSearch ? undefined : readLiveHomeSearch())
  const [query, setQuery] = useState(() => mountSearch?.value ?? '')
  const [view, setView] = useState<FeedView>('all')
  useEffect(() => {
    if (preHydrateSearch?.value) setQuery(current => current || preHydrateSearch.value)
  }, [preHydrateSearch])
  const initialSearch = mountSearch ?? preHydrateSearch
  const { isSearching, inFeaturedView, visibleCovers, visibleScenes } = homeFilterState(page, updates, view, query)

  return (
    <Layout active="discover">
      <HomeDiscovery
        page={page}
        updates={updates}
        searchControl={{ query, setQuery, view, setView, initialSearch }}
      />
      {!inFeaturedView && (!isSearching || visibleCovers.length > 0) && (
        <section className="folio-section" id="world">
          <SectionHeader href="/works" link={'全部 ' + page.total + ' 部作品'}>
            挑部作品
          </SectionHeader>
          {visibleCovers.length > 0 ? (
            <div className="folio-strip">
              {visibleCovers.map((w) => (
                <WorkTile work={w} sizes={stripSizes} key={w.href} />
              ))}
            </div>
          ) : (
            <a href="/works">全部作品</a>
          )}
        </section>
      )}
      {!inFeaturedView && !isSearching && page.portraits.length > 0 && (
        <section className="folio-section">
          <SectionHeader href="/characters" link="全部角色">
            认识角色
          </SectionHeader>
          <div className="folio-strip">
            {page.portraits.map((p) => (
              <PortraitTile person={p} sizes={stripSizes} key={p.href} />
            ))}
          </div>
        </section>
      )}
      {!inFeaturedView && visibleScenes.length > 0 && (
        <section className="folio-section">
          <SectionHeader>剧情片段</SectionHeader>
          <div className="folio-scenes">
            {visibleScenes.map((scene) => (
              <a href={scene.href} key={scene.href}>
                <DiscoverImage reference={scene.image} sizes={sceneSizes} loading="lazy" />
                <div>
                  <small>
                    {scene.work} · {scene.place}
                  </small>
                  <strong>{scene.title}</strong>
                </div>
              </a>
            ))}
          </div>
        </section>
      )}
    </Layout>
  )
}
const titles = {
  works: '作品目录',
  characters: '角色图鉴',
}
export function DirectoryPage({
  kind,
  page,
  search,
}: {
  kind: Directory
  page: Awaited<ReturnType<typeof discoverDirectory>>
  search: ReturnType<typeof discoverySearch>
}) {
  const { groups, options } = page
  const isWorks = kind === 'works'
  const portraits = groups
    .flatMap((g) => g.portraits.map((person, index) => ({ person, index })))
    .sort((a, b) => a.index - b.index)
  const workCount = groups.length
  const characterCount = portraits.length
  const count = isWorks ? workCount : characterCount
  const label = isWorks
    ? '搜索作品名、版本或角色名' : '搜索角色名或作品名'
  return (
    <Layout active={isWorks ? 'works' : 'cast'}>
      <header className="folio-index-head">
        <h1>{titles[kind]}</h1>
        <form action={'/' + kind} method="get" key={JSON.stringify(search)}>
          {!isWorks && (
            <select
              aria-label="按作品筛选"
              name="work"
              defaultValue={search.work ?? ''}
              onChange={(e) => e.currentTarget.form?.requestSubmit()}
            >
              <option value="">全部作品</option>
              {options.map((w) => (
                <option key={w.slug} value={w.slug}>
                  {w.title} · {w.edition}
                </option>
              ))}
            </select>
          )}
          <div className="folio-search">
            <input
              type="search"
              name="q"
              defaultValue={search.q}
              maxLength={160}
              aria-label={label}
              placeholder={label}
            />
            <button type="submit">搜索</button>
          </div>
        </form>
      </header>
      <div className="folio-results">
        <span>
          {isWorks
            ? characterCount > 0
              ? `${workCount} 部作品 · ${characterCount} 位角色`
              : `${workCount} 部作品`
            : `${characterCount} 位角色`}
        </span>
        {(search.q || search.work) && <a href={'/' + kind}>清除筛选</a>}
      </div>
      {count === 0 && characterCount === 0 ? (
        <p className="folio-empty">
          {search.q || search.work ? '没找到。可以换个名字搜，或清除筛选。' : `这里还没有${isWorks ? '作品' : '角色'}。`}
        </p>
      ) : isWorks ? (
        <>
          {search.q && characterCount > 0 && (
            <section className="folio-directory-group" aria-label="匹配角色">
              <div className="folio-directory-head">
                <h2>匹配角色</h2>
                <a href={'/characters?q=' + encodeURIComponent(search.q)}>在角色图鉴查看</a>
              </div>
              <div className="folio-grid folio-people">
                {portraits.map(({ person }) => (
                  <PortraitTile key={person.href} person={person} />
                ))}
              </div>
            </section>
          )}
          {workCount > 0 && (
            <section className={search.q && characterCount > 0 ? 'folio-directory-group' : undefined} aria-label={search.q && characterCount > 0 ? '相关作品' : undefined}>
              {search.q && characterCount > 0 && (
                <div className="folio-directory-head">
                  <h2>相关作品</h2>
                </div>
              )}
              <div className="folio-grid">
                {groups.map((g) => (
                  <WorkTile key={g.work.slug} work={g.work} />
                ))}
              </div>
            </section>
          )}
        </>
      ) : (
        <div className="folio-grid folio-people">
          {portraits.map(({ person }) => (
            <PortraitTile key={person.href} person={person} />
          ))}
        </div>
      )}
    </Layout>
  )
}
