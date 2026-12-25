import { EpisodeRoleplay } from './episode-roleplay'
import { fieldAttributes, fieldLanguage } from '../translations/provenance'
import { useReaderView } from '../i18n/provider'
import { DisplayChapterLabel } from '../reader/chapter-label'
import type { ReactNode } from 'react'
import { FieldText, ReaderLink, useFieldAttributes } from '../global/reader-view'
import { useMessages } from '../i18n/provider'
import { chapterReading, originalLocators } from '../reader/chapter-reading'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { thumbnailWidths } from '../../lib/images'
import { Icon } from '../post/icons'
import { Button, Layout, SectionHeader } from '../post/design'
import type {
  EpisodeIllustration,
  ChapterCard,
  ChapterDetail,
  CharacterCard,
  CharacterDetail,
  ReadingBlock,
  SceneCard,
  SceneDetail,
  WorldCard,
  WorldOverview,
} from '@anime/global-shared/knowledge'
import { Save } from '../post/storage'
import { readingExcerpt, readingSource, ReadingProgress } from '../post/progress'
import { Fragment } from 'react'
import { Exploration } from './exploration'
import { explorationSessionId } from '@anime/global-shared/exploration'
import { WorkOverview } from './work-overview'
import { workSelection } from './work-selection'

export function WorldTrail({ work }: { work: WorldCard }) {
  const { t: copy } = useMessages()

  return (
    <nav className="world-trail" aria-label={copy('world.workNavigation')}>
      <ReaderLink href="/">{copy('world.discover')}</ReaderLink>
      <Icon name="right" size={12} />
      <ReaderLink href={work.href}><FieldText owner={work} field="title">{work.title}</FieldText></ReaderLink>
    </nav>
  )
}

function PeopleList({ people }: { people: CharacterCard[] }) {
  return (
    <div className="world-cast">
      {people.map((person) => (
        <ReaderLink key={person.slug} href={person.href}>
          {person.portrait && (
            <ResponsiveArtwork
              reference={person.portrait}
              sizes="52px"
              widths={[240]}
              width="52"
              height="52"
              alt=""
              loading="lazy"
            />
          )}
          <span>
            <strong><FieldText owner={person} field="name">{person.name}</FieldText></strong>
            <small><FieldText owner={person} field="role">{person.role}</FieldText></small>
          </span>
          <Icon name="forward" size={16} />
        </ReaderLink>
      ))}
    </div>
  )
}

function ChapterList({ work, chapters }: { work: WorldCard; chapters: ChapterCard[] }) {
  return (
    <div className="world-chapters">
      {chapters.map((chapter) => (
        <ReaderLink key={chapter.slug} href={chapter.href}>
          {chapter.image && (
            <ResponsiveArtwork
              className="chapter-thumb"
              reference={chapter.image}
              sizes="auto, (max-width: 600px) calc(100vw - 32px), clamp(100px, 18vw, 184px)"
              widths={thumbnailWidths}
              alt=""
              loading="lazy"
            />
          )}
          <div>
            <small><DisplayChapterLabel work={work} chapter={chapter} /></small>
            <h3><FieldText owner={chapter} field="title">{chapter.title}</FieldText></h3>
            <p><FieldText owner={chapter} field="intro">{chapter.intro}</FieldText></p>
          </div>
          <Icon name="arrow" size={18} />
        </ReaderLink>
      ))}
    </div>
  )
}

export function SceneLink({ scene }: { scene: SceneCard }) {
  const { t: copy } = useMessages()

  return (
    <ReaderLink className="world-scene-link" href={scene.href}>
      {scene.image ? (
        <ResponsiveArtwork
          className="scene-thumb"
          reference={scene.image}
          sizes="clamp(78px, 14vw, 132px)"
          widths={thumbnailWidths}
          alt=""
          loading="lazy"
        />
      ) : (
        <Icon name="compass" />
      )}
      <span>
        <small>{copy('world.viewScene')}{' '}<FieldText owner={scene} field="place">{scene.place}</FieldText></small>
        <strong><FieldText owner={scene} field="title">{scene.title}</FieldText></strong>
      </span>
      <Icon name="arrow" />
    </ReaderLink>
  )
}

