import { fieldAttributes, fieldLanguage, pageCoverage } from '../translations/provenance'
import { useReaderView } from '../i18n/provider'
import { FieldText, ReaderLink, useDisplayHref } from '../global/reader-view'
import { ChapterLabelText } from '../reader/chapter-label'
import { useMessages } from '../i18n/provider'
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
import { weeklyChapterHref } from './weekly-updates'
import { weeklyLabels } from './weekly-labels'
import { WeeklySection } from './weekly-section'
import './discover.css'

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
  const { t: copy } = useMessages()

  return (
    <ReaderLink className="folio-tile" href={work.href}>
      <div className="folio-cover">
        <DiscoverImage reference={work.image} sizes={sizes} loading="lazy" />
      </div>
      <small><FieldText owner={work} field="edition">{work.edition}</FieldText></small>
      <strong><FieldText owner={work} field="title">{work.title}</FieldText></strong>
      <p>{copy('discover.storiesToRead', { count: work.chapters })}</p>
    </ReaderLink>
  )
}
function PortraitTile({ person, sizes }: { person: Portrait; sizes?: string }) {
  return (
    <ReaderLink className="folio-person" href={person.href}>
      <div className="folio-portrait">
        {person.image ? (
          <DiscoverImage reference={person.image} sizes={sizes} loading="lazy" />
        ) : (
          <Icon name="people" size={36} />
        )}
      </div>
      <small><FieldText owner={person} field="work">{person.work}</FieldText></small>
      <strong><FieldText owner={person} field="title">{person.title}</FieldText></strong>
      <p><FieldText owner={person} field="subtitle">{person.subtitle}</FieldText></p>
    </ReaderLink>
  )
}
function ChapterRow({ story, sizes }: { story: StoryEntry; sizes?: string }) {
  return (
    <ReaderLink className="folio-chapter" href={story.href}>
      <div className="folio-thumb">
        <DiscoverImage reference={story.image} sizes={sizes} loading="lazy" />
      </div>
      <div>
        <small>
          <FieldText owner={story} field="work">{story.work}</FieldText> · <ChapterLabelText owner={story} label={{ kind: story.labelKind ?? 'authored', text: story.label }} />
        </small>
        <strong><FieldText owner={story} field="title">{story.title}</FieldText></strong>
        <p><FieldText owner={story} field="subtitle">{story.subtitle}</FieldText></p>
      </div>
    </ReaderLink>
  )
}
export function DiscoverHome({
  page,
}: {
  page: Awaited<ReturnType<typeof discoverHome>>
}) {
  const { t: copy } = useMessages()

  const [lead, ...features] = page.featured
  const view = useReaderView()
  const episode = page.episode
  return (
    <Layout active="discover" coverage={pageCoverage(page, "home")}>
      {lead ? (
        <section className="folio-feature" aria-label={copy('discover.featuredWorks')}>
          <article className="folio-lead">
            <DiscoverImage
              reference={lead.image}
              className="folio-art"
              loading="eager"
              fetchPriority="high"
              widths={leadWidths}
              sizes={features.length ? '(max-width: 650px) 100vw, min(68vw, 884px)' : 'min(100vw, 1280px)'}
            />
            <div className="folio-copy" data-pinned={episode ? true : undefined}>
              <small>
                <Icon name="spark" size={15} />{copy('discover.featured')}{' '}<i /> <FieldText owner={lead} field="edition">{lead.edition}</FieldText>
              </small>
              <h1>
                <ReaderLink href={lead.href}><FieldText owner={lead} field="title">{lead.title}</FieldText></ReaderLink>
              </h1>
              <p><FieldText owner={lead} field="intro">{lead.intro}</FieldText></p>
              <ReaderLink className="button" href={episode ? weeklyChapterHref(episode) : lead.href}>
                {episode ? weeklyLabels[view.locale].chat(episode.episode) : copy('discover.openWork')}{' '}<Icon name="arrow" size={16} />
              </ReaderLink>
            </div>
          </article>
          {features.length > 0 && (
            <div className="folio-companions">
              {features.map((w) => (
                <ReaderLink href={w.href} key={w.href}>
                  <DiscoverImage
                    reference={w.image}
                    className="folio-art"
                    sizes="(max-width: 650px) calc(50vw - 20px), min(30vw, 384px)"
                    fetchPriority="low"
                  />
                  <div>
                    <small><FieldText owner={w} field="edition">{w.edition}</FieldText></small>
                    <strong><FieldText owner={w} field="title">{w.title}</FieldText></strong>
                  </div>
                  <Icon name="forward" size={20} />
                </ReaderLink>
              ))}
            </div>
          )}
        </section>
      ) : (
        <h1>{copy('discover.discoverWorks')}</h1>
      )}
      <WeeklySection updates={page.weekly} />
      <ContinueReading />
      <section className="folio-section" id="world">
        <SectionHeader href="/works" link={copy('discover.allWorksCount', { count: page.total })}>{copy('discover.findAWork')}</SectionHeader>
        {page.covers.length > 0 ? (
          <div className="folio-strip">
            {page.covers.map((w) => (
              <WorkTile work={w} sizes={stripSizes} key={w.href} />
            ))}
          </div>
        ) : (
          <ReaderLink href="/works">{copy('discover.allWorks')}</ReaderLink>
        )}
      </section>
      {page.portraits.length > 0 && (
        <section className="folio-section">
          <SectionHeader href="/characters" link={copy('discover.allCharacters')}>{copy('discover.meetTheCharacters')}</SectionHeader>
          <div className="folio-strip">
            {page.portraits.map((p) => (
              <PortraitTile person={p} sizes={stripSizes} key={p.href} />
            ))}
          </div>
        </section>
      )}
      {page.stories.length > 0 && (
        <section className="folio-section">
          <SectionHeader href="/stories" link={copy('discover.allChapters')}>{copy('discover.pickAStory')}</SectionHeader>
          <div className="folio-chapters">
            {page.stories.map((c) => (
              <ChapterRow story={c} sizes={chapterSizes} key={c.href} />
            ))}
          </div>
        </section>
      )}
      {page.scenes.length > 0 && (
        <section className="folio-section">
          <SectionHeader>{copy('discover.storyScenes')}</SectionHeader>
          <div className="folio-scenes">
            {page.scenes.map((scene) => (
              <ReaderLink href={scene.href} key={scene.href}>
                <DiscoverImage reference={scene.image} sizes={sceneSizes} loading="lazy" />
                <div>
                  <small>
                    <FieldText owner={scene} field="work">{scene.work}</FieldText> · <FieldText owner={scene} field="place">{scene.place}</FieldText>
                  </small>
                  <strong><FieldText owner={scene} field="title">{scene.title}</FieldText></strong>
                </div>
              </ReaderLink>
            ))}
          </div>
        </section>
      )}
    </Layout>
  )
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
  const display = useDisplayHref()
  const { t: copy } = useMessages()
  const titles = {
    works: copy('page.works.title'),
    characters: copy('page.characters.title'),
    stories: copy('page.stories.title'),
  }

  const { groups, options } = page
  const isCast = kind === 'characters',
    isWorks = kind === 'works'
  const view = useReaderView()
  const { localized } = view
  const count = groups.reduce(
    (n, g) =>
      n + (isWorks ? 1 : isCast ? g.portraits.length : g.stories.length),
    0,
  )
  const portraits = groups
    .flatMap((g) => g.portraits.map((person, index) => ({ person, index })))
    .sort((a, b) => a.index - b.index)
  const label = isWorks
    ? copy('discover.searchForAWorkOrEdition')
    : isCast
      ? copy('discover.searchForACharacterOrWork')
      : copy('discover.searchForAChapterOrWork')
  return (
    <Layout coverage={pageCoverage(page, kind)} active={isWorks ? 'works' : isCast ? 'cast' : 'stories'}>
      <header className="folio-index-head">
        <h1>{titles[kind]}</h1>
        <form action={display('/' + kind)} method="get" key={JSON.stringify(search)}>
          {!isWorks && (
            <select
              aria-label={copy('discover.filterByWork')}
              name="work"
              defaultValue={search.work ?? ''}
              onChange={(e) => e.currentTarget.form?.requestSubmit()}
            >
              <option value="">{copy('discover.allWorks')}</option>
              {options.map((w) => {
                const showEdition = w.edition && (!localized || fieldLanguage(w, 'title') === fieldLanguage(w, 'edition'))
                return <option {...fieldAttributes(w, 'title', view.localized && view.locale)} key={w.slug} value={w.slug}>
                  {showEdition ? w.title + ' · ' + w.edition : w.title}
                </option>
              })}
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
            <button type="submit">{copy('discover.search')}</button>
          </div>
        </form>
      </header>
      <div className="folio-results">
        <span>
          {copy(isWorks ? 'discover.works' : isCast ? 'discover.characters' : 'discover.stories', { count })}
        </span>
        {(search.q || search.work) && <ReaderLink href={'/' + kind}>{copy('discover.clearFilters')}</ReaderLink>}
        {isWorks && <ReaderLink href="/knowledge">{copy('discover.workLookup')}</ReaderLink>}
      </div>
      {count === 0 ? (
        <p className="folio-empty">
          {search.q || search.work ? copy('discover.noMatchesTryADifferentNameOrClearThe') : copy(isWorks ? 'discover.emptyWork' : isCast ? 'discover.emptyCast' : 'discover.emptyChapter')}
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
              <small><FieldText owner={g.work} field="edition">{g.work.edition}</FieldText></small>
              <h2>
                <ReaderLink href={g.work.href}>
                  <FieldText owner={g.work} field="title">{g.work.title}</FieldText> <Icon name="forward" size={16} />
                </ReaderLink>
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
