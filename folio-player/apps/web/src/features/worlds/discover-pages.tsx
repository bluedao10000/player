import { useState } from 'react'
import { canResizeImage, imageUrl, imageVariant, thumbnailWidths } from '../../lib/images'
import { useImageVisibility } from '../../lib/viewport-image'
import { Layout, SectionHeader } from '../post/design'
import { Icon } from '../post/icons'
import { ContinueReading } from '../post/progress'
import type {
  DiscoverCard,
  Directory,
  Portrait,
  StoryEntry,
  discoverDirectory,
  discoverHome,
  discoverySearch,
} from './discover'
import { homeAgentEntry, latestEpisodeImage } from './home-agent'
import { latestEpisodeHref } from './latest-updates'
import { useLatestUpdates } from './use-latest-updates'
import { WeeklySection } from './weekly-section'
import './discover.css'
import './home-agent.css'

const stripSizes = '(max-width: 650px) 42vw, (max-width: 920px) 22vw, min(16vw, 200px)'
const chapterSizes = '(max-width: 650px) max(80px, 29vw), min(15vw, 184px)'
const sceneSizes = '(max-width: 650px) 100vw, min(50vw, 632px)'
const leadWidths = [480, 800, 1280, 1600]

function DiscoverImage({ reference, sizes, widths = thumbnailWidths, loading = 'lazy', ...imgProps }: {
  reference: string | null | undefined
  sizes?: string
  widths?: readonly number[]
  className?: string
  loading?: 'lazy' | 'eager'
  fetchPriority?: 'high' | 'low'
}) {
  const src = imageUrl(reference)
  const [failedSrc, setFailedSrc] = useState<string>()
  const { ref, visible } = useImageVisibility(loading === 'lazy')
  if (!src) return null
  // Signed/pre-sized URLs stay intact. A busy transformer can reject a cold variant.
  if (!sizes || failedSrc === src || !canResizeImage(src)) {
    return <img alt="" {...imgProps} ref={ref} loading={loading} decoding="async" src={visible ? src : undefined} />
  }
  return (
    <picture className="folio-picture">
      <source
        type="image/webp"
        srcSet={visible ? widths.map(w => `${imageVariant(src, w)} ${w}w`).join(', ') : undefined}
        sizes={sizes}
      />
      <img alt="" {...imgProps} ref={ref} loading={loading} decoding="async"
        src={visible ? src : undefined} onError={() => setFailedSrc(src)} />
    </picture>
  )
}