export function Hero({
  work,
  owner,
  title,
  label,
  summary,
  image,
  focus,
}: {
  work: WorldCard
  owner?: unknown
  title: string
  label: ReactNode
  summary?: string
  image?: string
  focus?: number
}) {
  return (
    <header
      className={'world-cover ' + (image ? 'world-photo' : 'world-record')}
    >
      {image && (
        <ResponsiveArtwork
          reference={image}
          sizes="min(calc(100vw - 32px), 1280px)"
          alt=""
          fetchPriority="high"
          style={
            focus == null ? undefined : { objectPosition: `50% ${focus}%` }
          }
        />
      )}
      <div className="world-cover-text">
        <small>{label}</small>
        <h1><FieldText owner={owner} field="title">{title}</FieldText></h1>
        {summary && <p><FieldText owner={owner} field="intro">{summary}</FieldText></p>}
      </div>
      {!image && work.slug === 'cowboy-bebop-tv' && (
        <span className="record-wordmark" aria-hidden="true">
          {work.title === title ? 'COWBOY BEBOP' : 'BEBOP'}
        </span>
      )}
    </header>
  )
}

function IllustratedOpening({
  owner,
  image,
  title,
  label,
  summary,
  caption,
  credit,
}: {
  owner?: unknown
  image: string
  title: string
  label: ReactNode
  summary?: string
  caption?: string
  credit?: string
}) {
  const artAttributes = useFieldAttributes(owner, caption ? "image_caption" : "title")
  return (
    <header className="illustrated-opening">
      <figure>
        <ResponsiveArtwork
          reference={image}
          sizes="(max-width: 680px) calc(100vw - 32px), min(54vw, 728px)"
          {...artAttributes} alt={caption || title}
          fetchPriority="high"
          width="1440"
          height="960"
        />
        {(credit || caption) && (
          <figcaption>
            {credit && <FieldText owner={owner} field="image_credit">{credit}</FieldText>}{credit && caption && ' · '}{caption && <FieldText owner={owner} field="image_caption">{caption}</FieldText>}
          </figcaption>
        )}
      </figure>
      <div>
        <small className="world-kicker">{label}</small>
        <h1><FieldText owner={owner} field="title">{title}</FieldText></h1>
        {summary && <p><FieldText owner={owner} field="intro">{summary}</FieldText></p>}
      </div>
    </header>
  )
}

const isFeatureFilm = (work: WorldCard) => work.format === 'film'

export function WorkPage({ search = '', initialScene, ...world }: WorldOverview & { search?: string; initialScene?: SceneDetail }) {
  const params = new URLSearchParams(search)
  const session = explorationSessionId(params.get('session'))
  const selected = workSelection(world, params)
  if (session || params.get('explore') === '1') {
    return <Exploration work={world.work} overview={world} routeSession={session} {...(session ? {} : selected)}
      workEntry={params.get('contextKind') === 'work'} chapters={world.chapters ?? world.storylines.flatMap(line => line.chapters)} scenes={world.scenes} />
  }
  return <WorkOverview world={world} selected={selected} initialScene={initialScene}/>
}
export function PersonPage(page: CharacterDetail) {
  const { work, character, appearances, intro } = page
  const artAttributes = useFieldAttributes(character, "name")
  const { t: copy } = useMessages()

  return (
    <Layout active="cast">
      <WorldTrail work={work} />
      <header className="person-opening">
        {character.portrait && (
          <ResponsiveArtwork
            reference={character.portrait}
            sizes="(max-width: 600px) min(calc(100vw - 32px), 430px), min(42vw, 350px)"
            widths={thumbnailWidths}
            {...artAttributes} alt={character.name}
            fetchPriority="high"
          />
        )}
        <div>
          <small className="world-kicker"><FieldText owner={work} field="title">{work.title}</FieldText>{' '}{copy('world.characters')}</small>
          <h1><FieldText owner={character} field="name">{character.name}</FieldText></h1>
          <p className="person-role"><FieldText owner={character} field="role">{character.role}</FieldText></p>
          {intro && <p id="character-intro"><FieldText owner={page} field="intro">{intro}</FieldText></p>}
        </div>
      </header>
      <div className="world-body">
        <Exploration work={work} person={character} chapters={appearances} />
        <section className="world-section" aria-label={copy('world.chapterAppearances')}>
          <SectionHeader>{copy('world.chapterAppearances')}</SectionHeader>
          <ChapterList work={work} chapters={appearances} />
        </section>
      </div>
    </Layout>
  )
}

