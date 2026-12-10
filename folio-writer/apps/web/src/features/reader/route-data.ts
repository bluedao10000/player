export const knowledgeSearch = (s: Record<string, unknown>) => ({
    q:
      typeof s.q === 'string'
        ? s.q.trim().slice(0, 128) || undefined
        : undefined,
    after:
      typeof s.after === 'string' && /^[a-f\d-]{36}$/i.test(s.after)
        ? s.after
        : undefined,
  })

const googleResults = ['confirm-email', 'conflict', 'cancelled', 'expired', 'failed', 'try_again'] as const
export type GoogleResult = typeof googleResults[number]
export function googleSearch(value: unknown) {
  return googleResults.find(result => result === value)
}

export function loginSearch(search: Record<string, unknown>) {
  return {
    google: googleSearch(search.google),
    returnTo: typeof search.returnTo === 'string' ? search.returnTo : undefined,
    wechat: typeof search.wechat === 'string' &&
      ['conflict', 'cancelled', 'expired', 'failed'].includes(search.wechat) ? search.wechat : undefined,
  }
}
