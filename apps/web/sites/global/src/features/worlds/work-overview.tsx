import type { Localized } from '@anime/global-shared/translation-types'
import { fieldAttributes, fieldLanguage, knowledgeView, projectFields, sameRelease } from '../translations/provenance'
import { mediaIdentity } from '../translations/core'
import { DisplayChapterLabel } from '../reader/chapter-label'
import type { ReactNode } from 'react'
import { FieldText, SourceText, ReaderLink } from '../global/reader-view'
import { useReaderView, useMessages } from '../i18n/provider'
import { chapterFormat } from '../i18n/reader-labels'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  chapterLabel,
  worldScene,
  type ChapterCard,
  type CharacterCard,
  type SceneCard,
  type SceneDetail,
  type WorldOverview,
} from '@anime/global-shared/knowledge'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { imageUrl, thumbnailWidths } from '../../lib/images'
import { Chip, GlideMenu } from '../../components'
import { Layout } from '../post/design'
import { Icon, type IconName } from '../post/icons'
import { guestPositions, readingSource } from '../post/progress'
import { positionLanguage, useAccount } from '../reader/account'
import { useBrowserRecord } from '../reader/bookmarks'
import { companionTopics, readableChapters, scopeOf } from './work-chat-data'
import { distinctArtwork, matchesWorkScene, overviewHero, workOpening, type WorkSelection } from './work-selection'
import './work-overview.css'

function askHref(work: string, chapter?: ChapterCard | string, scene?: SceneCard | string) {
  const query = new URLSearchParams({ explore: '1' })
  const chapterSlug = typeof chapter === 'string' ? chapter : chapter?.slug
  const sceneSlug = typeof scene === 'string' ? scene : scene?.slug
  if (chapterSlug) query.set('chapter', chapterSlug)
  if (sceneSlug) query.set('scene', sceneSlug)
  if (!chapterSlug && !sceneSlug) query.set('contextKind', 'work')
  return work + '?' + query
}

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
  const { t: copy } = useMessages()

  return (
    <ul className={compact ? 'wo-cast wo-cast-compact' : 'wo-cast wo-cast-grid'}>
      {people.map((person) => {
        const prompt = copy('overview.characterPrompt', { name: person.name })
        return (
          <li key={person.slug} className="wo-cast-card">
            <ReaderLink className="wo-cast-link" href={person.href}>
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
                  <FieldText owner={person} field="name">{person.name.slice(0, 1)}</FieldText>
                </span>
              )}
              <span className="wo-cast-copy">
                <b><FieldText owner={person} field="name">{person.name}</FieldText></b>
                {person.role && <small><FieldText owner={person} field="role">{person.role}</FieldText></small>}
              </span>
              {compact && <Icon name="right" size={14} />}
            </ReaderLink>
            {!compact && (
              <ReaderLink
                className="wo-cast-chat"
                href={askHref(workHref)}
                aria-label={copy('overview.characterChatLabel')}
                onClick={() => saveCompanionDraft(workSlug, prompt)}
              >
                <Icon name="spark" size={12} />
                <span>{copy('overview.discussCharacter')}</span>
              </ReaderLink>
            )}
          </li>
        )
      })}
    </ul>
  )
}

type GalleryShot = Localized & { image: string; title: string; href: string; credit?: string; interfaceCredit?: boolean }

function GalleryChapter({
  chapter,
  label,
  shots,
}: {
  chapter: ChapterCard
  label: ReactNode
  shots: GalleryShot[]
}) {
  const { t: copy } = useMessages()

  const view = useReaderView()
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
          {label} · <FieldText owner={chapter} field="title">{chapter.title}</FieldText>
        </span>
        <small>{shots.length}{' '}{copy('overview.images')}</small>
      </summary>
      <div className="wo-gallery-grid">
        {shots.map((shot, index) => (
          <ReaderLink key={shot.image} href={shot.href}>
            {loadImages ? (
              <figure>
                <ResponsiveArtwork
                  reference={shot.image}
                  {...fieldAttributes(shot, "title", view.localized && view.locale)} alt={shot.title}
                  sizes="(max-width: 620px) 42vw, 260px"
                  loading="lazy"
                />
                <figcaption>
                  <FieldText owner={shot} field="title">{shot.title}</FieldText>
                  {shot.credit && <small>{shot.interfaceCredit ? shot.credit : <FieldText owner={shot} field="credit">{shot.credit}</FieldText>}</small>}
                </figcaption>
              </figure>
            ) : (
              <span>
                <FieldText owner={chapter} field="title">{chapter.title}</FieldText>{' '}{copy('overview.illustration')}{' '}{index + 1}
              </span>
            )}
          </ReaderLink>
        ))}
      </div>
    </details>
  )
}