export function ReadingBlocks({
  blocks,
  illustrations = [],
}: {
  blocks: ReadingBlock[]
  illustrations?: EpisodeIllustration[]
}) {
  const view = useReaderView()
  return (
    <div id="prose" className="prose">
      {blocks.map((block) => (
        <Fragment key={block.key}>
          {[...new Set([...block.anchors.slice(1), `reading-${block.key}`])].filter(id => id !== (block.anchors[0] ?? `reading-${block.key}`)).map((id) => (
            <span key={id} id={id} aria-hidden="true" />
          ))}
          <p id={block.anchors[0] ?? `reading-${block.key}`} data-block={block.key} data-reading-lang={fieldLanguage(block, 'text')}
            data-reading-source={readingExcerpt(readingSource(block, 'text', block.text))}>
            <FieldText owner={block} field="text">{block.text}</FieldText>
          </p>
          {illustrations
            .filter((pic) => pic.block === block.key)
            .map((pic) => (
              <figure
                className="episode-plate"
                id={'illustration-' + pic.anchor}
                key={pic.anchor}
              >
                <ResponsiveArtwork
                  reference={pic.image}
                  sizes="auto, min(calc(100vw - 32px), 690px)"
                  {...fieldAttributes(pic, "name", view.localized && view.locale)} alt={pic.name}
                  width="1536"
                  height="1024"
                  loading="lazy"
                />
                <figcaption><FieldText owner={pic} field="name">{pic.name}</FieldText></figcaption>
              </figure>
            ))}
        </Fragment>
      ))}
    </div>
  )
}

export function Sources({ items }: { items: ChapterDetail['attribution'] }) {
  const { t: copy } = useMessages()

  const links = [
    ...new Set(
      items.map((p) => p.uri).filter((uri) => uri.startsWith('https://')),
    ),
  ]
  const locations = originalLocators(items)
  return (
    <>
      {links.map((url) => (
        <ReaderLink key={url} className="world-source" href={url}>{copy('world.viewSource')}{' '}{new URL(url).hostname}
          {locations.filter(item => item.uri === url).map((item, index) => <Fragment key={index}>
            {' · '}<FieldText owner={item} field="locator">{item.locator}</FieldText>
          </Fragment>)}{' ↗'}
        </ReaderLink>
      ))}
    </>
  )
}

