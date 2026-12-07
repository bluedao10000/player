import { useEffect, useRef } from 'react'
import { consent } from '../analytics/events'
import { useAccount } from '../reader/account'
import { isExplorationMedia, type ExplorationMedia, type ExplorationTurn, type MediaArt, type MediaIdentity } from '@anime/shared/exploration'
import type { WorldOverview } from '@anime/shared/knowledge'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { Icon } from '../post/icons'
import { answerMaterials } from './answer-materials'

export function AnswerGallery({ world, turn, linkTo }: {
  world: WorldOverview
  turn: ExplorationTurn
  linkTo: (href: string) => string | undefined
}) {
  const { plates, people, chapter } = answerMaterials(world, turn)
  const subjects = people.filter(p => turn.question.includes(p.name))
  const subject = subjects.length === 1 ? subjects[0] : undefined
  const otherPeople = people.filter(p => p !== subject)
  const excerpt = !plates.length && !people.length && turn.cards?.find(c => c.kind === 'evidence' && c.text && linkTo(c.href))
  return <>
    {subject && <a className="wc-person-card" href={linkTo(subject.href)}>
      {subject.portrait && <ResponsiveArtwork reference={subject.portrait} alt="" width={88} height={100} widths={[240,480]} sizes="88px" loading="lazy"/>}
      <span><small>角色图鉴</small><strong>{subject.name}</strong>
        {subject.role && turn.cards.some(c => c.text.includes(subject.role)) && <span>{subject.role}</span>}</span>
      <Icon name="forward" size={17}/>
    </a>}
    {!!plates.length && <div className="wc-plates" aria-label="回答引用的插画">
      {plates.map(plate => <a className="wc-plate" key={plate.href + plate.image} href={linkTo(plate.href)}>
        <ResponsiveArtwork reference={plate.image} alt={plate.caption || plate.title} width={720} height={330}
          loading="lazy" sizes="auto, (max-width: 940px) min(94vw, 740px), min(62vw, 740px)" />
        <div className="wc-plate-caption">
          <span><small>{[chapter?.label, plate.credit].filter(Boolean).join(' · ')}</small>
            <strong>{plate.title}</strong>{plate.caption && plate.caption !== plate.title && <span>{plate.caption}</span>}</span>
          <Icon name="forward" size={17}/>
        </div>
      </a>)}
    </div>}
    {!!otherPeople.length && <nav className={plates.length || subject ? 'wc-answer-cast' : 'wc-cast-portraits'} aria-label="回答中的角色">{otherPeople.map(p =>
      <a key={p.slug} href={linkTo(p.href)}>
        {p.portrait && <ResponsiveArtwork reference={p.portrait} alt="" width={96} height={96} widths={[240]} sizes="96px" loading="lazy"/>}
        <span>{p.name}</span>
      </a>)}</nav>}
    {excerpt && <blockquote className="wc-excerpt">{excerpt.text}
      <cite><a href={linkTo(excerpt.href)}>{excerpt.title} · 阅读原文 <Icon name="forward" size={12}/></a></cite>
    </blockquote>}
  </>
}

const sourceNames = {
  official_still: '官方剧照', official_art: '官方立绘', editorial: '编辑素材', ai_guide: 'AI 导读插画',
} as const

const measuredAssets = new Set<string>()
type SettingExposure = { turn: string; assets: string[] }

function GeneratedSettingArtwork({ asset, size, exposureTurn }: { asset: string; size: number; exposureTurn?: string }) {
  const ref = useRef<HTMLImageElement>(null)
  const account = useAccount()
  const reader = account && account !== 'error' ? account.id : undefined
  const path = '/reader-auth/companion-art/' + asset + '/'
  useEffect(() => {
    const image = ref.current
    if (!image || !reader || !exposureTurn || import.meta.env.VITE_FOLIO_ANALYTICS !== '1' ||
        typeof IntersectionObserver === 'undefined' || measuredAssets.has(asset) || navigator.webdriver) return
    let entered = false
    const report = () => {
      if (!entered || document.visibilityState !== 'visible' || !image.complete ||
          image.naturalWidth === 0 || measuredAssets.has(asset)) return
      const since = consent()
      if (!since) return
      measuredAssets.add(asset)
      // This event sends no analytics visitor ID or question text.
      void fetch('/reader-auth/companion-exposure', {
        credentials:'same-origin', method:'POST', keepalive:true, referrerPolicy:'no-referrer',
        headers:{'Content-Type':'application/json','X-Reader-ID':reader},
        body:JSON.stringify({asset_id:asset,turn_id:exposureTurn,consent_since:since}),
      }).then(response => {
        if (!response.ok) measuredAssets.delete(asset)
      }).catch(() => { measuredAssets.delete(asset) })
    }
    const observer = new IntersectionObserver(entries => {
      const entry = entries[0]
      entered = entry?.isIntersecting === true && entry.intersectionRatio > 0
      report()
    })
    observer.observe(image)
    image.addEventListener('load', report)
    document.addEventListener('visibilitychange', report)
    window.addEventListener('folio-analytics-choice', report)
    return () => {
      observer.disconnect()
      image.removeEventListener('load', report)
      document.removeEventListener('visibilitychange', report)
      window.removeEventListener('folio-analytics-choice', report)
    }
  }, [asset, exposureTurn, reader])
  return <img ref={ref} src={path + 'thumbnail'} loading="lazy" decoding="async"
    width={size} height={size} alt="AI 导读插画" style={{objectFit:'contain'}}/>
}

