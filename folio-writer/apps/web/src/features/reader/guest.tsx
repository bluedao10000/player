import { LanguageSwitcher, ReaderLink, SourceText } from '../global/reader-view'
import { originPath, parseReaderHref } from '../global/paths'
import { useMessages, useReaderView } from '../i18n/provider'
import { ChapterLabelText } from './chapter-label'
import { ViewportImage } from '../../lib/viewport-image'
import { imageUrl } from '../../lib/images'
import { Membership } from './membership'
import { LinkEmail, WechatButton, WechatIcon } from './wechat'
import { useState } from 'react'
import { Button, Layout, SectionHeader } from '../post/design'
import { Icon } from '../post/icons'
import { useLastChapter } from '../post/progress'
import type { BaseChain } from './web3-contract'
import { useGlobalMethods, WalletAuth, web3Error } from './wallet-controls'
import { useShelf, identityChanged, refresh, request } from './account'
import type { libraryCatalog } from './library'
import './guest.css'

type Catalog = Awaited<ReturnType<typeof libraryCatalog>>
const identityKey = (href: string) => {
  const parsed = parseReaderHref(href)
  return parsed ? originPath(parsed.page) : href
}
const workKey = (href: string) =>
  href.startsWith('/story/') ? 'tidepost' : href.split('/')[2]



