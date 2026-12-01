import { useCallback, useEffect, useRef, useState } from 'react'
import {
  worldScene,
  type ChapterCard,
  type CharacterCard,
  type SceneCard,
  type SceneDetail,
  type WorldOverview,
} from '@anime/shared/knowledge'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { imageUrl } from '../../lib/images'
import { Layout } from '../post/design'
import { Icon, type IconName } from '../post/icons'
import { guestPositions } from '../post/progress'
import { useAccount } from '../reader/account'
import { useBrowserRecord } from '../reader/bookmarks'
import { readableChapters } from './work-chat-data'
import './work-overview.css'

type Selection = { chapter?: ChapterCard; scene?: SceneCard }

export function workSelection(world: WorldOverview, search: URLSearchParams): Selection {
  const chapter = readableChapters(world).find((item) => item.slug === search.get('chapter'))
  const scene = world.scenes.find(
    (item) => item.slug === search.get('scene') && item.chapter_slug === chapter?.slug,
  )
  return { chapter, scene }
}

function askHref(work: string, chapter?: ChapterCard, scene?: SceneCard) {
  const query = new URLSearchParams({ explore: '1' })
  if (chapter) query.set('chapter', chapter.slug)
  if (scene) query.set('scene', scene.slug)
  return work + '?' + query
}

function Cast({ people }: { people: CharacterCard[] }) {
  return (
    <ul className="wo-cast">
      {people.map((person) => (
        <li key={person.slug}>
          <a href={person.href}>
            {person.portrait && (
              <ResponsiveArtwork
                reference={person.portrait}
                sizes="46px"
                widths={[240]}
                width="46"
                height="46"
                loading="lazy"
                alt=""
              />
            )}
            <span>
              <b>{person.name}</b>
              <small>{person.role}</small>
            </span>
            <Icon name="right" size={14} />
          </a>
        </li>
      ))}
    </ul>
  )
}

type GalleryShot = { image: string; title: string; href: string; credit?: string }

function GalleryChapter({
  chapter,
  label,
  shots,
}: {
  chapter: ChapterCard
  label: string
  shots: GalleryShot[]
}) {
  const disclosure = useRef<HTMLDetailsElement>(null)
  const [loadImages, setLoadImages] = useState(false)
  // Native disclosure and destinations work even when a reader clicks before
  // hydration. Mount the expensive images only once the chapter is opened.
  useEffect(() => {
    if (disclosure.current?.open) setLoadImages(true)
  }, [])
  return (
    <details
      className="wo-gallery-row"
      ref={disclosure}
      name="work-gallery-chapter"
      onToggle={(e) => {
        if (e.currentTarget.open) setLoadImages(true)
      }}
    >
      <summary>
        <span>
          {label} · {chapter.title}
        </span>
        <small>{shots.length} 张</small>
      </summary>
      <div className="wo-gallery-grid">
        {shots.map((shot, index) => (
          <a key={shot.image} href={shot.href}>
            {loadImages ? (
              <figure>
                <ResponsiveArtwork
                  reference={shot.image}
                  alt={shot.title}
                  sizes="(max-width: 620px) 42vw, 260px"
                  loading="lazy"
                />
                <figcaption>
                  {shot.title}
                  {shot.credit && <small>{shot.credit}</small>}
                </figcaption>
              </figure>
            ) : (
              <span>
                {chapter.title} · 插画 {index + 1}
              </span>
            )}
          </a>
        ))}
      </div>
    </details>
  )
}