function SettingArtwork({ art, size, exposure }: { art: MediaArt; size: number; exposure?: SettingExposure }) {
  const labeled = /^\/art\/companion\/([a-f0-9]{64})\.webp$/.exec(art.image)
  const exposureTurn = exposure?.assets.includes(art.assetId) ? exposure.turn : undefined
  if (labeled?.[1] === art.assetId) return <GeneratedSettingArtwork asset={art.assetId} size={size} exposureTurn={exposureTurn}/>
  return <ResponsiveArtwork reference={art.image} alt={sourceNames[art.sourceKind]}
    title={[sourceNames[art.sourceKind], art.credit].join(' · ')}
    width={size} height={size} widths={[240]} sizes={size + 'px'} loading="lazy"/>
}

function SettingPerson({ person, href, exposure }: { person: MediaIdentity; href?: string; exposure?: SettingExposure }) {
  return <a className="wc-setting-identity" href={href}>
    <SettingArtwork art={person.art} size={52} exposure={exposure}/>
    <strong>{person.name}</strong>
    <small title={person.art.credit}>{sourceNames[person.art.sourceKind]}</small>
  </a>
}

export function AnswerMedia({ media, linkTo, exposure }: {
  media: ExplorationMedia[]
  exposure?: SettingExposure
  linkTo: (href: string) => string | undefined
}) {
  const items = media.filter(isExplorationMedia)
  return items.map((item, index) => {
    switch (item.kind) {
      case 'person':
        return <aside className="wc-setting wc-setting-person" key={item.id}>
          <SettingPerson person={item.person} href={linkTo(item.person.href)} exposure={exposure}/>
          <div><p>{item.line}</p><a href={linkTo(item.sourceHref)}>回到这一段</a></div>
        </aside>
      case 'relation':
        return <aside className="wc-setting wc-setting-relation" key={item.id}>
          <div className="wc-setting-pair">
            <SettingPerson person={item.people[0]} href={linkTo(item.people[0].href)} exposure={exposure}/>
            <span className="wc-setting-phase">{item.phase}</span>
            <SettingPerson person={item.people[1]} href={linkTo(item.people[1].href)} exposure={exposure}/>
          </div>
          <p>{item.line}</p><a href={linkTo(item.sourceHref)}>回到这一段</a>
        </aside>
      case 'scene':
        return <aside className="wc-setting wc-setting-scene" key={item.id}>
          {item.art && <figure><SettingArtwork art={item.art} size={68} exposure={exposure}/>
            <figcaption title={item.art.credit}>{sourceNames[item.art.sourceKind]}</figcaption>
          </figure>}
          <div><blockquote>{item.quote}</blockquote><a href={linkTo(item.sourceHref)}>回到这一段</a></div>
        </aside>
      case 'character_card': {
        const person = item.person
        return <a key={item.id} className="wc-person-card" href={linkTo(person.href)}>
          {person.portrait && <ResponsiveArtwork reference={person.portrait} alt="" width={88} height={100}
            widths={[240,480]} sizes="88px" loading="lazy"/>}
          <span><small>角色图鉴</small><strong>{person.name}</strong>{item.line && <span>{item.line}</span>}</span>
          <Icon name="forward" size={17}/>
        </a>
      }
      case 'cast_strip':
        return <nav key={item.id} className="wc-cast-portraits" aria-label="回答中的角色">{item.people.map(person =>
          <a key={person.slug} href={linkTo(person.href)}>
            {person.portrait && <ResponsiveArtwork reference={person.portrait} alt="" width={96} height={96}
              widths={[240]} sizes="96px" loading="lazy"/>}
            <span>{person.name}</span>
          </a>)}</nav>
      case 'still': {
        if (items[index - 1]?.kind === 'still') return null
        const end = items.findIndex((entry, position) => position > index && entry.kind !== 'still')
        return <div key={item.id} className="wc-plates" aria-label="回答引用的插画">
          {items.slice(index, end === -1 ? undefined : end).map(plate => plate.kind === 'still' &&
            <a key={plate.id} className="wc-plate" href={linkTo(plate.href)}>
              <ResponsiveArtwork reference={plate.image} alt={plate.caption} width={720} height={330}
                sizes="auto, (max-width: 940px) min(94vw, 740px), min(62vw, 740px)" loading="lazy"/>
              <div className="wc-plate-caption">
                <span>{plate.credit && <small>{plate.credit}</small>}<strong>{plate.caption}</strong></span>
                <Icon name="forward" size={17}/>
              </div>
            </a>)}
        </div>
      }
    }
  })
}