function WorkTile({ work, sizes }: { work: DiscoverCard; sizes?: string }) {
  return (
    <a className="folio-tile" href={work.href}>
      <div className="folio-cover">
        <DiscoverImage reference={work.image} sizes={sizes} loading="lazy" />
      </div>
      <small>{work.edition}</small>
      <strong>{work.title}</strong>
      <p>{work.chapters} 篇可读</p>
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
function ChapterRow({ story, sizes }: { story: StoryEntry; sizes?: string }) {
  return (
    <a className="folio-chapter" href={story.href}>
      <div className="folio-thumb">
        <DiscoverImage reference={story.image} sizes={sizes} loading="lazy" />
      </div>
      <div>
        <small>
          {story.work} · {story.label}
        </small>
        <strong>{story.title}</strong>
        <p>{story.subtitle}</p>
      </div>
    </a>
  )
}
export function DiscoverHome({
  page,
}: {
  page: Awaited<ReturnType<typeof discoverHome>>
}) {
  const [lead, ...features] = page.featured
  const latest = useLatestUpdates(page.latest, page.latestFetchedAt)
  const agent = homeAgentEntry({ ...page, latest })
  const hasLatest = Boolean(latest?.length)
  return (
    <Layout active="discover">
      <section className="folio-agent" aria-labelledby="home-agent-heading" data-latest={hasLatest || undefined}>
        <div className="folio-agent-art" aria-hidden="true" />
        {agent.image && <div className="folio-agent-cover" aria-hidden="true">
          <DiscoverImage reference={agent.image} sizes="(max-width: 650px) 85vw, min(72vw, 920px)"
            widths={leadWidths} loading="eager" fetchPriority="high" />
        </div>}
        <div className="folio-agent-copy">
          <p className="folio-agent-label">{hasLatest ? agent.label : 'Folio Agent · ' + agent.label}</p>
          <h1 id="home-agent-heading">{agent.heading}<span>{agent.accent}</span></h1>
          {agent.description && <p className="folio-agent-description">{agent.description}</p>}
          {agent.context ? <p className="folio-agent-context" id="home-agent-context">{agent.context}</p> : null}
          <a className="folio-agent-action" href={agent.href}
            aria-describedby={agent.context ? 'home-agent-context' : undefined}>{agent.action}</a>
        </div>
      </section>
      {latest && latest.length > 1 && <section className="folio-latest" aria-labelledby="latest-updates-heading">
        <h2 id="latest-updates-heading">最新可聊</h2>
        <ul className="folio-latest-list">
          {latest.slice(1).map(item => <li key={item.work}>
            <a className="folio-latest-card" href={latestEpisodeHref(item)}>
              <div className="folio-latest-cover"><DiscoverImage reference={latestEpisodeImage(item, page)} sizes="210px" /></div>
              <strong>{item.workName}</strong>
              <span>第 {item.episode} 集</span>
            </a>
          </li>)}
        </ul>
      </section>}
      {lead ? (
        <section className="folio-feature" aria-label="精选作品">
          <article className="folio-lead">
            <DiscoverImage
              reference={lead.image}
              className="folio-art"
              loading={agent.image ? 'lazy' : 'eager'}
              fetchPriority={agent.image ? 'low' : 'high'}
              widths={leadWidths}
              sizes={features.length ? '(max-width: 650px) 100vw, min(68vw, 884px)' : 'min(100vw, 1280px)'}
            />
            <div className="folio-copy">
              <small>
                <Icon name="spark" size={15} />
                本期精选 <i /> {lead.edition}
              </small>
              <h2>
                <a href={lead.href}>{lead.title}</a>
              </h2>
              <p>{lead.intro}</p>
              <a className="button" href={lead.href}>
                进入作品 <Icon name="arrow" size={16} />
              </a>
            </div>
          </article>
          {features.length > 0 && (
            <div className="folio-companions">
              {features.map((w) => (
                <a href={w.href} key={w.href}>
                  <DiscoverImage
                    reference={w.image}
                    className="folio-art"
                    sizes="(max-width: 650px) calc(50vw - 20px), min(30vw, 384px)"
                    fetchPriority="low"
                  />
                  <div>
                    <small>{w.edition}</small>
                    <strong>{w.title}</strong>
                  </div>
                  <Icon name="forward" size={20} />
                </a>
              ))}
            </div>
          )}
        </section>
      ) : null}
      <WeeklySection updates={page.weekly} />
      <ContinueReading />
      <section className="folio-section" id="world">
        <SectionHeader href="/works" link={'全部 ' + page.total + ' 部作品'}>
          挑部作品
        </SectionHeader>
        {page.covers.length > 0 ? (
          <div className="folio-strip">
            {page.covers.map((w) => (
              <WorkTile work={w} sizes={stripSizes} key={w.href} />
            ))}
          </div>
        ) : (
          <a href="/works">全部作品</a>
        )}
      </section>
      {page.portraits.length > 0 && (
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
      {page.stories.length > 0 && (
        <section className="folio-section">
          <SectionHeader href="/stories" link="全部章节">
            挑一篇读
          </SectionHeader>
          <div className="folio-chapters">
            {page.stories.map((c) => (
              <ChapterRow story={c} sizes={chapterSizes} key={c.href} />
            ))}
          </div>
        </section>
      )}
      {page.scenes.length > 0 && (
        <section className="folio-section">
          <SectionHeader>剧情片段</SectionHeader>
          <div className="folio-scenes">
            {page.scenes.map((scene) => (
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
  stories: '故事书库',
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
  const isCast = kind === 'characters',
    isWorks = kind === 'works'
  const count = groups.reduce(
    (n, g) =>
      n + (isWorks ? 1 : isCast ? g.portraits.length : g.stories.length),
    0,
  )
  const portraits = groups
    .flatMap((g) => g.portraits.map((person, index) => ({ person, index })))
    .sort((a, b) => a.index - b.index)
  const label = isWorks
    ? '搜索作品名或版本'
    : isCast
      ? '搜索角色名或作品名'
      : '搜索章节名或作品名'
  return (
    <Layout active={isWorks ? 'works' : isCast ? 'cast' : 'stories'}>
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
          {count} {isWorks ? '部作品' : isCast ? '位角色' : '篇故事'}
        </span>
        {(search.q || search.work) && <a href={'/' + kind}>清除筛选</a>}
        {isWorks && <a href="/knowledge">查作品 →</a>}
      </div>
      {count === 0 ? (
        <p className="folio-empty">
          {search.q || search.work ? '没找到。可以换个名字搜，或清除筛选。' : `这里还没有${isWorks ? '作品' : isCast ? '角色' : '章节'}。`}
        </p>
      ) : isWorks ? (
        <div className="folio-grid">
          {groups.map((g) => (
            <WorkTile key={g.work.slug} work={g.work} />
          ))}
        </div>
      ) : isCast ? (
        <div className="folio-grid folio-people">
          {portraits.map(({ person }) => (
            <PortraitTile key={person.href} person={person} />
          ))}
        </div>
      ) : (
        groups.map((g) => (
          <section className="folio-story-group" key={g.work.slug}>
            <header>
              <small>{g.work.edition}</small>
              <h2>
                <a href={g.work.href}>
                  {g.work.title} <Icon name="forward" size={16} />
                </a>
              </h2>
            </header>
            <div className="folio-chapters">
              {g.stories.map((c) => (
                <ChapterRow key={c.href} story={c} />
              ))}
            </div>
          </section>
        ))
      )}
    </Layout>
  )
}