function Gallery({ world, chapters }: { world: WorldOverview; chapters: ChapterCard[] }) {
  return (
    <section id="gallery" className="wo-section">
      <h2>图集</h2>
      {chapters.map((chapter) => {
        const shots = [
          ...(world.completed_scope?.picks ?? [])
            .filter((pic) => pic.chapter === chapter.slug && pic.image && pic.anchor)
            .map((pic) => ({
              image: pic.image,
              title: pic.name,
              href: chapter.href + '#illustration-' + pic.anchor,
              credit: 'AI 场景插画',
            })),
          ...world.scenes
            .filter((s) => s.chapter_slug === chapter.slug && s.image)
            .map((s) => ({
              image: s.image!,
              title: s.image_caption || s.title,
              href: s.href,
              credit: s.image_credit,
            })),
          ...(chapter.image
            ? [
                {
                  image: chapter.image,
                  title: chapter.image_caption || chapter.title,
                  href: chapter.href,
                  credit: chapter.image_credit,
                },
              ]
            : []),
        ]
        const unique = shots.filter((shot, i) => shots.findIndex((s) => s.image === shot.image) === i)
        if (!unique.length) return null
        return (
          <GalleryChapter
            key={chapter.slug}
            chapter={chapter}
            label={chapter.label || (world.work.format === 'film' ? '全片' : '章节')}
            shots={unique}
          />
        )
      })}
    </section>
  )
}

