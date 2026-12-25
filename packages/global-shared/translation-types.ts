export type SourceLocale = 'zh'
export type TargetLocale = 'en' | 'ja' | 'ko'
export type TranslationLocale = SourceLocale | TargetLocale
export type TranslationStatus = 'complete' | 'partial' | 'untranslated'
export type FieldProvenance = { lang: string; state: 'reviewed' | 'fallback' | 'original' }
export type TranslationMeta = {
  locale: TranslationLocale
  source: 'zh-CN'
  release: string | null
  identity?: string
  source_hash?: string
  fields: Record<string, FieldProvenance>
  aliases?: Record<string, string>
  reviewedLocales?: TargetLocale[]
  coverage?: Record<string, TargetLocale[]>
}
export type Localized = {
  _i18n?: TranslationMeta
  translation_status?: TranslationStatus
  reviewedLocales?: TargetLocale[]
}
export type EditorialProjection = Record<string, { source_hash: string; data: unknown }>
