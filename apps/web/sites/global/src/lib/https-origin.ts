export function httpsOrigin(value: string | undefined, setting: string): string {
  if (value && /^https:\/\/[^/?#\\@\s]+\/?$/.test(value)) {
    try {
      return new URL(value).origin
    } catch {
      // Report the setting name instead of the invalid value.
    }
  }
  throw new Error(setting + ' must be a bare HTTPS origin')
}
