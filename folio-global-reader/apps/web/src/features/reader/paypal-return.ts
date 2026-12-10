import { isPayPalOrderId } from './web3-contract'

export function payPalReturn(url: URL) {
  if (!/^\/(?:en|zh|ja|ko)\/me$/.test(url.pathname)) return
  const modes = url.searchParams.getAll('paypal')
  if (!modes.length) return
  if (modes.length === 1 && modes[0] === 'cancel') return { type: 'cancel' } as const
  const tokens = url.searchParams.getAll('token')
  if (modes.length === 1 && modes[0] === 'return' && tokens.length === 1 && isPayPalOrderId(tokens[0])) {
    return { type: 'return', token: tokens[0] } as const
  }
  return { type: 'invalid' } as const
}

export function clearPayPalReturn(url: URL, browserHistory: Pick<History, 'replaceState' | 'state'>) {
  for (const key of ['paypal', 'token', 'PayerID']) url.searchParams.delete(key)
  browserHistory.replaceState(browserHistory.state, '', url)
}

export function payPalReturnCaptures<T>(capture: (reader: string, token: string) => Promise<T>) {
  const requests = new Map<string, Promise<T>>()
  const key = (reader: string, token: string) => reader + ':' + token
  return {
    subscribe(reader: string, token: string, onResult: (result: T) => void, onError: (error: unknown) => void) {
      const id = key(reader, token)
      let request = requests.get(id)
      if (!request) {
        request = capture(reader, token)
        requests.set(id, request)
      }
      let active = true
      void request.then(result => { if (active) onResult(result) }, error => { if (active) onError(error) })
      return () => { active = false }
    },
    forget(reader: string, token: string) {
      requests.delete(key(reader, token))
    },
  }
}
