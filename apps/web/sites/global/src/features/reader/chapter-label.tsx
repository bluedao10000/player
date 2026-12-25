import { chapterLabelDetails, type ChapterCard, type WorldCard } from '@anime/global-shared/knowledge'
import type { ReactNode } from 'react'
import { FieldText } from '../global/reader-view'
import { useReaderView } from '../i18n/provider'
import { chapterFormat } from '../i18n/reader-labels'

export function ChapterLabelText({ label, owner }: { label: ReturnType<typeof chapterLabelDetails>; owner?: unknown }) {
  return label.kind === 'authored' && label.text ? <FieldText owner={owner} field="label">{label.text}</FieldText> : label.text
}

export function DisplayChapterLabel({ work, chapter, fallback, filmLabel }: {
  work: Pick<WorldCard, 'format'>
  chapter: Pick<ChapterCard, 'label' | '_i18n'>
  fallback?: ReactNode
  filmLabel?: string
}) {
  const { locale } = useReaderView()
  const label = chapterLabelDetails(work, chapter, chapterFormat(locale))
  if (!label.text) return fallback ?? null
  if (label.kind === 'film' && filmLabel) return filmLabel
  return <ChapterLabelText owner={chapter} label={label} />
}
