export type InitialHomeSearch = {
  value: string
  focused: boolean
  start: number | null
  end: number | null
}

let pending: InitialHomeSearch | undefined

export function readLiveHomeSearch(): InitialHomeSearch | undefined {
  if (typeof document === 'undefined') return
  const input = document.querySelector<HTMLInputElement>('#app .folio-home-search input[name="q"], .folio-home-search input[name="q"]')
  if (!input) return
  const focused = document.activeElement === input
  if (!input.value && !focused) return
  return {
    value: input.value,
    focused,
    start: input.selectionStart,
    end: input.selectionEnd,
  }
}

// Preserve any query the user typed into the SSR search box on a slow network
// before React replaces #app on initial client mount.
export function captureInitialHomeSearch() {
  const live = readLiveHomeSearch()
  if (live) pending = live
}

export function consumeInitialHomeSearch(): InitialHomeSearch | undefined {
  const current = pending
  pending = undefined
  return current
}
