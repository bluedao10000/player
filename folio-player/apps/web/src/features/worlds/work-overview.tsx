import { consent, track } from '../analytics/events'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  chapterLabel,
  worldScene,
  type ChapterCard,
  type CharacterCard,
  type SceneCard,
  type SceneDetail,
  type WorldOverview,
} from '@anime/shared/knowledge'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { imageUrl, thumbnailWidths } from '../../lib/images'
import { Chip, GlideMenu } from '../../components'
import { Layout } from '../post/design'
import { Icon, type IconName } from '../post/icons'
import { guestPositions } from '../post/progress'
import { useAccount } from '../reader/account'
import { useBrowserRecord } from '../reader/bookmarks'
import { companionTopics, readableChapters, scopeOf } from './work-chat-data'
import { askHref, matchesWorkScene, overviewHero, workOpening, type WorkSelection } from './work-selection'
import './work-overview.css'

function saveCompanionDraft(workSlug: string, question: string) {
  try {
    sessionStorage.setItem('folio.work-question.' + workSlug, question)
  } catch { /* Storage can be disabled. */ }
}

function Cast({
  people,
  workHref,
  workSlug,
  compact = false,
}: {
  people: CharacterCard[]
  workHref: string
  workSlug: string
  compact?: boolean
}) {
  return (
    <ul className={compact ? 'wo-cast wo-cast-compact' : 'wo-cast wo-cast-grid'}>
      {people.map((person) => {
        const prompt = `${person.name}身上最反差的地方是什么？`
        return (
          <li key={person.slug} className="wo-cast-card">
            <a className="wo-cast-link" href={person.href}>
              {person.portrait ? (
                <ResponsiveArtwork
                  className="wo-cast-avatar"
                  reference={person.portrait}
                  sizes={compact ? '46px' : '64px'}
                  widths={[240]}
                  width={compact ? 46 : 64}
                  height={compact ? 46 : 64}
                  loading="lazy"
                  alt=""
                />
              ) : (
                <span className="wo-cast-initial" aria-hidden="true">
                  {person.name.slice(0, 1)}
                </span>
              )}
              <span className="wo-cast-copy">
                <b>{person.name}</b>
                {person.role && <small>{person.role}</small>}
              </span>
              {compact && <Icon name="right" size={14} />}
            </a>
            {!compact && (
              <a
                className="wo-cast-chat"
                href={askHref(workHref)}
                aria-label={`聊${person.name}`}
                onClick={() => saveCompanionDraft(workSlug, prompt)}
              >
                <Icon name="spark" size={12} />
                <span>聊 TA</span>
              </a>
            )}
          </li>
        )
      })}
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
              credit: '场景插画',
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
            label={chapterLabel(world.work, chapter) || '章节'}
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
  selected: WorkSelection
  initialScene?: SceneDetail
}) {
  const { work } = world
  const chapters = readableChapters(world)
  const [newest, setNewest] = useState(true)
  const [variant, setVariant] = useState(false)
  useEffect(()=>{
    if(import.meta.env.VITE_FOLIO_ANALYTICS !== '1' || !consent())return
    try {
      const k='folio.analytics.anonymous'
      const id=localStorage.getItem(k)||crypto.randomUUID()
      localStorage.setItem(k,id)
      setVariant(parseInt(id[0],16)<8)
    } catch {}
  },[])
  useEffect(()=>{
    if(typeof IntersectionObserver==='undefined')return
    const seen=new IntersectionObserver(entries=>{
      for(const e of entries)if(e.isIntersecting && e.intersectionRatio>=0.5){
        const a=e.target as HTMLAnchorElement
        track(a.dataset.variant==='b'?'edition_seen_b':'edition_seen_a',a.pathname)
        seen.unobserve(a)
      }
    },{threshold:0.5})
    document.querySelectorAll('.wo-chapter-main[data-variant]').forEach(a=>seen.observe(a))
    return ()=>seen.disconnect()
  },[variant,world.work.slug,newest])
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
  const opening = workOpening(world)
  const hero = overviewHero(world, opening.scene)
  const chapter = selected.chapter || opening.chapter || chapters[0]
  const scene = selected.scene || (!selected.chapter ? opening.scene : undefined)
  const otherScenes = world.scenes.filter((s) => s.chapter_slug === chapter?.slug && s !== scene)
  const showSceneArt = scene?.image && imageUrl(scene.image) && imageUrl(scene.image) !== imageUrl(hero)
  const showOpeningArt = Boolean(!scene && imageUrl(chapter?.image) && imageUrl(chapter?.image) !== imageUrl(hero))
  const [loaded, setLoaded] = useState(initialScene)
  const detail = matchesWorkScene(work, chapter, selected.scene, loaded)
    ? loaded
    : matchesWorkScene(work, chapter, selected.scene, initialScene)
      ? initialScene
      : undefined
  useEffect(() => {
    if (!selected.scene || detail) return
    let current = true
    worldScene(work.slug, selected.scene.slug)
      .then((data) => {
        if (current) setLoaded(data)
      })
      .catch(() => {
        // The published scene and chapter links remain usable during a detail outage.
      })
    return () => {
      current = false
    }
  }, [work.slug, selected.scene?.slug, detail])
  const scope = scopeOf(world, chapters.length)
  const setting = world.reader_intro?.setting || world.world_setting
  const hasGallery = chapters.some(
    (c) =>
      c.image ||
      world.scenes.some((s) => s.chapter_slug === c.slug && s.image) ||
      world.completed_scope?.picks.some((p) => p.chapter === c.slug && p.image && p.anchor),
  )
  const film = work.format === 'film'
  const label = chapter ? chapterLabel(work, chapter) : ''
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
  const previewCast = world.characters.slice(0, 4)
  const starterQuestions = companionTopics('work', work)
  const openScene = (s: SceneCard) =>
    work.href + '?' + new URLSearchParams({ chapter: s.chapter_slug, scene: s.slug }) + '#current-scene'
  const currentThumb = scene?.image
    ? showSceneArt
      ? scene.image
      : undefined
    : imageUrl(chapter?.image) && imageUrl(chapter?.image) !== imageUrl(hero)
      ? chapter?.image
      : undefined

  return (
    <Layout active="works">
      <div className="work-overview" id="overview">
        <header className={'wo-hero' + (hero ? ' wo-illustrated' : '')}>
          {hero && (
            <ResponsiveArtwork
              className="wo-hero-art"
              reference={hero}
              sizes="min(100vw, 1280px)"
              alt=""
              fetchPriority="high"
            />
          )}
          <div className="wo-hero-inner">
            <div className="wo-hero-copy">
              <div className="wo-hero-badges">
                <Chip tone="accent" pill>
                  <Icon name="spark" size={12} />
                  AI 陪聊 · 默认防剧透
                </Chip>
                <p className="wo-meta">
                  {work.edition_label}
                  {scope && <span>{scope}</span>}
                </p>
              </div>
              <h1>{work.title}</h1>
              {(world.reader_intro?.premise || work.intro) && (
                <p className="wo-deck">{world.reader_intro?.premise || work.intro}</p>
              )}
              <div className="wo-actions">
                <a className="wo-primary wo-primary-chat" href={askHref(work.href, chapter, scene)}>
                  <Icon name="spark" size={16} />
                  <span>聊这部</span>
                </a>
                {readingHref && (
                  <a className="wo-secondary-read" href={readingHref}>
                    <Icon name="book" size={16} />
                    <span>{readingLabel}</span>
                  </a>
                )}
              </div>
            </div>

            {hero && (
              <a
                className="wo-hero-frame"
                href={askHref(work.href, chapter, scene)}
                aria-label={`进入《${work.title}》AI 陪聊`}
              >
                <ResponsiveArtwork
                  reference={hero}
                  sizes="(max-width: 970px) 100vw, 420px"
                  widths={[480, 720]}
                  alt=""
                />
                <span className="wo-hero-frame-tag">
                  <Icon name="spark" size={12} />
                  边看边聊
                </span>
              </a>
            )}
          </div>

          <div className="wo-companion-bar" aria-label="AI 剧情陪聊入口">
            <a className="wo-companion-trigger" href={askHref(work.href, chapter, scene)}>
              <span className="wo-companion-dot" aria-hidden="true" />
              <span className="wo-companion-prompt">
                想聊哪段剧情、哪位角色，或者刚才没看懂的伏笔？
              </span>
              <span className="wo-companion-go">
                进入陪聊 <Icon name="arrow" size={14} />
              </span>
            </a>
            {starterQuestions.length > 0 && (
              <div className="wo-companion-chips">
                {starterQuestions.map((question, idx) => {
                  return (
                    <a
                      key={question}
                      className="wo-starter-chip"
                      href={askHref(work.href)}
                      style={{ animationDelay: `${idx * 65}ms` }}
                      onClick={() => saveCompanionDraft(work.slug, question)}
                    >
                      <Icon name="spark" size={12} />
                      <span>{question}</span>
                    </a>
                  )
                })}
              </div>
            )}
          </div>
        </header>

        <div className="wo-columns">
          <nav className="wo-nav" aria-label="作品内容">
            <GlideMenu className="wo-nav-menu" rowSelector="a[data-menu-row]">
              {navigation.map(([id, navLabel, icon]) => (
                <a key={id} data-menu-row href={'#' + id}>
                  <Icon name={icon} size={17} />
                  {navLabel}
                </a>
              ))}
              <a data-menu-row className="wo-history" href={askHref(work.href)}>
                <Icon name="clock" size={17} />
                我的对话
              </a>
            </GlideMenu>
          </nav>

          <div className="wo-flow">
            {chapter && (
              <section className={showOpeningArt ? 'wo-opening wo-opening-card' : 'wo-opening'}>
                {showOpeningArt && chapter.image && (
                  <a className="wo-opening-art" href={chapter.href}>
                    <ResponsiveArtwork
                      reference={chapter.image}
                      sizes="(max-width: 760px) 100vw, (max-width: 1100px) 55vw, 680px"
                      alt=""
                      loading="lazy"
                    />
                    <span className="wo-opening-badge">
                      {label === '全片' ? '全片导读' : label || '当前章节'}
                    </span>
                  </a>
                )}
                <div className="wo-opening-body">
                  {!showOpeningArt && (
                    <small className="wo-label">{label === '全片' ? '全片导读' : label || '当前章节'}</small>
                  )}
                  <h2>
                    <a href={chapter.href}>{chapter.title}</a>
                  </h2>
                  {(selected.chapter || opening.chapter) && chapter.intro && <p>{chapter.intro}</p>}
                  {!scene && (
                    <div className="wo-opening-actions">
                      <a className="wo-pill-chat" href={askHref(work.href, chapter)}>
                        <Icon name="spark" size={14} />
                        <span>{film ? '聊这部电影' : '聊这一集'}</span>
                      </a>
                      <a className="wo-pill-read" href={chapter.href}>
                        <span>{film ? '看导读' : '读本集'}</span>
                        <Icon name="arrow" size={14} />
                      </a>
                    </div>
                  )}
                </div>
              </section>
            )}

            {scene && (
              <section id="current-scene" className="wo-scene">
                <a className="wo-scene-art" href={openScene(scene)}>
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
                    <a href={openScene(scene)}>{scene.title}</a>
                  </h2>
                  {detail?.scene.text && <p>{detail.scene.text}</p>}
                  {showSceneArt && scene.image_credit && (
                    <small className="wo-credit">
                      {[scene.image_credit, scene.image_caption].filter(Boolean).join(' · ')}
                    </small>
                  )}
                  <div className="wo-scene-actions">
                    <a className="wo-pill-chat" href={askHref(work.href, chapter, scene)}>
                      <Icon name="spark" size={15} />
                      聊这一幕
                    </a>
                    <a className="wo-pill-read" href={detail?.return_to.href || scene.href}>
                      {detail ? '读这一段' : '进入场景'} <Icon name="arrow" size={15} />
                    </a>
                  </div>
                </div>
              </section>
            )}

            {otherScenes.length > 0 && (
              <details className="wo-gallery-row wo-scenes-disclosure">
                <summary>{scene ? '本篇其他场景' : '本篇场景'}</summary>
                <ul className="wo-scene-list">
                  {otherScenes.map((s) => (
                    <li key={s.slug}>
                      <a href={openScene(s)}>
                        <span>{s.title}</span>
                        {s.place && <small>{s.place}</small>}
                      </a>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>

          <aside className="wo-context" aria-label="当前阅读与相关入口">
            <section className="wo-companion-aside">
              <div className="wo-companion-aside-head">
                <Icon name="spark" size={15} />
                <h2>AI 陪聊搭子</h2>
              </div>
              <p className="wo-companion-aside-desc">
                按你看到哪一集聊剧情，不会提前剧透；卡壳的伏笔和角色关系也能随时查。
              </p>
              <a className="wo-aside-cta" href={askHref(work.href, chapter, scene)}>
                <Icon name="spark" size={14} />
                <span>打开三栏陪聊</span>
                <Icon name="arrow" size={14} />
              </a>
            </section>

            {chapter && (
              <section>
                <h2>{scene ? '当前场景' : '当前章节'}</h2>
                <a className="wo-current" href={scene?.href || chapter.href}>
                  {currentThumb && (
                    <ResponsiveArtwork
                      className="wo-current-thumb"
                      reference={currentThumb}
                      widths={[240, 480]}
                      sizes="260px"
                      alt=""
                      loading="lazy"
                    />
                  )}
                  <small>
                    {label} · {chapter.title}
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
                <Cast people={scenePeople} workHref={work.href} workSlug={work.slug} compact />
              </section>
            ) : (
              world.characters.length > 0 && (
                <section>
                  <h2>作品角色</h2>
                  <Cast people={previewCast} workHref={work.href} workSlug={work.slug} compact />
                  <a className="wo-all-cast" href="#characters">
                    查看角色图鉴 · {world.characters.length} 位<Icon name="arrow" size={14} />
                  </a>
                </section>
              )
            )}

            <section>
              <h2>作品档案</h2>
              <dl>
                <div>
                  <dt>版本</dt>
                  <dd>{work.edition_label || work.title}</dd>
                </div>
                {scope && (
                  <div>
                    <dt>可聊范围</dt>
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
              <h2>继续看</h2>
              <div className="wo-next">
                {scene && (
                  <a href={askHref(work.href, chapter, scene)}>
                    聊聊「{scene.title}」<Icon name="arrow" size={14} />
                  </a>
                )}
                {setting && (
                  <a href="#world-setting">
                    看看故事背景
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
                <div className="wo-section-head">
                  <h2>{film ? '片段' : '章节'}</h2>
                  {film ? <small>{chapters.length} 篇</small> : <button type="button" className="edition-sort" onClick={()=>setNewest(v=>!v)}>{newest ? "最新在前 ↓" : "正序 ↑"} · {chapters.length} 篇</button>}
                </div>
                <ul className={chapters.some((c) => imageUrl(c.image)) ? 'wo-directory wo-directory-visual' : 'wo-directory'}>
                  {(newest && !film ? [...chapters].reverse() : chapters).map((c) => {
                    const chLabel = chapterLabel(work, c)
                    const thumb = imageUrl(c.image) ? c.image : work.hero_asset_key
                    const hasThumb = Boolean(imageUrl(thumb))
                    const b=variant && Boolean(c.edition_variant)
                    return (
                      <li key={c.slug} className="wo-chapter-card">
                        <a className="wo-chapter-main" href={c.href} data-variant={c.edition_hook?(b?'b':'a'):undefined}
                          onClick={()=>{if(c.edition_hook)track(b?'edition_open_b':'edition_open_a',c.href)}}>
                          {hasThumb && thumb && (
                            <span className="wo-chapter-thumb">
                              <ResponsiveArtwork
                                reference={thumb}
                                widths={thumbnailWidths}
                                sizes="(max-width: 680px) 92vw, 320px"
                                alt=""
                                loading="lazy"
                              />
                              {chLabel && <span className="wo-chapter-badge">{chLabel}</span>}
                            </span>
                          )}
                          <span className="wo-chapter-copy">
                            {!hasThumb && chLabel && <small>{chLabel}</small>}
                            <b>{b?c.edition_variant:c.title}</b>
                            {!film && c.edition_hook && <span className="edition-blurb">{c.edition_hook}</span>}
                          </span>
                          {!hasThumb && <Icon name="arrow" size={16} />}
                        </a>
                        {hasThumb && (
                          <div className="wo-chapter-foot">
                            <a className="wo-chapter-ask" href={askHref(work.href, c)}>
                              <Icon name="spark" size={12} />
                              <span>{film ? '聊这段' : '聊这集'}</span>
                            </a>
                            <a className="wo-chapter-read" href={c.href}>
                              <span>阅读</span>
                              <Icon name="arrow" size={12} />
                            </a>
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </section>
            )}

            {world.characters.length > 0 && (
              <section id="characters" className="wo-section">
                <div className="wo-section-head">
                  <h2>角色图鉴</h2>
                  <small>{world.characters.length} 位</small>
                </div>
                <Cast people={world.characters} workHref={work.href} workSlug={work.slug} />
              </section>
            )}

            {setting && (
              <section id="world-setting" className="wo-section">
                <h2>世界观</h2>
                <div className="wo-setting-card">
                  <p>{setting}</p>
                </div>
              </section>
            )}

            {hasGallery && chapter && <Gallery world={world} chapters={chapters} />}
          </div>
        </div>
      </div>
    </Layout>
  )
}
