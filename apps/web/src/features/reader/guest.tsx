import { ViewportImage } from '../../lib/viewport-image'
import { imageUrl } from '../../lib/images'
import { Membership } from './membership'
import { LinkEmail, WechatButton } from './wechat'
import { useState } from 'react'
import { Button, Layout, SectionHeader } from '../post/design'
import { Icon } from '../post/icons'
import { useLastChapter } from '../post/progress'
import { useShelf, identityChanged, refresh, request } from './account'
import type { libraryCatalog } from './library'
import './guest.css'

type Catalog = Awaited<ReturnType<typeof libraryCatalog>>
const workKey = (href: string) =>
  href.startsWith('/story/') ? 'tidepost' : href.split('/')[2]

export function GuestLibrary({
  catalog,
  full = false,
}: {
  catalog: Catalog
  full?: boolean
}) {
  const { items: saved, save, reader } = useShelf()
  const last = useLastChapter()
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const published = new Map(catalog?.map((c) => [c.href, c]))
  const recent = last && published.get(last.href)
  const canResume = last && (recent || !catalog)
  const works = new Map(
    saved?.map((b) => {
      const chapter = published.get(b.href)
      return [
        workKey(b.href),
        chapter ? chapter.work + ' · ' + chapter.edition : b.work,
      ]
    }),
  )
  const selected = works.has(filter) ? filter : ''
  const shown = full
    ? saved?.filter((b) => !selected || workKey(b.href) === selected)
    : saved?.slice(0, 4)
  const backdrop = catalog?.find((c) => c.href.startsWith('/work/') && c.image)
  const heroImage = recent?.image || (!last && backdrop?.image)
  return (
    <Layout active="me">
      <div className="guest-library">
        <header className="guest-heading">
          {full && (
            <a className="return" href="/me">
              <Icon name="back" size={16} />
              我的
            </a>
          )}
          <h1>{full ? '我的书架' : '我的'}</h1>
          <p>
            {reader === null
              ? '还没登录，书架和阅读进度只保存在这个浏览器里。'
              : reader && reader !== 'error'
                ? reader.email || '读者账户'
                : reader === 'error'
                  ? '账户暂时加载不出来。'
                  : '正在加载读者账户…'}
          </p>
          {reader === null && (
            <a
              className="return"
              href={'/login?returnTo=' + (full ? '%2Fshelf' : '%2Fme')}
            >
              登录同步记录 <Icon name="arrow" size={16} />
            </a>
          )}
          {reader === 'error' && (
            <button className="guest-remove" onClick={() => void refresh()}>
              重试
            </button>
          )}
          {reader && reader !== 'error' && (
            <>
              {!full && <Membership key={reader.id} readerId={reader.id} />}
              {!full && !reader.wechatLinked && (
                <WechatButton readerId={reader.id} returnTo="/me" />
              )}
              {!full && !reader.email && <LinkEmail readerId={reader.id} />}
              {!full && reader.wechatLinked && <small>微信已绑定</small>}
              {reader.pending && (
                <a className="return" href="/login">
                  查看本机记录
                </a>
              )}
              <button
                className="guest-remove"
                onClick={async () => {
                  try {
                    await request('logout', {}, reader.id)
                    await identityChanged()
                    setError('')
                  } catch {
                    setError('退出失败，请重试。')
                  }
                }}
              >
                退出登录
              </button>
            </>
          )}
        </header>
        {catalog === null && (
          <p className="guest-notice" role="status">
            作品目录暂时没加载出来，书架里的章节还能读。
          </p>
        )}
        {!full && last !== undefined && (
          <section className="guest-feature">
            {heroImage && <img src={imageUrl(heroImage)} alt="" />}
            <div>
              {last ? (
                <>
                  <small>{['继续阅读', recent?.work ?? last.work].filter(Boolean).join(' · ')}</small>
                  <h2>{recent?.title ?? last.title}</h2>
                  <p>
                    {recent && !last.title.includes(recent.label) && (
                      <>{recent.label} · </>
                    )}
                    已读 {last.percent}%
                  </p>
                  {last.excerpt && <blockquote>{last.excerpt}</blockquote>}
                  {canResume ? (
                    <Button href={last.resume}>接着读</Button>
                  ) : (
                    <p>这篇暂时读不了。</p>
                  )}
                </>
              ) : (
                <>
                  <small>继续阅读</small>
                  <h2>挑一部想追的作品</h2>
                  <p>读到哪儿，下次就从这里接着读。</p>
                  <Button href="/works">去挑作品</Button>
                </>
              )}
            </div>
          </section>
        )}
        {!full && (
          <SectionHeader href="/shelf" link="查看全部">
            我的书架
          </SectionHeader>
        )}
        {full && works.size > 0 && (
          <label className="guest-filter">
            按作品筛选
            <select
              value={selected}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">全部作品</option>
              {Array.from(works, ([key, title]) => (
                <option key={key} value={key}>
                  {title}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        {shown === undefined ? (
          <p role="status">正在加载书架…</p>
        ) : shown.length === 0 ? (
          <div className="guest-empty">
            <Icon name="bookmark" size={25} />
            <div>
              <strong>书架还空着</strong>
              <p>遇到想再读的章节，点「加入书架」就能留下。</p>
              <a className="return" href="/stories">
                去找故事 <Icon name="arrow" size={16} />
              </a>
            </div>
          </div>
        ) : (
          <ul className="guest-books">
            {shown.map((b) => {
              const chapter = published.get(b.href)
              const accessible = !!chapter || !catalog
              const title = chapter?.title ?? b.title
              const content = (
                <>
                  {chapter?.image && (
                    <ViewportImage src={imageUrl(chapter.image)} alt="" loading="lazy" />
                  )}
                  <span>
                    <small>
                      {chapter?.work ?? b.work}
                      {chapter && ' · ' + chapter.label}
                    </small>
                    <strong>{title}</strong>
                    {!accessible && <small>暂不可读</small>}
                  </span>
                </>
              )
              return (
                <li key={b.href}>
                  {accessible ? (
                    <a href={b.href}>{content}</a>
                  ) : (
                    <div>{content}</div>
                  )}
                  {full && (
                    <button
                      type="button"
                      className="guest-remove"
                      aria-label={'把《' + title + '》移出书架'}
                      onClick={async () =>
                        setError(
                          (await save(b, false)) ? '' : '移出书架失败，请重试。',
                        )
                      }
                    >
                      移出书架
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {!full && (
          <section className="guest-characters">
            <SectionHeader>剧情互动</SectionHeader>
            <a href="/character/mio">
              <span>
                阿澪<small>潮汐邮局 · 进入剧情</small>
              </span>
              <Icon name="arrow" size={18} />
            </a>
          </section>
        )}
      </div>
    </Layout>
  )
}
