import { CommunityLink } from './community'
import { ViewportImage } from '../../lib/viewport-image'
import { ReadingStatistics } from '../analytics/preferences'
import { storyImage } from '../../lib/images'
import { brandMark } from '../../lib/brand'
import { siteName } from '../../site'
import type { SceneCard } from '@anime/shared/knowledge'
import type { ReactNode } from 'react'
import { artUrl, storyUrl } from './catalog'
import type { Story } from './catalog'
import { Icon } from './icons'

// Pages pass a key, so renaming a label never changes which tab is current.
const nav = [
  ['discover', '发现', '/', 'compass'],
  ['works', '作品', '/works', 'map'],
  ['cast', '角色', '/characters', 'people'],
  ['stories', '故事', '/stories', 'book'],
  ['me', '我的', '/me', 'user'],
] as const
export type NavKey = (typeof nav)[number][0]
function NavLink({
  item,
  active,
}: {
  item: (typeof nav)[number]
  active?: NavKey
}) {
  const [key, label, url, icon] = item
  return (
    <a href={url} aria-current={active === key ? 'page' : undefined}>
      <Icon name={icon} size={19} />
      {label}
    </a>
  )
}
export function BottomNavigation({ active }: { active?: NavKey }) {
  return (
    <nav className="bottom-nav glass" aria-label="移动端主导航">
      {nav.map((item) => (
        <NavLink key={item[0]} item={item} active={active} />
      ))}
    </nav>
  )
}
export function Layout({
  active,
  children,
}: {
  active?: NavKey
  children: ReactNode
}) {
  return (
    <>
      <a className="skip" href="#main">
        跳到正文
      </a>
      <header className="mast">
        <div className="wrap mast-inner">
          <a className="brand" href="/" aria-label={siteName + '首页'}>
            <img src={brandMark} width="34" height="34" alt="" />
            <b>{siteName}</b>
          </a>
          <nav className="top-nav" aria-label="主导航">
            {nav.slice(0, -1).map((item) => (
              <NavLink key={item[0]} item={item} active={active} />
            ))}
          </nav>
          <a
            className="shelf-link"
            aria-label="我的"
            href="/me"
            aria-current={active === 'me' ? 'page' : undefined}
          >
            <Icon name="user" size={17} />
            <span>我的</span>
          </a>
        </div>
      </header>
      <main id="main" className="wrap">
        {children}
      </main>
      <footer className="wrap foot">
        <div className="foot-inner">
          <div className="foot-brand">
            <a className="foot-logo" href="/">
              <img src={brandMark} width="24" height="24" alt="" />
              <b>{siteName}</b>
            </a>
            <p className="foot-note">读完一集，顺着角色与场景再聊一会儿。</p>
          </div>
          <div className="foot-meta">
            <nav className="foot-links" aria-label="页脚导航">
              {nav.map(([key, label, url]) => (
                <a
                  key={key}
                  href={url}
                  aria-current={active === key ? 'page' : undefined}
                >
                  {label}
                </a>
              ))}
              <CommunityLink/>
            </nav>
            {import.meta.env.VITE_FOLIO_ANALYTICS === '1' && (
              <ReadingStatistics />
            )}
          </div>
        </div>
      </footer>
      <BottomNavigation active={active} />
    </>
  )
}
export function Button({
  href,
  children,
}: {
  href: string
  children: ReactNode
}) {
  return (
    <a className="button" href={href}>
      {children}
      <Icon name="arrow" size={17} />
    </a>
  )
}
export function SectionHeader({
  children,
  href,
  link,
}: {
  children: ReactNode
  href?: string
  link?: string
}) {
  return (
    <header className="section-head">
      <h2>{children}</h2>
      {href && (
        <a href={href}>
          {link}
          <Icon name="forward" size={14} />
        </a>
      )}
    </header>
  )
}
export const people = [
  {
    id: 'mio',
    name: '阿澪',
    role: '夜班邮差',
    image: 'mio',
    href: '/character/mio',
    story: 'night-courier',
  },
  {
    id: 'captain',
    name: '渡船船长',
    role: '旧渡口的老船长',
    image: 'captain',
    href: '/work/tidepost/character/captain',
    story: 'last-ferry',
  },
  {
    id: 'keeper',
    name: '守塔人',
    role: '北岬的守塔人',
    image: 'keeper',
    href: '/character/mio#keeper',
    story: 'lighthouse',
  },
] as const
export function Avatar({ image }: { image: string }) {
  return (
    <ViewportImage
      className="avatar"
      src={storyImage(image)}
      alt=""
      width={40}
      height={40}
    />
  )
}
export function CharacterChip() {
  return (
    <a className="chip" href="/character/mio">
      <Avatar image="mio" />
      阿澪
      <Icon name="forward" size={13} />
    </a>
  )
}
export function ContentMeta({ story }: { story: Story }) {
  return (
    <span className="meta">
      <Icon name="pin" size={14} />
      {story.location}
      <i />约 1 分钟
    </span>
  )
}
export function ScenePreview({
  story,
  scene,
}: {
  story: Story
  scene?: SceneCard
}) {
  return (
    <a
      className="scene-preview"
      href={scene?.href ?? storyUrl(story) + '#scene'}
    >
      <ViewportImage src={artUrl(story)} alt="" loading="lazy" />
      <div>
        <small>{story.location}</small>
        <h3>{scene?.title ?? story.title}</h3>
      </div>
      <Icon name="forward" />
    </a>
  )
}
export function GlassSurface({ children }: { children: ReactNode }) {
  return <div className="glass scene-callout">{children}</div>
}
