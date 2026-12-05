import { chapterLabel } from '@anime/shared/knowledge'
import type { ChapterCard, CharacterCard, SceneCard, SceneDetail, WorldOverview } from '@anime/shared/knowledge'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { SectionHeader } from '../post/design'
import { Icon } from '../post/icons'
import { readableChapters, scopeOf } from './work-chat-data'

type LinkTo = (href: string) => string | undefined

function Chapters({ chapters, work, currentSlug, linkTo }: { chapters: ChapterCard[]; work: WorldOverview['work']; currentSlug?: string; linkTo: LinkTo }) {
  return <ul className="wc-list">{chapters.map(c => <li key={c.slug} data-active={c.slug === currentSlug ? 'true' : undefined}>
    <a href={linkTo(c.href)} aria-current={c.slug === currentSlug ? 'page' : undefined}>
      <small>{chapterLabel(work, c)}</small>
      <span>{c.title}</span>
    </a>
  </li>)}</ul>
}

function Cast({ people, linkTo }: { people: CharacterCard[]; linkTo: LinkTo }) {
  return <ul className="wc-list wc-cast">{people.map(p => <li key={p.slug}><a href={linkTo(p.href)}>
    {p.portrait ? <ResponsiveArtwork reference={p.portrait} widths={[240]} sizes="36px" width={36} height={36} loading="lazy" alt="" /> : <span className="wc-initial" aria-hidden="true">{p.name[0]}</span>}
    <span>{p.name}<small>{p.role}</small></span>
  </a></li>)}</ul>
}

export function WorkInfo({ world, chapterSlug, toStory, linkTo }: {
  world: WorldOverview
  chapterSlug?: string
  toStory: () => void
  linkTo: LinkTo
}) {
  const { work } = world
  const chapters = readableChapters(world)
  return <div className="wc-info">
    <nav aria-label="作品导航" className="wc-index">
      <button type="button" className="wc-index-story" onClick={toStory}><Icon name="book" size={15}/>聊剧情</button>
      <details open>
        <summary>
          <span>章节目录</span>
          {chapters.length > 0 && <small>{chapters.length}</small>}
        </summary>
        {chapters.length ? <Chapters linkTo={linkTo} chapters={chapters} work={work} currentSlug={chapterSlug}/> : <p className="wc-empty-hint">章节还在整理中。</p>}
      </details>
      {!!world.characters.length && <details>
        <summary>
          <span>角色图鉴</span>
          <small>{world.characters.length}</small>
        </summary>
        <Cast linkTo={linkTo} people={world.characters}/>
      </details>}
      {!!world.scenes.length && <details>
        <summary>
          <span>故事中的场景</span>
          <small>{world.scenes.length}</small>
        </summary>
        <ul className="wc-list">{world.scenes.map(s => <li key={s.slug}><a href={linkTo(s.href)}>{s.title}</a></li>)}</ul>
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
  const { work } = world
  const chapters = readableChapters(world)
  const cast = scene ? scenePage?.scene_cast ?? [] : world.characters.filter(person => openingCharacters.includes(person.slug))
  const active = scene ?? chapter
  const setting = world.reader_intro?.setting || world.world_setting
  const premise = world.reader_intro?.premise || work.intro
  const scopeText = scopeOf(world, chapters.length) || '聊这部'
  const hasGallery = Boolean(world.completed_scope?.picks.length || world.scenes.some(s => s.image) || chapters.some(c => c.image))

  return <div className="wc-clues">
    <section className="wc-right-overview">
      <SectionHeader>作品档案</SectionHeader>
      {work.hero_asset_key && (
        <a className="wc-overview-cover" href={overviewHref}>
          <ResponsiveArtwork className="wc-cover" reference={work.hero_asset_key} sizes="280px" widths={[240, 480]} alt="" />
        </a>
      )}
      <div className="wc-overview-meta">
        <h1>{work.title}</h1>
        {work.edition_label && <p className="wc-overview-edition">{work.edition_label}</p>}
        <div className="wc-overview-pills">
          <span className="wc-scope">{scopeText}</span>
          {hasGallery && <a className="wc-gallery-pill" href={work.href + '#gallery'}><Icon name="map" size={13}/>看图集</a>}
        </div>
        <a className="wc-overview-link" href={overviewHref}>
          <Icon name="left" size={13}/>
          <span>返回作品概览</span>
        </a>
      </div>
    </section>

    {active && <section className="wc-current"><SectionHeader>{scene ? '当前场景' : '当前章节'}</SectionHeader>
      <a href={linkTo(active.href)}>
        {active.image && <ResponsiveArtwork reference={active.image} widths={[240,480,720]} sizes="260px"
          alt={active.image_caption || active.title} loading="lazy"/>}
        <span><small>{[chapter && chapterLabel(work, chapter), scene?.place].filter(Boolean).join(' · ')}</small><strong>{active.title}</strong></span>
      </a>
      {scenePage?.return_to && <a className="wc-read-passage" href={linkTo(scenePage.return_to.href)}>读这一段 <Icon name="forward" size={13}/></a>}
    </section>}

    {cast.length > 0 && <section><SectionHeader>{scene ? '本幕角色' : '作品角色'}</SectionHeader><Cast linkTo={linkTo} people={cast}/></section>}

    {(cast.length > 0 || chapter || setting) && <section><SectionHeader>继续看</SectionHeader>
      <ul className="wc-list">
        {cast[0] && <li><a href={linkTo(cast[0].href)}>认识{cast[0].name} <Icon name="right" size={12}/></a></li>}
        {chapter && <li><a href={linkTo(chapter.href)}>阅读《{chapter.title}》 <Icon name="right" size={12}/></a></li>}
        {setting && <li><a href={work.href + '#world-setting'}>看看故事背景 <Icon name="right" size={12}/></a></li>}
      </ul>
    </section>}

    {(premise || setting) && <details className="wc-intro-details"><summary>展开作品简介</summary>
      {premise && <p>{premise}</p>}{setting && <p>{setting}</p>}
    </details>}
  </div>
}
