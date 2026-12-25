import { useEffect, useState } from 'react'
import { worldChapter, type ChapterDetail } from '@anime/global-shared/knowledge'
import { useMessages, useReaderView } from '../i18n/provider'
import { registry } from '../i18n/registry'
import { fieldLanguage, sourceValue } from '../translations/provenance'
import { SourceText } from '../global/reader-view'

const pending = new Map<string, Promise<ChapterDetail>>()
const chapterLink = /^\/work\/([a-z0-9-]+)\/chapter\/([a-z0-9-]+)#([a-zA-Z0-9_-]+)$/

export function translatedPassage(detail: ChapterDetail, anchor: string, tag: string, original: string) {
  const block = [...(detail.reader_passages ?? []), ...(detail.blocks ?? [])].find(
    item => item.anchors?.includes(anchor) || 'reading-' + item.key === anchor,
  )
  const quote = original.trim().replace(/(?:…+|\.{3})$/, '').trimEnd()
  return block && quote && fieldLanguage(block, 'text') === tag &&
    sourceValue(block, 'text', block.text).startsWith(quote) ? block.text : undefined
}

export function CitationExcerpt({ href, original }: { href: string; original: string }) {
  const view = useReaderView()
  const { t } = useMessages()
  const [result, setResult] = useState<{ key: string; text?: string }>()
  const { locale } = view
  const tag = registry[locale].tag
  const key = locale + href
  useEffect(() => {
    const match = chapterLink.exec(href)
    if (!view.localized || !view.overlay || locale === 'zh' || !match) return
    let active = true
    const [, work, chapter, anchor] = match
    const id = [locale, work, chapter].join('/')
    let request = pending.get(id)
    if (!request) {
      request = worldChapter(work, chapter, { locale }).finally(() => pending.delete(id))
      pending.set(id, request)
    }
    request.then(data => { if (active) setResult({ key, text: translatedPassage(data, anchor, tag, original) }) },
      () => { if (active) setResult({ key }) })
    return () => { active = false }
  }, [href, key, locale, original, tag, view.localized, view.overlay])
  if (!view.localized || locale === 'zh') return <SourceText>{original}</SourceText>
  if (result?.key === key && result.text) return <span lang={tag}>{result.text}</span>
  return <span>{t('source.notice')} <SourceText>{original}</SourceText></span>
}
