import { en } from './en'
import { ja } from './ja'
import { ko } from './ko'
import { zhCN } from './zh-CN'
import { makeFormat } from './format'
import { publishedLocales, type registry, type AppLocale, type PublishedLocale } from './registry'
import type { Catalog, Fmt, MessageArgs, MessageKey } from './schema'

export type Bundles = { [L in AppLocale]: (typeof registry)[L]['published'] extends true ? Catalog : Catalog | null }
export const bundles = { en, zh: zhCN, ja, ko } satisfies Bundles

const readers = new Map(publishedLocales().map(({ id }) => [id, buildMessages(id)] as const))

function buildMessages(locale: PublishedLocale) {
  const catalog = bundles[locale]
  const format = makeFormat(locale)
  function t<K extends MessageKey>(key: K, ...args: MessageArgs[K] extends undefined ? [] : [MessageArgs[K]]): string {
    const message = catalog[key]
    if (typeof message === 'string') return message
    return (message as (params: MessageArgs[K], format: Fmt) => string)(args[0] as MessageArgs[K], format)
  }
  return { t, format }
}

export function messagesFor(locale: PublishedLocale) {
  return readers.get(locale)!
}
