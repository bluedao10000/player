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
  return invalid
}
void checkMessageTypes