function Gallery({ world, chapters }: { world: WorldOverview; chapters: ChapterCard[] }) {
  const { t: copy } = useMessages()

  return (
    <section id="gallery" className="wo-section">
      <h2>{copy('overview.gallery')}</h2>
      {chapters.map((chapter) => {
        const shots = [
          ...(world.completed_scope?.picks ?? [])
            .filter((pic) => pic.chapter === chapter.slug && pic.image && pic.anchor)
            .map((pic) => ({
              ...projectFields([pic, { title: "name" }]),
              interfaceCredit: true,
              image: pic.image,
              title: pic.name,
              href: chapter.href + '#illustration-' + pic.anchor,
              credit: copy('overview.sceneIllustration'),
            })),
          ...world.scenes
            .filter((s) => s.chapter_slug === chapter.slug && s.image)
            .map((s) => ({
              ...projectFields([s, { title: s.image_caption ? "image_caption" : "title", credit: "image_credit" }]),
              image: s.image!,
              title: s.image_caption || s.title,
              href: s.href,
              credit: s.image_credit,
            })),
          ...(chapter.image
            ? [
                {
                  ...projectFields([chapter, { title: chapter.image_caption ? "image_caption" : "title", credit: "image_credit" }]),
                  image: chapter.image,
                  title: chapter.image_caption || chapter.title,
                  href: chapter.href,
                  credit: chapter.image_credit,
                },
              ]
            : []),
        ]
        const identities = new Set<string | null>()
        const unique = shots.filter(shot => {
          const identity = mediaIdentity(imageUrl(shot.image) ?? shot.image)
          if (identities.has(identity)) return false
          identities.add(identity)
          return true
        })
        if (!unique.length) return null
        return (
          <GalleryChapter
            key={chapter.slug}
            chapter={chapter}
            label={<DisplayChapterLabel work={world.work} chapter={chapter} fallback={copy('overview.chapter')} />}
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
  const view = useReaderView()
  const { locale } = view
  const { t: copy } = useMessages()

  const { work } = world
  const chapters = readableChapters(world)
  const reader = useAccount()
  const guest = useBrowserRecord(
    useCallback(
      () => guestPositions(readableChapters(world).map((c) => ({
        ...c, titleLang: fieldLanguage(c, 'title'), work: work.title, workLang: fieldLanguage(work, 'title'),
        sourceTitle: readingSource(c, 'title', c.title), sourceWork: readingSource(work, 'title', work.title),
      }))),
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
  const showSceneArt = distinctArtwork(imageUrl(scene?.image), imageUrl(hero))
  const showOpeningArt = !scene && distinctArtwork(imageUrl(chapter?.image), imageUrl(hero))
  const [loaded, setLoaded] = useState(initialScene)
  const detail = loaded && sameRelease(world, loaded) && matchesWorkScene(work, chapter, selected.scene, loaded)
    ? loaded
    : initialScene && sameRelease(world, initialScene) && matchesWorkScene(work, chapter, selected.scene, initialScene)
      ? initialScene
      : undefined
  useEffect(() => {
    if (!selected.scene || detail) return
    let current = true
    const slug = selected.scene.slug
    const read = () => worldScene(work.slug, slug, knowledgeView(view))
    read().then(async data => {
      if (current && !sameRelease(world, data)) data = await read()
      if (current && sameRelease(world, data)) setLoaded(data)
    })
      .catch(() => {
        // The published scene and chapter links remain usable during a detail outage.
      })
    return () => {
      current = false
    }
  }, [work.slug, work.work_id, work.revision, selected.scene?.slug, detail, view, world._i18n?.release])
  const scope = scopeOf(world, chapters.length, locale)
  const setting = world.reader_intro?.setting || world.world_setting
  const hasGallery = chapters.some(
    (c) =>
      c.image ||
      world.scenes.some((s) => s.chapter_slug === c.slug && s.image) ||
      world.completed_scope?.picks.some((p) => p.chapter === c.slug && p.image && p.anchor),
  )
  const film = work.format === 'film'
  const label = chapter ? chapterLabel(work, chapter, chapterFormat(locale)) : ''
  const navigation: [string, string, IconName][] = [['overview', copy('overview.overview'), 'compass']]
  if (chapters.length) navigation.push(['chapters', film ? copy('overview.passage') : copy('overview.chapter'), 'book'])
  if (world.characters.length) navigation.push(['characters', copy('nav.characters'), 'people'])
  if (setting) navigation.push(['world-setting', copy('overview.world'), 'map'])
  if (hasGallery) navigation.push(['gallery', copy('overview.gallery'), 'spark'])
  const readingHref = resume
    ? resume.href + '#' + (/^[a-zA-Z0-9_-]+$/.test(resume.anchor) ? resume.anchor : 'resume')
    : chapter?.href
  const readingLabel = resume ? copy('overview.continueReading') : copy('landing.read')
  const scenePeople = detail?.scene_cast ?? []
  const previewCast = world.characters.slice(0, 4)
  const starterQuestions = companionTopics('work', work, undefined, locale)
  const openScene = (s: SceneCard) =>
    work.href + '?' + new URLSearchParams({ chapter: s.chapter_slug, scene: s.slug }) + '#current-scene'
  const currentThumb = scene?.image
    ? showSceneArt
      ? scene.image
      : undefined
    : distinctArtwork(imageUrl(chapter?.image), imageUrl(hero))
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
                  <Icon name="spark" size={12} />{copy('overview.aiCompanionSpoilerProtectionOn')}</Chip>
                <p className="wo-meta">
                  <FieldText owner={work} field="edition_label">{work.edition_label}</FieldText>
                  {scope && <span>{scope}</span>}
                </p>
              </div>
              <h1><FieldText owner={work} field="title">{work.title}</FieldText></h1>
              {(world.reader_intro?.premise || work.intro) && (
                <p className="wo-deck"><FieldText owner={world.reader_intro?.premise ? world.reader_intro : work} field={world.reader_intro?.premise ? "premise" : "intro"}>{world.reader_intro?.premise || work.intro}</FieldText></p>
              )}
              <div className="wo-actions">
                <ReaderLink className="wo-primary wo-primary-chat" href={askHref(work.href, chapter, scene)}>
                  <Icon name="spark" size={16} />
                  <span>{copy('overview.discussThisWork')}</span>
                </ReaderLink>
                {readingHref && (
                  <ReaderLink className="wo-secondary-read" href={readingHref}>
                    <Icon name="book" size={16} />
                    <span>{readingLabel}</span>
                  </ReaderLink>
                )}
              </div>
            </div>

            {hero && (
              <ReaderLink
                className="wo-hero-frame"
                href={askHref(work.href, chapter, scene)}
                aria-label={copy('overview.workChatLabel')}
              >
                <ResponsiveArtwork
                  reference={hero}
                  sizes="(max-width: 970px) 100vw, 420px"
                  widths={[480, 720]}
                  alt=""
                />
                <span className="wo-hero-frame-tag">
                  <Icon name="spark" size={12} />{copy('overview.readAndDiscuss')}</span>
              </ReaderLink>
            )}
          </div>

          <div className="wo-companion-bar" aria-label={copy('overview.aiStoryCompanion')}>
            <ReaderLink className="wo-companion-trigger" href={askHref(work.href, chapter, scene)}>
              <span className="wo-companion-dot" aria-hidden="true" />
              <span className="wo-companion-prompt">{copy('overview.askAboutASceneCharacterOrPlotPointYou')}</span>
              <span className="wo-companion-go">{copy('overview.openConversation')}{' '}<Icon name="arrow" size={14} />
              </span>
            </ReaderLink>
            {starterQuestions.length > 0 && (
              <div className="wo-companion-chips">
                {starterQuestions.map((question, idx) => {
                  return (
                    <ReaderLink
                      key={question}
                      className="wo-starter-chip"
                      href={askHref(work.href)}
                      style={{ animationDelay: `${idx * 65}ms` }}
                      onClick={() => saveCompanionDraft(work.slug, question)}
                    >
                      <Icon name="spark" size={12} />
                      <span>{question}</span>
                    </ReaderLink>
                  )
                })}
              </div>
            )}
          </div>
        </header>

        <div className="wo-columns">
          <nav className="wo-nav" aria-label={copy('overview.workContent')}>
            <GlideMenu className="wo-nav-menu" rowSelector="a[data-menu-row]">
              {navigation.map(([id, navLabel, icon]) => (
                <ReaderLink key={id} data-menu-row href={'#' + id}>
                  <Icon name={icon} size={17} />
                  {navLabel}
                </ReaderLink>
              ))}
              <ReaderLink data-menu-row className="wo-history" href={askHref(work.href)}>
                <Icon name="clock" size={17} />{copy('overview.myConversations')}</ReaderLink>
            </GlideMenu>
          </nav>

          <div className="wo-flow">
            {chapter && (
              <section className={showOpeningArt ? 'wo-opening wo-opening-card' : 'wo-opening'}>
                {showOpeningArt && chapter.image && (
                  <ReaderLink className="wo-opening-art" href={chapter.href}>
                    <ResponsiveArtwork
                      reference={chapter.image}
                      sizes="(max-width: 760px) 100vw, (max-width: 1100px) 55vw, 680px"
                      alt=""
                      loading="lazy"
                    />
                    <span className="wo-opening-badge">
                      {label === copy('overview.fullFilm') ? copy('overview.filmGuide') : <DisplayChapterLabel work={work} chapter={chapter} fallback={copy('overview.currentChapter')} />}
                    </span>
                  </ReaderLink>
                )}
                <div className="wo-opening-body">
                  {!showOpeningArt && (
                    <small className="wo-label">{label === copy('overview.fullFilm') ? copy('overview.filmGuide') : <DisplayChapterLabel work={work} chapter={chapter} fallback={copy('overview.currentChapter')} />}</small>
                  )}
                  <h2>
                    <ReaderLink href={chapter.href}><FieldText owner={chapter} field="title">{chapter.title}</FieldText></ReaderLink>
                  </h2>
                  {(selected.chapter || opening.chapter) && chapter.intro && <p><FieldText owner={chapter} field="intro">{chapter.intro}</FieldText></p>}
                  {!scene && (
                    <div className="wo-opening-actions">
                      <ReaderLink className="wo-pill-chat" href={askHref(work.href, chapter)}>
                        <Icon name="spark" size={14} />
                        <span>{film ? copy('overview.discussThisFilm') : copy('overview.discussThisEpisode')}</span>
                      </ReaderLink>
                      <ReaderLink className="wo-pill-read" href={chapter.href}>
                        <span>{film ? copy('overview.readTheGuide') : copy('overview.readThisEpisode')}</span>
                        <Icon name="arrow" size={14} />
                      </ReaderLink>
                    </div>
                  )}
                </div>
              </section>
            )}

            {scene && (
              <section id="current-scene" className="wo-scene">
                <ReaderLink className="wo-scene-art" href={openScene(scene)}>
                  {showSceneArt && scene.image && (
                    <ResponsiveArtwork
                      key={scene.image}
                      reference={scene.image}
                      sizes="(max-width: 760px) 100vw, (max-width: 1100px) 55vw, 650px"
                      {...fieldAttributes(scene, scene.image_caption ? "image_caption" : "title", view.localized && view.locale)} alt={scene.image_caption || scene.title}
                      loading="lazy"
                    />
                  )}
                  <span className="wo-place">
                    <Icon name="pin" size={13} />
                    <FieldText owner={scene} field="place">{scene.place}</FieldText>
                  </span>
                </ReaderLink>
                <div className="wo-scene-copy">
                  <h2>
                    <ReaderLink href={openScene(scene)}><FieldText owner={scene} field="title">{scene.title}</FieldText></ReaderLink>
                  </h2>
                  {detail?.scene.text && <p><FieldText owner={detail.scene} field="text">{detail.scene.text}</FieldText></p>}
                  {showSceneArt && scene.image_credit && (
                    <small className="wo-credit">
                      {scene.image_credit && <FieldText owner={scene} field="image_credit">{scene.image_credit}</FieldText>}{scene.image_credit && scene.image_caption && ' · '}{scene.image_caption && <FieldText owner={scene} field="image_caption">{scene.image_caption}</FieldText>}
                    </small>
                  )}
                  <div className="wo-scene-actions">
                    <ReaderLink className="wo-pill-chat" href={askHref(work.href, chapter, scene)}>
                      <Icon name="spark" size={15} />{copy('overview.discussThisScene')}</ReaderLink>
                    <ReaderLink className="wo-pill-read" href={detail?.return_to.href || scene.href}>
                      {detail ? copy('overview.readThisPassage') : copy('overview.openScene')} <Icon name="arrow" size={15} />
                    </ReaderLink>
                  </div>
                </div>
              </section>
            )}

            {otherScenes.length > 0 && (
              <details className="wo-gallery-row wo-scenes-disclosure">
                <summary>{scene ? copy('overview.otherScenesInThisChapter') : copy('overview.scenesInThisChapter')}</summary>
                <ul className="wo-scene-list">
                  {otherScenes.map((s) => (
                    <li key={s.slug}>
                      <ReaderLink href={openScene(s)}>
                        <span><FieldText owner={s} field="title">{s.title}</FieldText></span>
                        {s.place && <small><FieldText owner={s} field="place">{s.place}</FieldText></small>}
                      </ReaderLink>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>

          <aside className="wo-context" aria-label={copy('overview.readingAndRelatedLinks')}>
            <section className="wo-companion-aside">
              <div className="wo-companion-aside-head">
                <Icon name="spark" size={15} />
                <h2>{copy('overview.aiReadingCompanion')}</h2>
              </div>
              <p className="wo-companion-aside-desc">{copy('overview.discussTheStoryUpToTheEpisodeYouHave')}</p>
              <ReaderLink className="wo-aside-cta" href={askHref(work.href, chapter, scene)}>
                <Icon name="spark" size={14} />
                <span>{copy('overview.openFullConversation')}</span>
                <Icon name="arrow" size={14} />
              </ReaderLink>
            </section>

            {chapter && (
              <section>
                <h2>{scene ? copy('landing.currentScene') : copy('overview.currentChapter')}</h2>
                <ReaderLink className="wo-current" href={scene?.href || chapter.href}>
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
                    <DisplayChapterLabel work={work} chapter={chapter} /> · <FieldText owner={chapter} field="title">{chapter.title}</FieldText>
                  </small>
                  <b><FieldText owner={scene?.title ? scene : chapter} field="title">{scene?.title || chapter.title}</FieldText></b>
                  {scene?.place && (
                    <span>
                      <Icon name="pin" size={13} />
                      <FieldText owner={scene} field="place">{scene.place}</FieldText>
                    </span>
                  )}
                </ReaderLink>
              </section>
            )}

            {scenePeople.length > 0 ? (
              <section>
                <h2>{copy('overview.charactersInThisScene')}</h2>
                <Cast people={scenePeople} workHref={work.href} workSlug={work.slug} compact />
              </section>
            ) : (
              world.characters.length > 0 && (
                <section>
                  <h2>{copy('overview.charactersInThisWork')}</h2>
                  <Cast people={previewCast} workHref={work.href} workSlug={work.slug} compact />
                  <ReaderLink className="wo-all-cast" href="#characters">{copy('overview.browseCharacters')}{' '}{world.characters.length}{' '}{copy('overview.characters')}<Icon name="arrow" size={14} />
                  </ReaderLink>
                </section>
              )
            )}

            <section>
              <h2>{copy('overview.workOverview')}</h2>
              <dl>
                <div>
                  <dt>{copy('overview.edition')}</dt>
                  <dd><FieldText owner={work} field={work.edition_label ? "edition_label" : "title"}>{work.edition_label || work.title}</FieldText></dd>
                </div>
                {scope && (
                  <div>
                    <dt>{copy('overview.discussionCoverage')}</dt>
                    <dd>{scope}</dd>
                  </div>
                )}
                {resume && (
                  <div>
                    <dt>{copy('overview.readingProgress')}</dt>
                    <dd>
                      <ReaderLink href={readingHref}>
                        <SourceText lang={positionLanguage(resume.title, resume.titleLang)}>{resume.title}</SourceText> · {resume.percent}%
                      </ReaderLink>
                    </dd>
                  </div>
                )}
              </dl>
            </section>

            <section>
              <h2>{copy('overview.keepExploring')}</h2>
              <div className="wo-next">
                {scene && (
                  <ReaderLink href={askHref(work.href, chapter, scene)}>{copy('overview.discuss')}<FieldText owner={scene} field="title">{scene.title}</FieldText>{locale === 'zh' ? '」' : copy('exploration.discussSuffix')}<Icon name="arrow" size={14} />
                  </ReaderLink>
                )}
                {setting && (
                  <ReaderLink href="#world-setting">{copy('overview.exploreTheStorySetting')}<Icon name="arrow" size={14} />
                  </ReaderLink>
                )}
                {scenePeople[0] ? (
                  <ReaderLink href={scenePeople[0].href}>{copy('overview.meet')}<FieldText owner={scenePeople[0]} field="name">{scenePeople[0].name}</FieldText>
                    <Icon name="arrow" size={14} />
                  </ReaderLink>
                ) : (
                  <ReaderLink href={askHref(work.href)}>{copy('overview.discuss2')}<FieldText owner={work} field="title">{work.title}</FieldText>{copy('exploration.discussSuffix')}<Icon name="arrow" size={14} />
                  </ReaderLink>
                )}
              </div>
            </section>
          </aside>

          <div className="wo-index">
            {chapters.length > 0 && (
              <section id="chapters" className="wo-section">
                <div className="wo-section-head">
                  <h2>{film ? copy('overview.passage') : copy('overview.chapter')}</h2>
                  <small>{chapters.length}{' '}{copy('overview.entries')}</small>
                </div>
                <ul className={chapters.some((c) => imageUrl(c.image)) ? 'wo-directory wo-directory-visual' : 'wo-directory'}>
                  {chapters.map((c) => {
                    const chLabel = chapterLabel(work, c, chapterFormat(locale))
                    const hasThumb = Boolean(imageUrl(c.image))
                    return (
                      <li key={c.slug} className="wo-chapter-card">
                        <ReaderLink className="wo-chapter-main" href={c.href}>
                          {hasThumb && c.image && (
                            <span className="wo-chapter-thumb">
                              <ResponsiveArtwork
                                reference={c.image}
                                widths={thumbnailWidths}
                                sizes="(max-width: 680px) 92vw, 320px"
                                alt=""
                                loading="lazy"
                              />
                              {chLabel && <span className="wo-chapter-badge"><DisplayChapterLabel work={work} chapter={c} /></span>}
                            </span>
                          )}
                          <span className="wo-chapter-copy">
                            {!hasThumb && chLabel && <small><DisplayChapterLabel work={work} chapter={c} /></small>}
                            <b><FieldText owner={c} field="title">{c.title}</FieldText></b>
                          </span>
                          {!hasThumb && <Icon name="arrow" size={16} />}
                        </ReaderLink>
                        {hasThumb && (
                          <div className="wo-chapter-foot">
                            <ReaderLink className="wo-chapter-ask" href={askHref(work.href, c)}>
                              <Icon name="spark" size={12} />
                              <span>{film ? copy('overview.discussThisPassage') : copy('overview.discussThisEpisode2')}</span>
                            </ReaderLink>
                            <ReaderLink className="wo-chapter-read" href={c.href}>
                              <span>{copy('overview.read')}</span>
                              <Icon name="arrow" size={12} />
                            </ReaderLink>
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
                  <h2>{copy('page.characters.title')}</h2>
                  <small>{world.characters.length}{' '}{copy('overview.characters')}</small>
                </div>
                <Cast people={world.characters} workHref={work.href} workSlug={work.slug} />
              </section>
            )}

            {setting && (
              <section id="world-setting" className="wo-section">
                <h2>{copy('overview.world')}</h2>
                <div className="wo-setting-card">
                  <p><FieldText owner={world.reader_intro?.setting ? world.reader_intro : world} field={world.reader_intro?.setting ? "setting" : "world_setting"}>{setting}</FieldText></p>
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