export function ChapterPage(page: ChapterDetail) {
  const view = useReaderView()
  const { t: copy } = useMessages()

  const { work, chapter, research, accepted_art, next_chapter, scenes, attribution } = page
  const reading = chapterReading(page)
  return (
    <Layout active="stories">
      <WorldTrail work={work} />
      <ReadingProgress slug={chapter.href} href={chapter.href} title={chapter.title} work={work.title} containerId="chapter-body"
        titleLang={fieldLanguage(chapter, 'title')} workLang={fieldLanguage(work, 'title')}
        sourceTitle={readingSource(chapter, 'title', chapter.title)} sourceWork={readingSource(work, 'title', work.title)} />
      {accepted_art?.length ? (
        <header className="column episode-heading">
          <small className="world-kicker">
            <FieldText owner={work} field="title">{work.title}</FieldText> · <DisplayChapterLabel work={work} chapter={chapter} filmLabel={copy('world.filmGuide')} />
            {!isFeatureFilm(work) && copy('world.episodeGuideLeading')}
          </small>
          <h1><FieldText owner={chapter} field="title">{chapter.title}</FieldText></h1>
          <p><FieldText owner={chapter} field="intro">{chapter.intro}</FieldText></p>
        </header>
      ) : chapter.image && work.origin === 'external' ? (
        <IllustratedOpening
          owner={chapter}
          image={chapter.image}
          caption={chapter.image_caption}
          credit={chapter.image_credit}
          title={chapter.title}
          label={<DisplayChapterLabel work={work} chapter={chapter} />}
          summary={chapter.intro}
        />
      ) : (
        <Hero
          owner={chapter}
          work={work}
          title={chapter.title}
          label={<DisplayChapterLabel work={work} chapter={chapter} />}
          summary={chapter.intro}
          image={chapter.image}
        />
      )}
      <div className="column"><EpisodeRoleplay title={work.title} work={work.slug} chapter={chapter.slug} locale={view.locale} loginPath={view.localized ? '/' + view.locale + '/login' : '/login'} /><Exploration work={work} chapter={chapter} /></div>
      <article className="column world-reading" id="chapter-body">
        <Save href={chapter.href} title={chapter.title} work={work.title} />
        {reading.kind === 'research' ? (
          <>
            <section className="episode-guide" aria-label={copy('world.episodeStory')}>
              <div className="prose">
                {reading.paragraphs.map((p, i) => (
                  <p key={p.key} id={`reading-${p.key}`} data-block={i + 1} data-reading-lang={fieldLanguage(p, 'text')}
                    data-reading-source={readingExcerpt(readingSource(p, 'text', p.text))}><FieldText owner={p} field="text">{p.text}</FieldText></p>
                ))}
              </div>
            </section>
            {reading.blocks.map((b) => {
              const linked = scenes.find(s => b.anchors.includes("passage-" + s.slug))
              return (
              <aside className="scene-passage" key={b.key}>
                <small><FieldText owner={linked} field="title">{linked?.title}</FieldText></small>
                <ReadingBlocks blocks={[b]} />
              </aside>
              )
            })}
          </>
        ) : (
          <ReadingBlocks
            blocks={reading.blocks}
            illustrations={reading.kind === 'published' ? accepted_art ?? [] : undefined}
          />
        )}
        <Save href={chapter.href} title={chapter.title} work={work.title} />
        {scenes.map((s) => (
          <SceneLink key={s.slug} scene={s} />
        ))}
        {next_chapter && research && (
          <Button href={next_chapter.href}>{copy('world.nextEpisode')}{' '}<FieldText owner={next_chapter} field="title">{next_chapter.title}</FieldText>
          </Button>
        )}
        {!research && <Sources items={attribution} />}
      </article>
    </Layout>
  )
}
export function ScenePage({
  work,
  chapter,
  scene,
  scene_cast,
  return_to,
  attribution,
}: SceneDetail) {
  const view = useReaderView()
  const { t: copy } = useMessages()

  return (
    <Layout active="stories">
      <WorldTrail work={work} />
      {scene.image ? (
        <IllustratedOpening
          owner={scene}
          image={scene.image}
          title={scene.title}
          label={<>{copy('world.sceneTrailing')} <FieldText owner={scene} field="place">{scene.place}</FieldText></>}
          caption={scene.image_caption}
          credit={scene.image_credit}
        />
      ) : (
        <Hero
          owner={scene}
          work={work}
          title={scene.title}
          label={<>{copy('world.sceneTrailing')} <FieldText owner={scene} field="place">{scene.place}</FieldText></>}
          image={chapter.image}
        />
      )}
      <article className="column world-reading">
        <small className="world-kicker">
          <DisplayChapterLabel work={work} chapter={chapter} /> · <FieldText owner={chapter} field="title">{chapter.title}</FieldText>
        </small>
        <div className="prose">
          <p><FieldText owner={scene} field="text">{scene.text}</FieldText></p>
        </div>
        <Button href={return_to.href}>{copy('world.backToChapter')}{' '}<FieldText owner={chapter} field="title">{chapter.title}</FieldText></Button>
        <section className="world-section">
          <SectionHeader>{copy('world.charactersInThisScene')}</SectionHeader>
          <PeopleList people={scene_cast} />
        </section>
        <EpisodeRoleplay title={work.title} work={work.slug} chapter={chapter.slug} locale={view.locale} loginPath={view.localized ? '/' + view.locale + '/login' : '/login'} />
        <Exploration work={work} chapter={chapter} scene={scene} />
        <Sources items={attribution} />
      </article>
    </Layout>
  )
}
