import { messagesFor } from './catalog'
import type { PublishedLocale } from './registry'

export function chapterFormat(locale: PublishedLocale) {
  const { t } = messagesFor(locale)
  return {
    film: () => t('labels.film'),
    episode: (episode: number) => t('labels.episode', { episode }),
  }
}
