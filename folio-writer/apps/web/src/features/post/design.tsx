import { ReaderLink, LanguageSwitcher, SourceNotice, SourceText } from '../global/reader-view'
import { useMessages } from '../i18n/provider'
import { ViewportImage } from '../../lib/viewport-image'
import { ReadingStatistics } from '../analytics/preferences'
import { storyImage } from '../../lib/images'
import { brandMark } from '../../lib/brand'
import type { SceneCard } from '@anime/shared/knowledge'
import type { ReactNode } from 'react'
import { artUrl, storyUrl } from './catalog'
import type { Story } from './catalog'
import { Icon } from './icons'

// Pages pass a key, so renaming a label never changes which tab is current.
const nav = [
  ['discover', 'nav.discover', '/', 'compass'],
  ['works', 'nav.works', '/works', 'map'],
  ['cast', 'nav.characters', '/characters', 'people'],
  ['stories', 'nav.stories', '/stories', 'book'],
  ['me', 'page.me.title', '/me', 'user'],
] as const
export type NavKey = (typeof nav)[number][0]
function NavLink({
  item,
  active,
}: {
  item: (typeof nav)[number]
  active?: NavKey
}) {
  const { t: copy } = useMessages()
  const [key, label, url, icon] = item
  return (
    <ReaderLink href={url} aria-current={active === key ? 'page' : undefined}>
      <Icon name={icon} size={19} />
      {copy(label)}
    </ReaderLink>
  )
}
export function BottomNavigation({ active }: { active?: NavKey }) {
  const { t: copy } = useMessages()

  return (
    <nav className="bottom-nav glass" aria-label={copy('nav.mobileNavigation')}>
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
  const { t: copy } = useMessages()

  return (
    <>
      <ReaderLink className="skip" href="#main">{copy('nav.skipToContent')}</ReaderLink>
      <header className="mast">
        <div className="wrap mast-inner">
          <ReaderLink className="brand" href="/" aria-label={copy('brand.name') + ' · ' + copy('nav.home')}>
            <img src={brandMark} width="34" height="34" alt="" />
            <b>{copy('brand.name')}</b>
          </ReaderLink>
          <nav className="top-nav" aria-label={copy('nav.mainNavigation')}>
            {nav.slice(0, -1).map((item) => (
              <NavLink key={item[0]} item={item} active={active} />
            ))}
          </nav>
          <LanguageSwitcher />
          <ReaderLink
            className="shelf-link"
            aria-label={copy('page.me.title')}
            href="/me"
            aria-current={active === 'me' ? 'page' : undefined}
          >
            <Icon name="user" size={17} />
            <span>{copy('page.me.title')}</span>
          </ReaderLink>
        </div>
      </header>
      <main id="main" className="wrap">
        <SourceNotice />
        {children}
      </main>
      <footer className="wrap foot">
        <div className="foot-inner">
          <div className="foot-brand">
            <ReaderLink className="foot-logo" href="/">
              <img src={brandMark} width="24" height="24" alt="" />
              <b>{copy('brand.name')}</b>
            </ReaderLink>
            <p className="foot-note">{copy('nav.exploreTheCharactersAndScenesAfterEachEpisode')}</p>
          </div>
          <div className="foot-meta">
            <nav className="foot-links" aria-label={copy('nav.footerNavigation')}>
              {nav.map(([key, label, url]) => (
                <ReaderLink
                  key={key}
                  href={url}
                  aria-current={active === key ? 'page' : undefined}
                >
                  {copy(label)}
                </ReaderLink>
              ))}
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
    <ReaderLink className="button" href={href}>
      {children}
      <Icon name="arrow" size={17} />
    </ReaderLink>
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
        <ReaderLink href={href}>
          {link}
          <Icon name="forward" size={14} />
        </ReaderLink>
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
    <ReaderLink className="chip" href="/character/mio">
      <Avatar image="mio" /><SourceText>阿澪</SourceText><Icon name="forward" size={13} />
    </ReaderLink>
  )
}
export function ContentMeta({ story }: { story: Story }) {
  const { t: copy } = useMessages()

  return (
    <span className="meta">
      <Icon name="pin" size={14} />
      <SourceText>{story.location}</SourceText>
      <i />{copy('nav.about1Minute')}</span>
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
    <ReaderLink
      className="scene-preview"
      href={scene?.href ?? storyUrl(story) + '#scene'}
    >
      <ViewportImage src={artUrl(story)} alt="" loading="lazy" />
      <div>
        <small><SourceText>{story.location}</SourceText></small>
        <h3><SourceText>{scene?.title ?? story.title}</SourceText></h3>
      </div>
      <Icon name="forward" />
    </ReaderLink>
  )
}
export function GlassSurface({ children }: { children: ReactNode }) {
  return <div className="glass scene-callout">{children}</div>
}
