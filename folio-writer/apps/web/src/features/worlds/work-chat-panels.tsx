import { ChapterLabelText, DisplayChapterLabel } from '../reader/chapter-label'
import { SourceText, ReaderLink } from '../global/reader-view'
import { useReaderView, useMessages } from '../i18n/provider'
import type { ChapterCard, CharacterCard, SceneCard, SceneDetail, WorldOverview } from '@anime/shared/knowledge'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { SectionHeader } from '../post/design'
import { Icon } from '../post/icons'
import { companionChapterLabel, readableChapters, scopeOf } from './work-chat-data'

type LinkTo = (href: string) => string | undefined

export function CompanionChapterLabel({ work, chapter }: { work: WorldOverview['work']; chapter: ChapterCard }) {
  const { locale } = useReaderView()
  const { prefix, label } = companionChapterLabel(work, chapter, locale)
  return <>{prefix}{label && <ChapterLabelText label={label} />}</>
}

function Chapters({ chapters, work, currentSlug, linkTo }: { chapters: ChapterCard[]; work: WorldOverview['work']; currentSlug?: string; linkTo: LinkTo }) {
  return <ol className="wc-list wc-chapters">{chapters.map(c => <li key={c.slug}>
    <ReaderLink href={linkTo(c.href)} aria-current={c.slug === currentSlug ? 'page' : undefined}>
      <small><DisplayChapterLabel work={work} chapter={c} /></small>
      <span><SourceText>{c.title}</SourceText></span>
    </ReaderLink>
  </li>)}</ol>
}

function Cast({ people, linkTo }: { people: CharacterCard[]; linkTo: LinkTo }) {
  return <ul className="wc-list wc-cast">{people.map(p => <li key={p.slug}><ReaderLink href={linkTo(p.href)}>
    {p.portrait ? <ResponsiveArtwork reference={p.portrait} widths={[240]} sizes="36px" width={36} height={36} loading="lazy" alt="" /> : <span className="wc-initial" aria-hidden="true"><SourceText>{p.name[0]}</SourceText></span>}
    <span><SourceText>{p.name}</SourceText><small><SourceText>{p.role}</SourceText></small></span>
  </ReaderLink></li>)}</ul>
}

export function WorkInfo({ world, chapterSlug, toStory, linkTo }: {
  world: WorldOverview
  chapterSlug?: string
  toStory: () => void
  linkTo: LinkTo
}) {
  const { t: copy } = useMessages()

  const { work } = world
  const chapters = readableChapters(world)
  return <div className="wc-info">
    <nav aria-label={copy('chat.workNavigation')} className="wc-index">
      <button type="button" className="wc-index-story" onClick={toStory}><Icon name="book" size={15}/>{copy('chat.discussTheStory')}</button>
      <details open>
        <summary>
          <span>{copy('landing.chapters')}</span>
          {chapters.length > 0 && <small>{chapters.length}</small>}
        </summary>
        {chapters.length ? <Chapters linkTo={linkTo} chapters={chapters} work={work} currentSlug={chapterSlug}/> : <p className="wc-empty-hint">{copy('chat.chaptersAreStillBeingAdded')}</p>}
      </details>
      {!!world.characters.length && <details>
        <summary>
          <span>{copy('page.characters.title')}</span>
          <small>{world.characters.length}</small>
        </summary>
        <Cast linkTo={linkTo} people={world.characters}/>
      </details>}
      {!!world.scenes.length && <details>
        <summary>
          <span>{copy('chat.scenesFromTheStory')}</span>
          <small>{world.scenes.length}</small>
        </summary>
        <ul className="wc-list">{world.scenes.map(s => <li key={s.slug}><ReaderLink href={linkTo(s.href)}><SourceText>{s.title}</SourceText></ReaderLink></li>)}</ul>
      </details>}
    </nav>
  </div>
}

