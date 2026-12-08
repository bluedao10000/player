import { chapterLabelDetails, type ChapterCard, type WorldCard } from '@anime/shared/knowledge'
import type { ReactNode } from 'react'
import { SourceText } from '../global/reader-view'
import { useReaderView } from '../i18n/provider'
import { chapterFormat } from '../i18n/reader-labels'

export function ChapterLabelText({ label }: { label: ReturnType<typeof chapterLabelDetails> }) {
  return label.kind === 'authored' && label.text ? <SourceText>{label.text}</SourceText> : label.text
}

export function DisplayChapterLabel({ work, chapter, fallback, filmLabel }: {
  work: Pick<WorldCard, 'format'>
  chapter: Pick<ChapterCard, 'label'>
  fallback?: ReactNode
  filmLabel?: string
}) {
  const { locale } = useReaderView()
  const label = chapterLabelDetails(work, chapter, chapterFormat(locale))
  if (!label.text) return fallback ?? null
  if (label.kind === 'film' && filmLabel) return filmLabel
  return <ChapterLabelText label={label} />
}
