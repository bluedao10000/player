import { normalizeText, targetTextIssue } from '../../apps/web/sites/global/src/features/translations/core.ts'

// Exact exceptions to the script requirement. An embedded name may also name
// its token so the rest of the approved line still has to pass screening.
const approvals = new Map([
  ['ja/apothecary-diaries-s3-2026/world/work/cast_title', { target: '登場人物' }],
  ['ko/magical-explorer-tv-2026/discovery/title', { target: '매지컬★익스플로러', token: '★' }],
  ['ko/magical-explorer-tv-2026/home/title', { target: '매지컬★익스플로러', token: '★' }],
])

const han = /\p{Script=Han}/u
const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u
const hangul = /\p{Script=Hangul}/u
const common = /^[\p{Script=Latin}\p{Number}\p{Punctuation}\p{Mark}\p{White_Space}\p{Sc}\p{Sm}°μΩ・ー々]+$/u
const japanese = /^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]+$/u
const placeholder = /\b(?:TODO|TBD|FIXME|PLACEHOLDER)\b/i
const separator = '[\\p{White_Space}\\p{Punctuation}\\p{Cf}]*'
const foldedLatinPlaceholder = new RegExp(
  '(?<![\\p{Script=Latin}\\p{Number}])(?:' +
  ['todo', 'tbd', 'fixme', 'placeholder'].map(word => [...word].join(separator)).join('|') +
  ')(?![\\p{Script=Latin}\\p{Number}])', 'iu',
)
const foldedPlaceholder = /(?:待翻译|待翻譯|暂缺|暫缺|未翻訳|翻訳待ち|번역예정|번역필요|미번역)/u
// Forms used in source prose that Japanese does not use. Shared kanji such as
// 国 and 体 are deliberately absent.
const simplified = /[这们说讲让为从应进场关对过现实简释认谢门见书观读觉继给东乐还难动爱风岁线级谁没话纲]/u
const chinesePhrases = /(?:這個故事|这个故事|講述了|讲述了|他們在|他们在|她們在|她们在|故事發生在|故事发生在|在這個|在这个|這是一個|这是一个|讀者可以|读者可以|登場角色們|登场角色们)/u
const numeric = /^(?=.*\p{Number})[\p{Number}\p{Punctuation}\p{White_Space}\p{Sc}\p{Sm}]+(?:°[CF]?|fps|px|μm|mm|cm|km|kg|Hz|GB|MB|W|m|s|Ω)?$/iu

const fold = value => value.normalize('NFKC').trim().replace(/[\p{White_Space}\p{Punctuation}\p{Cf}・]/gu, '')
const mask = (value, names) => names.reduce((text, name) => text.replaceAll(name, ' '), value)

function failure(target, locale, source, field, names) {
  const structural = targetTextIssue(target, locale)
  if (structural) return structural
  if (placeholder.test(target)) return 'Invalid target text'
  if (locale === 'en') return

  const screen = target.normalize('NFKC').trim()
  const folded = fold(screen)
  if (foldedLatinPlaceholder.test(screen) || foldedPlaceholder.test(folded) || !folded) return 'Invalid target text'
  if (folded === fold(field.raw) && /\p{Letter}/u.test(folded)) return 'Copied source text'

  const { work, page } = source.identity
  const approval = approvals.get(locale + '/' + work + '/' + page + field.path)
  const approved = approval?.target === target
  const prose = approved ? (approval.token ? screen.replaceAll(approval.token, ' ') : '') : screen

  if (locale === 'ja' && (simplified.test(prose) || chinesePhrases.test(fold(prose)))) return 'Unexpected Chinese text in Japanese target'
  if (locale === 'ko' && han.test(prose)) return 'Unexpected Han script in Korean target'
  if (locale === 'ja') {
    // Check the full source and copied Han clauses after masking verified names.
    const displayed = fold(mask(prose, names))
    const sourceText = mask(field.raw.normalize('NFKC'), names)
    const foldedSource = fold(sourceText)
    if (foldedSource.length >= 4 && han.test(foldedSource) && displayed.includes(foldedSource))
      return 'Copied Chinese source text'
    const captured = sourceText.split(/[。！？!?；;，,、\n]/u).map(fold)
    if (captured.some(clause => /^[\p{Script=Han}]{4,}$/u.test(clause) && displayed.includes(clause)))
      return 'Copied Chinese source clause'
    if (captured.some(clause => [...clause.matchAll(/(?=(\p{Script=Han}{8}))/gu)].some(([, fragment]) => displayed.includes(fragment))))
      return 'Copied Chinese source fragment'
  }

  for (const char of prose) {
    if (!common.test(char) && !(locale === 'ja' ? japanese.test(char) : hangul.test(char)))
      return 'Unexpected script in ' + locale + ' target'
  }
  if (!prose || (numeric.test(prose) && numeric.test(field.raw.normalize('NFKC').trim()))) return
  if (!(locale === 'ja' ? kana : hangul).test(prose))
    return 'Target requires ' + (locale === 'ja' ? 'kana' : 'Hangul') + ' or an exact editorial approval'
}

export function validateTargets(source, record) {
  const paths = new Map(source.fields.map(field => [field.path, field]))
  const originals = Array.isArray(record.originals) ? record.originals : []
  const designated = new Set()
  const names = new Set()
  for (const original of originals) {
    if (!original || paths.get(original.path)?.raw !== original.source || typeof original.source !== 'string') continue
    designated.add(original.path)
    if (/\/(?:name|original_name|title)$/.test(original.path) && original.source.trim())
      names.add(normalizeText(original.source).normalize('NFKC'))
  }
  const maskNames = [...names].sort((a, b) => b.length - a.length)
  for (const field of source.fields) {
    if (!field.raw || designated.has(field.path)) continue
    const mapping = field.kind === 'portable' && Object.hasOwn(record.strings, field.raw)
      ? { target: record.strings[field.raw] }
      : field.kind === 'extra' && record.extras && Object.hasOwn(record.extras, field.path)
        ? record.extras[field.path] : undefined
    if (mapping === undefined) continue
    const issue = failure(mapping?.target, record.locale, source, field, maskNames)
    if (issue) throw new Error(record.locale + ' ' + field.path + ' — ' + issue)
  }
}