export function StoryClues({ world, chapter, scene, scenePage, openingCharacters, overviewHref, linkTo }: {
  world: WorldOverview
  chapter?: ChapterCard
  scene?: SceneCard
  scenePage?: SceneDetail
  openingCharacters: string[]
  overviewHref: string
  linkTo: LinkTo
}) {
  const { locale } = useReaderView()
  const { t: copy } = useMessages()

  const { work } = world
  const chapters = readableChapters(world)
  const cast = scene ? scenePage?.scene_cast ?? [] : world.characters.filter(person => openingCharacters.includes(person.slug))
  const active = scene ?? chapter
  const setting = world.reader_intro?.setting || world.world_setting
  const premise = world.reader_intro?.premise || work.intro
  const scopeText = scopeOf(world, chapters.length, locale) || copy('chat.discussThisWork')
  const hasGallery = Boolean(world.completed_scope?.picks.length || world.scenes.some(s => s.image) || chapters.some(c => c.image))

  return <div className="wc-clues">
    <section className="wc-right-overview">
      <SectionHeader>{copy('chat.workOverview')}</SectionHeader>
      {work.hero_asset_key && (
        <ReaderLink className="wc-overview-cover" href={overviewHref}>
          <ResponsiveArtwork className="wc-cover" reference={work.hero_asset_key} sizes="280px" widths={[240, 480]} alt="" />
        </ReaderLink>
      )}
      <div className="wc-overview-meta">
        <h1><SourceText>{work.title}</SourceText></h1>
        {work.edition_label && <p className="wc-overview-edition"><SourceText>{work.edition_label}</SourceText></p>}
        <div className="wc-overview-pills">
          <span className="wc-scope">{scopeText}</span>
          {hasGallery && <ReaderLink className="wc-gallery-pill" href={work.href + '#gallery'}><Icon name="map" size={13}/>{copy('chat.viewGallery')}</ReaderLink>}
        </div>
        <ReaderLink className="wc-overview-link" href={overviewHref}>
          <Icon name="left" size={13}/>
          <span>{copy('chat.backToWorkOverview')}</span>
        </ReaderLink>
      </div>
    </section>

    {active && <section className="wc-current"><SectionHeader>{scene ? copy('landing.currentScene') : copy('chat.currentChapter')}</SectionHeader>
      <ReaderLink href={linkTo(active.href)}>
        {active.image && <ResponsiveArtwork reference={active.image} widths={[240, 480, 800]} sizes="(max-width: 940px) min(90vw, 380px), 270px"
          lang="zh-CN" data-source-text="" alt={active.image_caption || active.title} loading="lazy"/>}
        <span><small>{chapter && <DisplayChapterLabel work={work} chapter={chapter} />}{scene?.place && <> · <SourceText>{scene.place}</SourceText></>}</small><strong><SourceText>{active.title}</SourceText></strong></span>
      </ReaderLink>
      {scenePage?.return_to && <ReaderLink className="wc-read-passage" href={linkTo(scenePage.return_to.href)}>{copy('chat.readThisPassage')}{' '}<Icon name="forward" size={13}/></ReaderLink>}
    </section>}

    {cast.length > 0 && <section><SectionHeader>{scene ? copy('chat.charactersInThisScene') : copy('chat.charactersInThisWork')}</SectionHeader><Cast linkTo={linkTo} people={cast}/></section>}

    {(cast.length > 0 || chapter || setting) && <section><SectionHeader>{copy('chat.keepExploring')}</SectionHeader>
      <ul className="wc-list">
        {cast[0] && <li><ReaderLink href={linkTo(cast[0].href)}>{copy('chat.meet')}<SourceText>{cast[0].name}</SourceText> <Icon name="right" size={12}/></ReaderLink></li>}
        {chapter && <li><ReaderLink href={linkTo(chapter.href)}>{copy('chat.read')}<SourceText>{chapter.title}</SourceText>{copy('chat.readQuoteClose')}{' '}<Icon name="right" size={12}/></ReaderLink></li>}
        {setting && <li><ReaderLink href={work.href + '#world-setting'}>{copy('chat.exploreTheStorySetting')}{' '}<Icon name="right" size={12}/></ReaderLink></li>}
      </ul>
    </section>}

    {(premise || setting) && <details className="wc-intro-details"><summary>{copy('chat.expandSynopsis')}</summary>
      {premise && <p><SourceText>{premise}</SourceText></p>}{setting && <p><SourceText>{setting}</SourceText></p>}
    </details>}
  </div>
}
