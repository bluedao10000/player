import { ViewportImage } from '../../lib/viewport-image'
import { imageUrl } from '../../lib/images'
import { RecentChats } from './recent-chats'
import { Membership } from './membership'
import { LinkEmail, WechatButton, WechatIcon } from './wechat'
import { useState } from 'react'
import { Layout, SectionHeader } from '../post/design'
import { Icon } from '../post/icons'
import { useShelf, identityChanged, refresh, request } from './account'
import type { libraryCatalog } from './library'
import './guest.css'

type Catalog = Awaited<ReturnType<typeof libraryCatalog>>
const workKey = (href: string) => href.split('/')[2]

const planLabel = { free: 'Free', plus: 'Plus 会员', pro: 'Pro 会员' } as const

export function GuestLibrary({
  catalog,
  full = false,
}: {
  catalog: Catalog
  full?: boolean
}) {
  const { items: saved, save, reader } = useShelf()
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const [copiedId, setCopiedId] = useState(false)
  const published = new Map(catalog?.map((c) => [c.href, c]))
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
  const signedIn = !!reader && reader !== 'error'
  const displayName = signedIn
    ? reader.email || (reader.wechatLinked ? '微信读者' : '读者账户')
    : ''

  async function copyReaderId(id: string) {
    try {
      await navigator.clipboard.writeText(id)
      setCopiedId(true)
      setTimeout(() => setCopiedId(false), 1800)
    } catch {}
  }

  return (
    <Layout active="me">
      <div className={full ? 'guest-library guest-library-shelf' : 'guest-library'}>
        {full ? (
          <header className="shelf-heading">
            <a className="login-back" href="/me">
              <Icon name="back" size={15} />
              <span>我的</span>
            </a>
            <div className="shelf-title-row">
              <h1>我的书架</h1>
              {saved && saved.length > 0 && (
                <span className="me-count-pill">{saved.length}</span>
              )}
            </div>
            {reader === null && (
              <p className="shelf-subtitle">
                还没登录，书架只保存在这个浏览器里。{' '}
                <a href="/login?returnTo=%2Fshelf">登录同步记录 →</a>
              </p>
            )}
          </header>
        ) : (
          <header className="me-header">
            {signedIn ? (
              <div className="me-topbar">
                <div className="me-identity">
                  <span className="me-avatar" aria-hidden="true">
                    {reader.email ? (
                      reader.email[0].toUpperCase()
                    ) : (
                      <Icon name="user" size={20} />
                    )}
                  </span>
                  <div className="me-identity-copy">
                    <div className="me-identity-row">
                      <h1>{displayName}</h1>
                      <span
                        data-plan={reader.plan}
                        className={
                          reader.plan === 'free'
                            ? 'me-plan-badge'
                            : 'me-plan-badge me-plan-badge-paid'
                        }
                      >
                        {planLabel[reader.plan]}
                      </span>
                    </div>
                    <div className="me-identity-tags">
                      {reader.wechatLinked && (
                        <span className="me-tag-dot">
                          <i aria-hidden="true" />
                          微信已绑定
                        </span>
                      )}
                      {reader.email && (
                        <span className="me-tag-muted">邮箱已绑定</span>
                      )}
                      {reader.pending && (
                        <a className="me-pending-link" href="/login">
                          有本机记录待合并 →
                        </a>
                      )}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  className="me-logout-btn"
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
              </div>
            ) : reader === null ? (
              <div className="me-guest-banner">
                <div>
                  <h1>我的</h1>
                  <p>登录保存试聊和收藏，换台设备也能接着聊。</p>
                </div>
                <a
                  className="me-sync-cta"
                  href="/login?returnTo=%2Fme"
                >
                  <WechatIcon size={17} />
                  <span>登录同步记录</span>
                  <Icon name="arrow" size={15} />
                </a>
              </div>
            ) : (
              <div className="me-topbar me-topbar-simple">
                <div>
                  <h1>我的</h1>
                  <p className="me-header-status" role="status">
                    {reader === 'error'
                      ? '账户暂时加载不出来。'
                      : '正在加载读者账户…'}
                  </p>
                </div>
                {reader === 'error' && (
                  <button
                    type="button"
                    className="me-pill-btn"
                    onClick={() => void refresh()}
                  >
                    重试
                  </button>
                )}
              </div>
            )}
          </header>
        )}

        {catalog === null && (
          <p className="guest-notice" role="status">
            作品目录暂时没加载出来，仍可从书架进入分集。
          </p>
        )}

        {error && (
          <p className="reader-alert" role="alert">
            {error}
          </p>
        )}

        <div className={!full && signedIn ? 'me-grid' : 'me-single'}>
          <div className="me-main">
            {!full && (signedIn || reader === null) &&
              <RecentChats key={reader?.id ?? 'guest'} reader={reader?.id} catalog={catalog} />}
            <section className="me-shelf-section" aria-label="我的书架">
              {!full && (
                <SectionHeader href="/shelf" link="查看全部">
                  我的书架
                  {saved && saved.length > 0 && (
                    <span className="me-count-pill">{saved.length}</span>
                  )}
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

              {shown === undefined ? (
                <p className="me-card-status" role="status">
                  正在加载书架…
                </p>
              ) : shown.length === 0 ? (
                <div className="guest-empty">
                  <span className="guest-empty-icon">
                    <Icon name="bookmark" size={22} />
                  </span>
                  <div>
                    <strong>书架还空着</strong>
                    <p>遇到想再聊的分集，点「加入书架」就能留下。</p>
                    <a className="return" href="/works">
                      去挑作品 <Icon name="arrow" size={16} />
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
                          <ViewportImage
                            src={imageUrl(chapter.image)}
                            alt=""
                            loading="lazy"
                          />
                        )}
                        <span className="me-book-copy">
                          <small>
                            {chapter?.work ?? b.work}
                            {chapter && ' · ' + chapter.label}
                          </small>
                          <strong>{title}</strong>
                          {!accessible && (
                            <small className="me-book-unavailable">
                              暂未开放
                            </small>
                          )}
                        </span>
                      </>
                    )
                    return (
                      <li key={b.href} className="me-book-card">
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
                                (await save(b, false))
                                  ? ''
                                  : '移出书架失败，请重试。',
                              )
                            }
                          >
                            移出
                          </button>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>

          </div>

          {!full && signedIn && (
            <aside className="me-rail" aria-label="会员与账户管理">
              <Membership key={reader.id} readerId={reader.id} />

              <section className="me-card me-account" aria-label="登录方式与账户">
                <div className="me-card-head">
                  <h2>登录方式与账户</h2>
                </div>

                <div className="me-bind-list">
                  <div className="me-bind-row">
                    <div className="me-bind-info">
                      <span className="me-bind-icon me-bind-icon-wechat">
                        <WechatIcon size={16} />
                      </span>
                      <div>
                        <strong>微信</strong>
                        <small>
                          {reader.wechatLinked
                            ? '已开启扫码快捷登录'
                            : '绑定后可扫码快捷登录'}
                        </small>
                      </div>
                    </div>
                    {reader.wechatLinked ? (
                      <span className="me-status-pill me-status-ok">
                        <Icon name="check" size={12} />
                        已绑定
                      </span>
                    ) : (
                      <WechatButton
                        readerId={reader.id}
                        returnTo="/me"
                        variant="inline"
                      />
                    )}
                  </div>

                  {reader.email ? (
                    <div className="me-bind-row">
                      <div className="me-bind-info">
                        <span className="me-bind-icon">
                          <Icon name="mail" size={16} />
                        </span>
                        <div>
                          <strong>邮箱</strong>
                          <small className="me-bind-email-val">
                            {reader.email}
                          </small>
                        </div>
                      </div>
                      <span className="me-status-pill">已绑定</span>
                    </div>
                  ) : (
                    <LinkEmail readerId={reader.id} />
                  )}
                </div>

                <div className="me-account-foot">
                  <span>读者编号</span>
                  <button
                    type="button"
                    className="me-id-copy"
                    title="点击复制完整读者编号"
                    onClick={() => void copyReaderId(reader.id)}
                  >
                    <code>
                      {reader.id.length > 14
                        ? reader.id.slice(0, 8) + '…' + reader.id.slice(-4)
                        : reader.id}
                    </code>
                    <span>{copiedId ? '已复制' : '复制'}</span>
                  </button>
                </div>
              </section>
            </aside>
          )}
        </div>
      </div>
    </Layout>
  )
}
