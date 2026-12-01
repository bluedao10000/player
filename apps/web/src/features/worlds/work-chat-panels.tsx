import type { ChapterCard, CharacterCard, SceneCard, SceneDetail, WorldOverview } from '@anime/shared/knowledge'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { SectionHeader } from '../post/design'
import { Icon } from '../post/icons'
import { readableChapters } from './work-chat-data'

type LinkTo = (href: string) => string | undefined

export function scopeOf(world: WorldOverview) {
  const scope = world.completed_scope
  if (!scope) {
    const chapters = readableChapters(world).length
    return chapters ? `可聊 ${chapters} 篇` : '聊这部作品'
  }
  return world.work.format === 'film' ? '全片可聊' : `可聊第 ${scope.first}–${scope.last} 集`
}

function Chapters({ chapters, film, linkTo }: { chapters: ChapterCard[]; film: boolean; linkTo: LinkTo }) {
  return <ul className="wc-list">{chapters.map(c => <li key={c.slug}>
    <a href={linkTo(c.href)}>{!film && <small>{c.label}</small>}{c.title}</a>
  </li>)}</ul>
}
function Cast({ people, linkTo }: { people: CharacterCard[]; linkTo: LinkTo }) {
  return <ul className="wc-list wc-cast">{people.map(p => <li key={p.slug}><a href={linkTo(p.href)}>
    {p.portrait ? <ResponsiveArtwork reference={p.portrait} widths={[240]} sizes="36px" width={36} height={36} loading="lazy" alt="" /> : <span className="wc-initial" aria-hidden="true">{p.name[0]}</span>}
    <span>{p.name}<small>{p.role}</small></span>
  </a></li>)}</ul>
}
export function WorkInfo({ world, toStory, linkTo }: { world: WorldOverview; toStory: () => void; linkTo: LinkTo }) {
  const { work } = world
  const chapters = readableChapters(world)
  return <div className="wc-info">
    <ResponsiveArtwork className="wc-cover" reference={work.hero_asset_key} sizes="220px" widths={[240,480]} alt="" />
    <p className="wc-book-title">{work.title}</p><small>{work.edition_label}</small>
    <nav aria-label="作品导航" className="wc-index">
      <button type="button" onClick={toStory}><Icon name="book" size={16}/>聊剧情</button>
      <details open><summary>章节目录</summary>{chapters.length ? <Chapters linkTo={linkTo} chapters={chapters} film={work.format === 'film'}/> : <p>这里还没有可读的章节。</p>}</details>
      {!!world.characters.length && <details><summary>角色图鉴</summary><Cast linkTo={linkTo} people={world.characters}/></details>}
      {!!world.scenes.length && <details><summary>故事中的场景</summary><ul className="wc-list">{world.scenes.map(s => <li key={s.slug}><a href={linkTo(s.href)}>{s.title}</a></li>)}</ul></details>}
    </nav>
    <p className="wc-range">{scopeOf(world)}</p>
    {(world.completed_scope?.picks.length || world.scenes.some(scene => scene.image) || chapters.some(chapter => chapter.image)) ?
      <a className="wc-gallery-link" href={work.href + '#gallery'}><Icon name="map" size={15}/>浏览章节图集</a> : null}
  </div>
}

export function StoryClues({ world, chapter, scene, scenePage, openingCharacters, linkTo }: {
  world: WorldOverview; chapter?: ChapterCard; scene?: SceneCard; scenePage?: SceneDetail
  openingCharacters: string[]; linkTo: LinkTo
}) {
  const { work } = world
  const cast = scene ? scenePage?.scene_cast ?? [] : world.characters.filter(person => openingCharacters.includes(person.slug))
  const active = scene ?? chapter
  const setting = world.reader_intro?.setting || world.world_setting
  const premise = world.reader_intro?.premise || work.intro
  return <div className="wc-clues">
    {active && <section className="wc-current"><SectionHeader>{scene ? '当前场景' : '当前章节'}</SectionHeader>
      <a href={linkTo(active.href)}>
        {active.image && <ResponsiveArtwork reference={active.image} widths={[240,480,720]} sizes="240px"
          alt={active.image_caption || active.title} loading="lazy"/>}
        <span><small>{[chapter?.label, scene?.place].filter(Boolean).join(' · ')}</small><strong>{active.title}</strong></span>
      </a>
      {scenePage?.return_to && <a className="wc-read-passage" href={linkTo(scenePage.return_to.href)}>读这一段 <Icon name="forward" size={13}/></a>}
    </section>}
    {cast.length > 0 && <section><SectionHeader>{scene ? '本段出场' : '作品角色'}</SectionHeader><Cast linkTo={linkTo} people={cast}/></section>}
    <section className="wc-work-facts"><SectionHeader>作品资料</SectionHeader>
      <strong>{work.title}</strong>{work.edition_label && <p>{work.edition_label}</p>}
      {world.completed_scope && <p>{work.format === 'film' ? '已收录全片' : `已收录第 ${world.completed_scope.first}–${world.completed_scope.last} 集`}</p>}
    </section>
    {(cast.length > 0 || chapter || setting) && <section><SectionHeader>接着探索</SectionHeader>
      <ul className="wc-list">
        {cast[0] && <li><a href={linkTo(cast[0].href)}>认识{cast[0].name} <Icon name="right" size={12}/></a></li>}
        {chapter && <li><a href={linkTo(chapter.href)}>阅读《{chapter.title}》 <Icon name="right" size={12}/></a></li>}
        {setting && <li><a href={work.href + '#world-setting'}>看看故事背景 <Icon name="right" size={12}/></a></li>}
      </ul>
    </section>}
    {(premise || setting) && <details><summary>展开作品简介</summary>
      {premise && <p>{premise}</p>}{setting && <p>{setting}</p>}
    </details>}
  </div>
}
