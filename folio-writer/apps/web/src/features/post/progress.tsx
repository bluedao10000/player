import { SourceText, ReaderLink } from '../global/reader-view'
import { useMessages } from '../i18n/provider'
import { useEffect, useState } from 'react'
import {
  chapterPath,
  readLocal,
  useBrowserRecord,
  writeLocal,
} from '../reader/bookmarks'
import {
  accountSnapshot,
  lastPosition,
  legacyReaderText,
  positionLanguage,
  progressPayload,
  request,
  useAccount,
  type Position,
} from '../reader/account'
import { fieldSourceLanguage, sourceValue } from '../translations/provenance'
import { catalog, storyUrl } from './catalog'
import { Icon } from './icons'

const lastKey = 'tidepost.last-read.v1'
export function readingSource(owner: unknown, field: string, display: string) {
  return legacyReaderText(sourceValue(owner, field, display), fieldSourceLanguage(owner, field))
}

export function readingExcerpt(text: string) {
  const trimmed = text.trim()
  return trimmed.length > 40 ? trimmed.slice(0, 40) + '…' : trimmed
}

function position(slug: string) {
  const [n, id, excerpt, , , , , , excerptLang, , , sourceExcerpt] = readLocal('tidepost.progress.' + slug)
  return {
    percent: Math.max(0, Math.min(100, Number(n) || 0)),
    anchor: id && /^[\w-]+$/.test(id) ? id : '',
    excerpt: excerpt || '',
    excerptLang: positionLanguage(excerpt || '', excerptLang),
    sourceExcerpt,
  }
}
export function readLastChapter() {
  const [slug, path, name, work, titleLang, workLang, sourceTitle, sourceWork] = readLocal(lastKey)
  const story = catalog.find((s) => s.slug === slug)
  const href = path && chapterPath.test(path) ? path : story && storyUrl(story)
  const title = name || story?.title
  if (!href || !title) return null
  const { percent, anchor, excerpt, excerptLang, sourceExcerpt } = position(slug)
  const workTitle = work || (story ? '潮汐邮局' : '')
  return {
    href,
    title,
    titleLang: positionLanguage(title, titleLang),
    excerpt,
    excerptLang,
    work: workTitle,
    workLang: positionLanguage(workTitle, workLang),
    sourceTitle,
    sourceWork,
    sourceExcerpt,
    percent,
    resume: href + '#' + (anchor || 'resume'),
  }
}
export function guestPositions(
  chapters: (Pick<Position, 'href' | 'title' | 'work' | 'titleLang' | 'workLang' | 'sourceTitle' | 'sourceWork'>)[],
): Position[] {
  const rows: Position[] = []
  const directory = new Map(chapters.map((c) => [c.href, c]))
  const recent = readLastChapter()
  const prefix = 'tidepost.progress.'
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(prefix)) continue
      const slug = key.slice(prefix.length)
      const story = catalog.find((s) => s.slug === slug)
      const href = story ? storyUrl(story) : slug
      if (!chapterPath.test(href)) continue
      const [, , , stamp, oldTitle, oldWork, titleLang, workLang, , sourceTitle, sourceWork] = readLocal(key)
      const meta = directory.get(href)
      const latest = recent?.href === href ? recent : undefined
      const title = oldTitle || latest?.title || meta?.title || story?.title || href.split('/').at(-1)!
      const work = oldWork || latest?.work || meta?.work || (story ? '潮汐邮局' : href.split('/')[2])
      rows.push({
        href,
        title,
        titleLang: positionLanguage(title, oldTitle ? titleLang : latest?.titleLang || meta?.titleLang),
        work,
        workLang: positionLanguage(work, oldWork ? workLang : latest?.workLang || meta?.workLang),
        sourceTitle: sourceTitle ?? latest?.sourceTitle ?? meta?.sourceTitle ?? (meta && legacyReaderText(meta.title, meta.titleLang)),
        sourceWork: sourceWork ?? latest?.sourceWork ?? meta?.sourceWork ?? (meta && legacyReaderText(meta.work, meta.workLang)),
        ...position(slug),
        recordedAt: Number(stamp) || 0,
      })
    }
  } catch {
    /* Keep readable records if storage is restricted. */
  }
  // The legacy latest pointer also covers chapters opened without scrolling.
  if (recent) {
    const existing = rows.find((p) => p.href === recent.href)
    if (!existing)
      rows.push({
        ...recent,
        anchor: recent.resume.split('#')[1].replace(/^resume$/, ''),
        excerpt: recent.excerpt || '',
        recordedAt: 1,
      })
    else if (!existing.recordedAt) existing.recordedAt = 1
  }
  return rows
}
export function useLastChapter() {
  const reader = useAccount()
  const local = useBrowserRecord(readLastChapter)
  return reader === null
    ? local
    : reader && reader !== 'error'
      ? lastPosition(reader)
      : undefined
}
export function ReadingProgress({
  slug,
  href,
  title,
  titleLang = 'zh-CN',
  sourceTitle = legacyReaderText(title, titleLang),
  work,
  workLang = 'zh-CN',
  sourceWork = legacyReaderText(work, workLang),
  containerId = 'prose',
}: {
  slug: string
  href: string
  title: string
  titleLang?: string
  sourceTitle?: string
  work: string
  workLang?: string
  sourceWork?: string
  containerId?: string
}) {
  const { t: copy } = useMessages()

  const [value, setValue] = useState(0)
  const reader = useAccount()
  const actor =
    reader === null
      ? null
      : reader && reader !== 'error' && !reader.pending
        ? reader.id
        : undefined
  const [syncError, setSyncError] = useState(false)
  useEffect(() => {
    if (actor === undefined) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let active = true
    let sequence = 0
    const prose = document.getElementById(containerId)
    if (!prose) return
    const key = 'tidepost.progress.' + slug
    const cloud = accountSnapshot()
    const previous =
      cloud && cloud !== 'error'
        ? (cloud.positions.find((p) => p.href === href) ?? {
            percent: 0,
            anchor: '',
            excerpt: '',
            excerptLang: 'zh-CN',
          })
        : position(slug)
    let lastSaved = ''
    const persist = (percent: number, anchor: string, excerpt: string, excerptLang: string,
      sourceExcerpt = legacyReaderText(excerpt, excerptLang)) => {
      const now = accountSnapshot()
      if (
        actor === null
          ? now !== null
          : !now || now === 'error' || now.id !== actor
      )
        return
      const signature = JSON.stringify([percent, anchor, excerpt, excerptLang, sourceExcerpt])
      if (signature === lastSaved) return
      lastSaved = signature
      const recordedAt = Date.now()
      if (!actor) {
        writeLocal(key, [
          String(percent),
          anchor,
          excerpt,
          String(recordedAt),
          title,
          work,
          titleLang,
          workLang,
          excerptLang,
          sourceTitle,
          sourceWork,
          sourceExcerpt,
        ])
        writeLocal(lastKey, [slug, href, title, work, titleLang, workLang, sourceTitle, sourceWork])
      } else {
        const serial = ++sequence
        void request(
          'progress',
          progressPayload({ href, title, titleLang, sourceTitle, work, workLang, sourceWork, percent, anchor,
            excerpt, excerptLang, sourceExcerpt, recordedAt }),
          actor,
          true,
        )
          .then(() => {
            if (active && serial === sequence) setSyncError(false)
          })
          .catch(() => {
            if (active && serial === sequence) {
              lastSaved = ''
              setSyncError(true)
            }
          })
      }
    }
    const start = () =>
      Math.max(
        0,
        prose.getBoundingClientRect().top +
          window.scrollY -
          window.innerHeight * 0.4,
      )
    const span = () => Math.max(1, prose.offsetHeight)
    const requested = location.hash.slice(1)
    const requestedTarget = requested && document.getElementById(requested)
    if (requestedTarget && prose.contains(requestedTarget)) {
      requestedTarget.scrollIntoView()
    } else if (
      requested === 'resume' ||
      (requested &&
        requested === previous.anchor &&
        !document.getElementById(requested))
    ) {
      const target = previous.anchor && document.getElementById(previous.anchor)
      if (target) target.scrollIntoView()
      else window.scrollTo(0, start() + (span() * previous.percent) / 100)
    }
    const paragraphs = Array.from(
      prose.querySelectorAll<HTMLElement>('p[data-block][id]'),
    )
    let moved = false
    const percentage = () =>
      Math.round(
        Math.max(0, Math.min(1, (window.scrollY - start()) / span())) * 100,
      )
    function update() {
      moved = true
      setValue(percentage())
      clearTimeout(timer)
      timer = setTimeout(save, 350)
    }
    function save() {
      if (!moved && !paragraphs.some((p) => p.id === requested)) return
      const line = window.innerHeight * 0.4
      const linked = paragraphs.find((p) => p.id === requested)
      const atLinked =
        linked && Math.abs(linked.getBoundingClientRect().top) < 48
      const block =
        (!moved || atLinked) && linked
          ? linked
          : paragraphs
              .filter((p) => p.getBoundingClientRect().top <= line)
              .at(-1)
      // Scrolling back to the chapter header or its exploration history leaves
      // the last observed paragraph intact.
      if (!block && prose && prose.getBoundingClientRect().top > line) return
      const pct = percentage()
      if (paragraphs.length > 0 && !block && pct < 100) return
      const excerpt = readingExcerpt(block?.textContent ?? '')
      persist(pct, block?.id || '', excerpt, positionLanguage(excerpt, block?.dataset.readingLang), block?.dataset.readingSource)
    }
    function visibility() {
      if (document.visibilityState === 'hidden') save()
    }
    setValue(percentage())
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('pagehide', save)
    if (paragraphs.some((p) => p.id === requested)) save()
    else if (previous.anchor || previous.percent > 0) {
      const excerpt = previous.excerpt || ''
      const sourceExcerpt = 'sourceExcerpt' in previous && typeof previous.sourceExcerpt === 'string' ? previous.sourceExcerpt
        : paragraphs.find(p => p.id === previous.anchor)?.dataset.readingSource
      persist(previous.percent, previous.anchor, excerpt, positionLanguage(excerpt, previous.excerptLang), sourceExcerpt)
    }
    document.addEventListener('visibilitychange', visibility)
    return () => {
      clearTimeout(timer)
      save()
      active = false
      window.removeEventListener('scroll', update)
      window.removeEventListener('pagehide', save)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [slug, href, title, titleLang, sourceTitle, work, workLang, sourceWork, containerId, actor])
  return (
    <>
      {syncError && (
        <button
          className="reader-retry"
          onClick={() => window.dispatchEvent(new Event('scroll'))}
        >{copy('progress.progressCouldNotSyncRetry')}</button>
      )}
      <div
        className="progress"
        role="progressbar"
        aria-label={copy('progress.readingProgress')}
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span style={{ width: value + '%' }} />
      </div>
    </>
  )
}
export function ContinueReading() {
  const { t: copy } = useMessages()

  const last = useLastChapter()
  if (!last) return null
  return (
    <ReaderLink className="continue" href={last.resume}>
      <Icon name="bookmark" />
      <div>
        <small>{copy('progress.continueReading')}{last.work && <> · <SourceText lang={last.workLang || undefined}>{last.work}</SourceText></>}</small>
        <strong><SourceText lang={last.titleLang || undefined}>{last.title}</SourceText></strong>
      </div>
      <span>{last.percent}%</span>
      <Icon name="arrow" />
    </ReaderLink>
  )
}
