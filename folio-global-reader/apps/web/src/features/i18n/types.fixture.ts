import { messagesFor, bundles, type Bundles } from './catalog'
import { defineCatalog } from './schema'

function checkMessageTypes() {
  const { t } = messagesFor('en')
  // @ts-expect-error unknown message key
  t('missing')
  // @ts-expect-error substitutions are required
  t('auth.codeSent')
  // @ts-expect-error the email is a string
  t('auth.codeSent', { email: 42 })
  // @ts-expect-error catalogs must be complete
  defineCatalog({})
  // @ts-expect-error catalogs reject unknown keys
  defineCatalog({ ...bundles.en, extra: '' })
  // @ts-expect-error published locales must have a dictionary
  const invalid: Bundles = { ...bundles, en: null }
  // @ts-expect-error published Japanese must have a dictionary
  const invalidJapanese: Bundles = { ...bundles, ja: null }
  // @ts-expect-error published Korean must have a dictionary
  const invalidKorean: Bundles = { ...bundles, ko: null }
  // @ts-expect-error Japanese substitutions are required
  messagesFor('ja').t('labels.episode')
  // @ts-expect-error Korean substitutions must use the declared type
  messagesFor('ko').t('shelf.itemCount', { count: '3' })
  return [invalid, invalidJapanese, invalidKorean]
}
void checkMessageTypes
