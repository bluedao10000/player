import { useEffect, useState } from 'react'
import { chapterLabel, type WorldOverview } from '@anime/shared/knowledge'
import { imageUrl, thumbnailWidths } from '../../lib/images'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { Layout } from '../post/design'
import { Icon } from '../post/icons'
import { request, useAccount, useShelf } from '../reader/account'
import { Save } from '../post/storage'
import { CharacterAvatar } from './character-avatar'
import { workRoleplayLinks } from './roleplay-status'
import { readableChapters } from './work-chat-data'
import { overviewHero, workHook } from './work-selection'
import './work-overview.css'

function Cast({ world }: { world: WorldOverview }) {
  const [links, setLinks] = useState<Awaited<ReturnType<typeof workRoleplayLinks>>>()
  useEffect(() => {
    const controller = new AbortController()
    void workRoleplayLinks(world.work.slug, readableChapters(world), world.characters.map(item => item.slug), controller.signal, setLinks)
    return () => controller.abort()
  }, [world])
  const available = world.characters.filter(person => links?.has(person.slug))
  const actors = available.length ? available : world.characters
  return <section className="wo-section" aria-labelledby="wo-cast-title">
    <h2 id="wo-cast-title">{available.length ? '找角色聊聊' : '本剧角色'}</h2>
    <ul className="wo-cast">
      {actors.map(person => {
        const target = links?.get(person.slug)
        return <li key={person.slug}>
          <a href={target?.href ?? person.href}>
            <CharacterAvatar {...person} size={58}/>
            <strong>{person.name}</strong>
            <small>{target ? '第 ' + target.episode + ' 集 · 开聊' : '了解角色'}</small>
          </a>
        </li>
      })}
    </ul>
  </section>
}

type RecentChat = { kind: string; work: string; chapter: string }

function MyConversations({ world }: { world: WorldOverview }) {
  const { work } = world
  const account = useAccount()
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState<RecentChat[]>()
  useEffect(() => {
    if (!open || account === undefined || account === 'error') return
    const controller = new AbortController()
    setHistory(undefined)
    void request('activity', undefined, account?.id, false, controller.signal).then(result => {
      if (!controller.signal.aborted) setHistory(Array.isArray(result?.conversations) ? result.conversations : [])
    }).catch(() => { if (!controller.signal.aborted) setHistory([]) })
    return () => controller.abort()
  }, [open, account])
  const chapters = new Map(readableChapters(world).map(item => [item.slug, item]))
  const recent = new Set(history?.filter(chat => chat.kind === 'roleplay' && chat.work === work.slug && chapters.has(chat.chapter))
    .map(chat => chat.chapter))
  return <details className="wo-history" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><Icon name="clock" size={16}/> 我的对话</summary>
    <nav aria-label="我的对话">
      {open && account !== 'error' && !history && <small role="status">正在读取对话…</small>}
      {[...recent].map(slug => {
        const chapter = chapters.get(slug)!
        return <a key={slug} href={chapter.href + '?roleplay=1&continue=1#episode-roleplay'}>
          {chapterLabel(work, chapter) || chapter.title} · 接着聊
        </a>
      })}
      <a href={work.href + '?explore=1'}>剧情问答记录</a>
    </nav>
  </details>
}

export function WorkOverview({ world }: { world: WorldOverview }) {
  const { work } = world
  const chapters = readableChapters(world)
  const shelf = useShelf()
  const [newest, setNewest] = useState(true)
  const film = work.format === 'film'
  const hero = overviewHero(world)
  const hook = workHook(world)
  const latest = chapters.at(film ? 0 : -1)
  return <Layout active="works">
    <div className="work-overview">
      <header className="wo-hero">
        {hero && <ResponsiveArtwork className="wo-hero-art" reference={hero} sizes="min(100vw, 1280px)" alt="" fetchPriority="high" />}
        <div>
          {work.edition_label && <small>{work.edition_label}</small>}
          <h1>{work.title}</h1>
          {hook && <p>{hook}</p>}
          <div className="wo-actions">
            {latest && <a className="wo-primary" href={latest.href}>
              {film ? '聊这部电影' : latest.episode ? '聊第 ' + latest.episode + ' 集' : '聊最新一集'} <Icon name="arrow" size={16}/>
            </a>}
            <MyConversations world={world}/>
          </div>
        </div>
      </header>
      {world.characters.length > 0 && <Cast world={world} />}
      <section className="wo-section" id="chapters">
        <div className="wo-section-head">
          <h2>{film ? '片段' : '分集'}</h2>
          {!film && chapters.length > 1 && <button type="button" onClick={() => setNewest(value => !value)}>
            {newest ? '最新在前 ↓' : '正序 ↑'}
          </button>}
        </div>
        {!chapters.length && <p>分集还在准备中。</p>}
        <ul className="wo-episodes">
          {(newest && !film ? [...chapters].reverse() : chapters).map(chapter => (
            <li key={chapter.slug}>
              <a href={chapter.href}>
                {chapter.image && imageUrl(chapter.image) && <ResponsiveArtwork reference={chapter.image} widths={thumbnailWidths}
                  sizes="108px" alt="" loading="lazy"/>}
                <span><small>{chapterLabel(work, chapter)}</small><strong>{chapter.title}</strong></span>
                <Icon name="right" size={16}/>
              </a>
              <Save shelf={shelf} href={chapter.href} title={chapter.title} work={work.title}/>
            </li>
          ))}
        </ul>
      </section>
    </div>
  </Layout>
}