export function GuestLibrary({
  catalog,
  full = false,
}: {
  catalog: Catalog
  full?: boolean
}) {
  const { t: copy } = useMessages()
  const global = useReaderView().sitePolicy === 'global'
  const methods = useGlobalMethods(global && !full)
  const [walletBusy, setWalletBusy] = useState(false)
  const [walletChain, setWalletChain] = useState<BaseChain>()
  const planLabel = { free: 'Free', plus: copy('library.plusMembership'), pro: copy('library.proMembership') } as const

  const { items: saved, save, reader } = useShelf()
  const last = useLastChapter()
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const [copiedId, setCopiedId] = useState(false)
  const published = new Map(catalog?.map((c) => [identityKey(c.href), c]))
  const recent = last && published.get(identityKey(last.href))
  const canResume = last && (recent || !catalog)
  const works = new Map(
    saved?.map((b) => {
      const chapter = published.get(identityKey(b.href))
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
  const signedIn = !!reader && reader !== 'error'
  const displayName = signedIn
    ? reader.email || (global ? reader.googleVerifiedEmail || reader.wallets?.[0] || copy('library.readerAccount')
      : reader.wechatLinked ? copy('library.wechatReader') : copy('library.readerAccount'))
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
            <ReaderLink className="login-back" href="/me">
              <Icon name="back" size={15} />
              <span>{copy('page.me.title')}</span>
            </ReaderLink>
            <div className="shelf-title-row">
              <h1>{copy('page.shelf.title')}</h1>
              {saved && saved.length > 0 && (
                <span className="me-count-pill">{saved.length}</span>
              )}
            </div>
            {reader === null && (
              <p className="shelf-subtitle">{copy('library.signInToSyncYourShelfAcrossDevicesRight')}{' '}
                <ReaderLink href="/login?returnTo=%2Fshelf">{copy('library.signInToSync')}</ReaderLink>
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
                      {!global && reader.wechatLinked && (
                        <span className="me-tag-dot">
                          <i aria-hidden="true" />{copy('library.wechatLinked')}</span>
                      )}
                      {reader.email && (
                        <span className="me-tag-muted">{copy('library.emailLinked')}</span>
                      )}
                      {reader.pending && (
                        <ReaderLink className="me-pending-link" href="/login">{copy('library.reviewReadingRecordsOnThisDevice')}</ReaderLink>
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
                      setError(copy('library.signOutFailedTryAgain'))
                    }
                  }}
                >{copy('library.signOut')}</button>
              </div>
            ) : reader === null ? (
              <div className="me-guest-banner">
                <div>
                  <h1>{copy('page.me.title')}</h1>
                  <p>{copy('library.yourShelfAndReadingProgressAreSavedInThis')}</p>
                </div>
                <ReaderLink
                  className="me-sync-cta"
                  href="/login?returnTo=%2Fme"
                >
                  {global ? <Icon name="user" size={17} /> : <WechatIcon size={17} />}
                  <span>{copy('library.signInToSyncReadingRecords')}</span>
                  <Icon name="arrow" size={15} />
                </ReaderLink>
              </div>
            ) : (
              <div className="me-topbar me-topbar-simple">
                <div>
                  <h1>{copy('page.me.title')}</h1>
                  <p className="me-header-status" role="status">
                    {reader === 'error'
                      ? copy('library.yourAccountCouldNotBeLoaded')
                      : copy('library.loadingYourReaderAccount')}
                  </p>
                </div>
                {reader === 'error' && (
                  <button
                    type="button"
                    className="me-pill-btn"
                    onClick={() => void refresh()}
                  >{copy('library.retry')}</button>
                )}
              </div>
            )}
          </header>
        )}

        {catalog === null && (
          <p className="guest-notice" role="status">{copy('library.theDirectoryCouldNotBeLoadedYouCanStill')}</p>
        )}

        {error && (
          <p className="reader-alert" role="alert">
            {error}
          </p>
        )}

        <div className={!full && signedIn ? 'me-grid' : 'me-single'}>
          <div className="me-main">
            {!full && <div id="account"><LanguageSwitcher /></div>}
            {!full && last !== undefined && (
              <section className="guest-feature" aria-label={copy('library.continueReading')}>
                {heroImage && <img src={imageUrl(heroImage)} alt="" />}
                <div className="guest-feature-body">
                  {last ? (
                    <>
                      <small>
                        {copy('library.continueReading')} · <SourceText lang={last.workLang || undefined}>{last.work}</SourceText>
                      </small>
                      <h2><SourceText lang={last.titleLang || undefined}>{last.title}</SourceText></h2>
                      <div className="me-progress-block">
                        <div className="me-progress-meta">
                          <span>
                            {recent && !last.title.includes(recent.label.text) && <><ChapterLabelText label={recent.label} /> · </>}{copy('library.read')}{' '}{last.percent}%
                          </span>
                        </div>
                        <div className="me-progress-track" aria-hidden="true">
                          <span
                            style={{
                              width:
                                Math.max(0, Math.min(100, last.percent)) + '%',
                            }}
                          />
                        </div>
                      </div>
                      {last.excerpt && <blockquote><SourceText lang={last.excerptLang || undefined}>{last.excerpt}</SourceText></blockquote>}
                      {canResume ? (
                        <Button href={last.resume}>{copy('library.keepReading')}</Button>
                      ) : (
                        <p>{copy('library.thisStoryIsTemporarilyUnavailable')}</p>
                      )}
                    </>
                  ) : (
                    <>
                      <small>{copy('library.continueReading')}</small>
                      <h2>{copy('library.findAWorkToFollow')}</h2>
                      <p>{copy('library.youCanPickUpWhereYouLeftOffNext')}</p>
                      <Button href="/works">{copy('library.browseWorks')}</Button>
                    </>
                  )}
                </div>
              </section>
            )}

            <section className="me-shelf-section" aria-label={copy('page.shelf.title')}>
              {!full && (
                <SectionHeader href="/shelf" link={copy('library.viewAll')}>{copy('page.shelf.title')}{saved && saved.length > 0 && (
                    <span className="me-count-pill">{saved.length}</span>
                  )}
                </SectionHeader>
              )}

              {full && works.size > 0 && (
                <label className="guest-filter">{copy('library.filterByWork')}<select
                    value={selected}
                    onChange={(e) => setFilter(e.target.value)}
                  >
                    <option value="">{copy('library.allWorks')}</option>
                    {Array.from(works, ([key, title]) => (
                      <option lang="zh-CN" data-source-text="" key={key} value={key}>
                        {title}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {shown === undefined ? (
                <p className="me-card-status" role="status">{copy('library.loadingYourShelf')}</p>
              ) : shown.length === 0 ? (
                <div className="guest-empty">
                  <span className="guest-empty-icon">
                    <Icon name="bookmark" size={22} />
                  </span>
                  <div>
                    <strong>{copy('library.yourShelfIsEmpty')}</strong>
                    <p>{copy('library.addAChapterToYourShelfToFindIt')}</p>
                    <ReaderLink className="return" href="/stories">{copy('library.browseStories')}{' '}<Icon name="arrow" size={16} />
                    </ReaderLink>
                  </div>
                </div>
              ) : (
                <ul className="guest-books">
                  {shown.map((b) => {
                    const chapter = published.get(identityKey(b.href))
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
                            <SourceText>{chapter?.work ?? b.work}</SourceText>
                            {chapter && <> · <ChapterLabelText label={chapter.label} /></>}
                          </small>
                          <strong><SourceText>{title}</SourceText></strong>
                          {!accessible && (
                            <small className="me-book-unavailable">{copy('library.unavailable')}</small>
                          )}
                        </span>
                      </>
                    )
                    return (
                      <li key={b.href} className="me-book-card">
                        {accessible ? (
                          <ReaderLink href={chapter?.href ?? b.href}>{content}</ReaderLink>
                        ) : (
                          <div>{content}</div>
                        )}
                        {full && (
                          <button
                            type="button"
                            className="guest-remove"
                            aria-label={copy('library.remove2')}
                            onClick={async () =>
                              setError(
                                (await save(b, false))
                                  ? ''
                                  : copy('library.couldNotRemoveThisItemTryAgain'),
                              )
                            }
                          >{copy('library.remove2')}</button>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>

            {!full && (
              <section className="guest-characters" aria-label={copy('page.play.title')}>
                <SectionHeader>{copy('page.play.title')}</SectionHeader>
                <ReaderLink className="me-interactive-card" href="/character/mio">
                  <span className="me-interactive-badge" aria-hidden="true">
                    <Icon name="spark" size={18} />
                  </span>
                  <span className="me-interactive-copy">
                    <strong><SourceText>阿澪</SourceText></strong>
                    <small>{copy('library.tidepostStartTheStory')}</small>
                  </span>
                  <span className="me-interactive-go">{copy('library.open')}<Icon name="arrow" size={16} />
                  </span>
                </ReaderLink>
              </section>
            )}
          </div>

          {!full && signedIn && (
            <aside className="me-rail" aria-label={copy('library.membershipAndAccount')}>
              <Membership key={reader.id} readerId={reader.id} onWalletChain={setWalletChain} />

              <section className="me-card me-account" aria-label={copy('library.signInMethodsAndAccount')}>
                <div className="me-card-head">
                  <h2>{copy('library.signInMethodsAndAccount')}</h2>
                </div>

                <div className="me-bind-list">
                  {!global && <div className="me-bind-row">
                    <div className="me-bind-info">
                      <span className="me-bind-icon me-bind-icon-wechat">
                        <WechatIcon size={16} />
                      </span>
                      <div>
                        <strong>{copy('library.wechat')}</strong>
                        <small>
                          {reader.wechatLinked
                            ? copy('library.scanAQrCodeToSignIn')
                            : copy('library.linkWechatToSignInByQrCode')}
                        </small>
                      </div>
                    </div>
                    {reader.wechatLinked ? (
                      <span className="me-status-pill me-status-ok">
                        <Icon name="check" size={12} />{copy('library.linked')}</span>
                    ) : (
                      <WechatButton
                        readerId={reader.id}
                        returnTo="/me"
                        variant="inline"
                      />
                    )}
                  </div>}

                  {global && reader.googleLinked && <div className="me-bind-row">
                    <div className="me-bind-info"><div>
                      <strong>{copy('web3.google.label')}</strong>
                      <small>{reader.googleVerifiedEmail ?? reader.email}</small>
                    </div></div>
                    <span className="me-status-pill">{copy('library.linked')}</span>
                  </div>}

                  {reader.email ? (
                    <div className="me-bind-row">
                      <div className="me-bind-info">
                        <span className="me-bind-icon">
                          <Icon name="mail" size={16} />
                        </span>
                        <div>
                          <strong>{copy('library.email')}</strong>
                          <small className="me-bind-email-val">
                            {reader.email}
                          </small>
                        </div>
                      </div>
                      <span className="me-status-pill">{copy('library.linked')}</span>
                    </div>
                  ) : (
                    <LinkEmail readerId={reader.id} />
                  )}
                  {global && reader.wallets?.map(address => <div className="me-bind-row web3-wallet-row" key={address}>
                    <div><strong>{copy('web3.linkedWallet')}</strong><code>{address}</code></div>
                    <button type="button" className="me-text-btn" disabled={walletBusy} onClick={async () => {
                      setWalletBusy(true)
                      setError('')
                      try {
                        await request('wallet/unlink', { address }, reader.id)
                        await refresh()
                      } catch (error) { setError(web3Error(error, copy)) }
                      finally { setWalletBusy(false) }
                    }}>{copy('web3.unlinkWallet')}</button>
                  </div>)}
                  {global && methods?.wallet && <WalletAuth readerId={reader.id} configuredChain={walletChain} />}
                </div>

                <div className="me-account-foot">
                  <span>{copy('library.readerId')}</span>
                  <button
                    type="button"
                    className="me-id-copy"
                    title={copy('library.copyFullReaderId')}
                    onClick={() => void copyReaderId(reader.id)}
                  >
                    <code>
                      {reader.id.length > 14
                        ? reader.id.slice(0, 8) + '…' + reader.id.slice(-4)
                        : reader.id}
                    </code>
                    <span>{copiedId ? copy('library.copied') : copy('library.copy')}</span>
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
