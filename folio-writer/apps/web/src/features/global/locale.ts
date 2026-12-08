export const defaultLocale = 'en'
export const supportedLocales = [defaultLocale] as const
export type GlobalLocale = (typeof supportedLocales)[number]

const messages = {
  en: {
    brand: 'Folio Global',
    discover: 'Discover anime worlds',
    summary: 'Explore anime, meet the characters, and follow their stories scene by scene.',
    empty: 'There are no published works yet.',
    characters: 'Characters',
    chapters: 'Episodes & stories',
    scenes: 'Scenes',
    appearances: 'Appearances',
    chapter: 'Read the episode',
    source: 'English translation is unavailable. The published source text is shown below.',
    account: 'Account',
    walletSignIn: 'Sign in with a wallet',
    walletNetwork: 'Use an EVM wallet on Base Sepolia. You’ll connect first, then sign a message to sign in.',
    walletConnect: 'Connect wallet',
    emailSignIn: 'Sign in with email',
    email: 'Email address',
    sendCode: 'Send sign-in code',
    verifyCode: 'Sign in',
    code: 'Sign-in code',
    codeSent: 'Enter the six-digit code from your email.',
    signedIn: 'You’re signed in to Folio Global.',
    signOut: 'Sign out',
    emailInvalid: 'Check your email address and try again.',
    codeInvalid: 'The code is invalid or expired. Request a new code to try again.',
    tryLater: 'Please wait a minute before requesting another code.',
    authUnavailable: 'Email sign-in is temporarily unavailable. Please try again shortly.',
    missing: 'Page not found',
    unavailable: 'The catalog is temporarily unavailable. Please try again shortly.',
  },
} satisfies Record<GlobalLocale, Record<string, string>>

export function translate(key: keyof typeof messages.en, locale: GlobalLocale = defaultLocale) {
  return messages[locale][key]
}
