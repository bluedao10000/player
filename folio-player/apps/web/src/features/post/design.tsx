import { BaiduPreference } from '../analytics/baidu-preference'
import { IcpLink } from './icp-link'
import { CommunityLink } from './community'
import { brandMark } from '../../lib/brand'
import { siteName } from '../../site'
import type { ReactNode } from 'react'
import { Icon } from './icons'

// Pages pass a key, so renaming a label never changes which tab is current.
const nav = [
  ['discover', '发现', '/', 'compass'],
  ['works', '作品', '/works', 'map'],
  ['cast', '角色', '/characters', 'people'],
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
export function SiteHeader({ active }: { active?: NavKey }) {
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
    </>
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
      <SiteHeader active={active} />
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
            <p className="foot-note">看完一集，找角色再聊一会儿。</p>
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
              <IcpLink />
            </nav>
            <BaiduPreference />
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
