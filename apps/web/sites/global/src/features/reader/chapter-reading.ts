import type { ChapterDetail } from '@anime/global-shared/knowledge'
import { hasOriginalLanguage } from '../translations/provenance'

export function originalLocators(items?: ChapterDetail['attribution'] | null) {
  return (items ?? []).filter(item => item.uri.startsWith('https://') && item.locator && hasOriginalLanguage(item, 'locator'))
}

// An explicitly empty published edition is authoritative, not a request for fallback.
export function chapterReading({ reader_passages, research, blocks }: ChapterDetail) {
  if (reader_passages != null) return { kind: 'published' as const, blocks: reader_passages }
  if (!research) return { kind: 'raw' as const, blocks }
  return {
    kind: 'research' as const,
    paragraphs: research.paragraphs.map(({ text, _i18n, cites }, i) => ({ _i18n, cites, key: `research-${i + 1}`, text, anchors: [] })),
    blocks: blocks.filter(block => block.anchors.length > 0),
  }
}