export function WorkOverview({
  world,
  selected,
  initialScene,
}: {
  world: WorldOverview
  selected: Selection
  initialScene?: SceneDetail
}) {
  const { work } = world
  const chapters = readableChapters(world)
  const reader = useAccount()
  const guest = useBrowserRecord(
    useCallback(
      () => guestPositions(readableChapters(world).map((c) => ({ ...c, work: work.title }))),
      [world, work.title],
    ),
  )
  const positions = reader === null ? guest : reader && reader !== 'error' ? reader.positions : undefined
  const resume = positions
    ?.filter((p) => chapters.some((c) => c.href === p.href))
    .sort((a, b) => b.recordedAt - a.recordedAt)[0]
  const chapter = selected.chapter || chapters.find((c) => c.href === resume?.href) || chapters[0]
  const scenes = world.scenes.filter((s) => s.chapter_slug === chapter?.slug)
  const scene = selected.scene || scenes[0]
  const showSceneArt = scene?.image && imageUrl(scene.image) !== imageUrl(work.hero_asset_key)
  const [loaded, setLoaded] = useState(initialScene)
  const matches = (p?: SceneDetail) =>
    p?.work.slug === work.slug &&
    p?.work.revision === work.revision &&
    p?.scene.slug === scene?.slug &&
    p?.chapter.slug === chapter?.slug
  const detail = matches(loaded) ? loaded : matches(initialScene) ? initialScene : undefined
  useEffect(() => {
    if (!scene || detail) return
    let current = true
    worldScene(work.slug, scene.slug)
      .then((data) => {
        if (current) setLoaded(data)
      })
      .catch(() => {
        // The published scene and chapter links remain usable during a detail outage.
      })
    return () => {
      current = false
    }
  }, [work.slug, scene?.slug, detail])
  const range = world.completed_scope
  const scope =
    work.format === 'film' && chapters.length
      ? '已收录全片导读'
      : range
        ? range.first === range.last
          ? '已收录第 ' + range.first + ' 集'
          : '已收录第 ' + range.first + '–' + range.last + ' 集'
        : chapters.length
          ? '已收录 ' + chapters.length + ' 篇'
          : ''
  const setting = world.reader_intro?.setting || world.world_setting
  const hasGallery = chapters.some(
    (c) =>
      c.image ||
      world.scenes.some((s) => s.chapter_slug === c.slug && s.image) ||
      world.completed_scope?.picks.some((p) => p.chapter === c.slug && p.image && p.anchor),
  )
  const film = work.format === 'film'
  const navigation: [string, string, IconName][] = [['overview', '概览', 'compass']]
  if (chapters.length) navigation.push(['chapters', film ? '片段' : '章节', 'book'])
  if (world.characters.length) navigation.push(['characters', '角色', 'people'])
  if (setting) navigation.push(['world-setting', '世界观', 'map'])
  if (hasGallery) navigation.push(['gallery', '图集', 'spark'])
  const readingHref = resume
    ? resume.href + '#' + (/^[a-zA-Z0-9_-]+$/.test(resume.anchor) ? resume.anchor : 'resume')
    : chapter?.href
  const readingLabel = resume ? '继续阅读' : '开始阅读'
  const scenePeople = detail?.scene_cast ?? []
  const openScene = (s: SceneCard) =>
    work.href + '?' + new URLSearchParams({ chapter: s.chapter_slug, scene: s.slug }) + '#current-scene'
  return (
    <Layout active="works">
      <div className="work-overview" id="overview">
        <header className={'wo-hero' + (work.hero_asset_key ? ' wo-illustrated' : '')}>
          {work.hero_asset_key && (
            <ResponsiveArtwork
              className="wo-hero-art"
              reference={work.hero_asset_key}
              sizes="min(100vw, 1280px)"
              alt=""
              fetchPriority="high"
            />
          )}
          <div className="wo-hero-copy">
            <p className="wo-meta">
              {work.edition_label}
              {scope && <span>{scope}</span>}
            </p>
            <h1>{work.title}</h1>
            {(work.intro || world.reader_intro?.premise) && (
              <p className="wo-deck">{work.intro || world.reader_intro?.premise}</p>
            )}
            <div className="wo-actions">
              {readingHref && (
                <a className="wo-primary" href={readingHref}>
                  <Icon name="book" size={17} />
                  {readingLabel}
                </a>
              )}
              <a className={readingHref ? 'wo-hero-ask' : 'wo-primary'} href={askHref(work.href)}>
                <Icon name="spark" size={16} />
                问这部作品
              </a>
            </div>
          </div>
        </header>
        <div className="wo-columns">
          <nav className="wo-nav" aria-label="作品内容">
            {navigation.map(([id, label, icon]) => (
              <a key={id} href={'#' + id}>
                <Icon name={icon} size={17} />
                {label}
              </a>
            ))}
            <a className="wo-history" href={askHref(work.href)}>
              <Icon name="clock" size={17} />
              我的探索
            </a>
          </nav>
          <div className="wo-flow">
            {chapter && (
              <section className="wo-opening">
                <small className="wo-label">{film ? '全片导读' : chapter.label || '当前章节'}</small>
                <h2>
                  <a href={chapter.href}>{chapter.title}</a>
                </h2>
                <p>{chapter.intro}</p>
                {!scene && chapter.image && (
                  <details className="wo-gallery-row">
                    <summary>查看{film ? '全片' : '本篇'}插画</summary>
                    <ResponsiveArtwork
                      reference={chapter.image}
                      alt={chapter.image_caption || chapter.title}
                      sizes="(max-width: 680px) 90vw, 620px"
                      loading="lazy"
                    />
                  </details>
                )}
              </section>
            )}
            {scene && (
              <section id="current-scene" className="wo-scene">
                <a className="wo-scene-art" href={scene.href}>
                  {showSceneArt && (
                    <ResponsiveArtwork
                      key={scene.image}
                      reference={scene.image}
                      sizes="(max-width: 760px) 100vw, (max-width: 1100px) 55vw, 650px"
                      alt={scene.image_caption || scene.title}
                      loading="lazy"
                    />
                  )}
                  <span className="wo-place">
                    <Icon name="pin" size={13} />
                    {scene.place}
                  </span>
                </a>
                <div className="wo-scene-copy">
                  <h2>
                    <a href={scene.href}>{scene.title}</a>
                  </h2>
                  {detail?.scene.text && <p>{detail.scene.text}</p>}
                  {showSceneArt && scene.image_credit && (
                    <small className="wo-credit">
                      {[scene.image_credit, scene.image_caption].filter(Boolean).join(' · ')}
                    </small>
                  )}
                  <div className="wo-scene-actions">
                    <a href={detail?.return_to.href || scene.href}>
                      {detail ? '读这一段' : '进入场景'} <Icon name="arrow" size={16} />
                    </a>
                    <a href={askHref(work.href, chapter, scene)}>
                      <Icon name="spark" size={15} />
                      问这一幕
                    </a>
                  </div>
                </div>
              </section>
            )}
            {scenes.length > 1 && (
              <details className="wo-gallery-row">
                <summary>本篇其他场景</summary>
                <ul>
                  {scenes
                    .filter((s) => s !== scene)
                    .map((s) => (
                      <li key={s.slug}>
                        <a href={openScene(s)}>{s.title}</a>
                      </li>
                    ))}
                </ul>
              </details>
            )}
          </div>
          <aside className="wo-context" aria-label="作品上下文">
            {chapter && (
              <section>
                <h2>{scene ? '当前场景' : '当前章节'}</h2>
                <a className="wo-current" href={scene?.href || chapter.href}>
                  <small>
                    {chapter.label} · {chapter.title}
                  </small>
                  <b>{scene?.title || chapter.title}</b>
                  {scene?.place && (
                    <span>
                      <Icon name="pin" size={13} />
                      {scene.place}
                    </span>
                  )}
                </a>
              </section>
            )}
            {scenePeople.length > 0 ? (
              <section>
                <h2>本幕角色</h2>
                <Cast people={scenePeople} />
              </section>
            ) : (
              world.characters.length > 0 && (
                <section>
                  <h2>作品角色</h2>
                  <a className="wo-all-cast" href="#characters">
                    查看角色图鉴 · {world.characters.length} 位<Icon name="arrow" size={14} />
                  </a>
                </section>
              )
            )}
            <section>
              <h2>作品资料</h2>
              <dl>
                <div>
                  <dt>版本</dt>
                  <dd>{work.edition_label || work.title}</dd>
                </div>
                {scope && (
                  <div>
                    <dt>本站收录</dt>
                    <dd>{scope}</dd>
                  </div>
                )}
                {resume && (
                  <div>
                    <dt>阅读进度</dt>
                    <dd>
                      <a href={readingHref}>
                        {resume.title} · {resume.percent}%
                      </a>
                    </dd>
                  </div>
                )}
              </dl>
            </section>
            <section>
              <h2>接着探索</h2>
              <div className="wo-next">
                {scene && (
                  <a href={askHref(work.href, chapter, scene)}>
                    聊聊「{scene.title}」<Icon name="arrow" size={14} />
                  </a>
                )}
                {setting && (
                  <a href="#world-setting">
                    看看故事发生的世界
                    <Icon name="arrow" size={14} />
                  </a>
                )}
                {scenePeople[0] ? (
                  <a href={scenePeople[0].href}>
                    认识{scenePeople[0].name}
                    <Icon name="arrow" size={14} />
                  </a>
                ) : (
                  <a href={askHref(work.href)}>
                    聊聊《{work.title}》<Icon name="arrow" size={14} />
                  </a>
                )}
              </div>
            </section>
          </aside>
          <div className="wo-index">
            {chapters.length > 0 && (
              <section id="chapters" className="wo-section">
                <h2>{film ? '片段' : '章节'}</h2>
                <ul className="wo-directory">
                  {chapters.map((c) => (
                    <li key={c.slug}>
                      <a href={c.href}>
                        <small>{c.label}</small>
                        <b>{c.title}</b>
                        <Icon name="arrow" size={16} />
                      </a>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {world.characters.length > 0 && (
              <section id="characters" className="wo-section">
                <h2>角色图鉴</h2>
                <Cast people={world.characters} />
              </section>
            )}
            {setting && (
              <section id="world-setting" className="wo-section">
                <h2>世界观</h2>
                <p>{setting}</p>
              </section>
            )}
            {hasGallery && chapter && <Gallery world={world} chapters={chapters} />}
          </div>
        </div>
      </div>
    </Layout>
  )
}
