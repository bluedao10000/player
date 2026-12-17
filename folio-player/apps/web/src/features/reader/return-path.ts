export function returnPath(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 2048 || !raw.startsWith('/') || /[\\\x00-\x1f]/.test(raw)) return '/me'
  try {
    const url = new URL(raw, 'https://local.invalid')
    if (url.origin === 'https://local.invalid' &&
        /^\/(?:$|(?:me|shelf|works|characters)$|work\/[a-z0-9_-]+(?:\/(?:chapter|character|scene)\/[a-z0-9_-]+)?\/?$)/.test(url.pathname)) {
      return url.pathname + url.search + url.hash
    }
  } catch {}
  return '/me'
}
