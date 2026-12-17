import { useEffect, useState } from 'react'

const prefix = 'folio.bookmark.v1:'
const changed = 'folio-bookmarks'
export const chapterPath =
  /^\/work\/[a-z0-9_-]+\/chapter\/[a-z0-9_-]+$/

function readLocal(key: string): string[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(data)
      ? data.filter((v): v is string => typeof v === 'string')
      : []
  } catch {
    return []
  }
}

// Each chapter has a separate key so two tabs can save different works independently.
export type Bookmark = { href: string; title: string; work: string }
export function readBookmarks() {
  const items = new Map<string, Bookmark & { order: number }>()
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(prefix)) continue
      const href = key.slice(prefix.length)
      if (!chapterPath.test(href)) continue
      const [stamp, title, work] = readLocal(key)
      if (title && work && Number.isFinite(Number(stamp))) {
        items.set(href, { href, title, work, order: Number(stamp) })
      }
    }
  } catch {
    /* Some visitors disable browser storage. */
  }
  return [...items.values()].sort((a, b) => b.order - a.order)
}

export function setBookmark(item: Bookmark, saved: boolean) {
  const key = prefix + item.href
  try {
    if (saved)
      localStorage.setItem(
        key,
        JSON.stringify([String(Date.now()), item.title, item.work]),
      )
    else localStorage.removeItem(key)
    window.dispatchEvent(new Event(changed))
    return true
  } catch {
    return false
  }
}

// Read private state only after hydration. Recheck when a cached tab is restored.
export function useBrowserRecord<T>(read: () => T) {
  const [value, setValue] = useState<T | undefined>(undefined)
  useEffect(() => {
    const sync = () => setValue(read())
    sync()
    window.addEventListener('storage', sync)
    window.addEventListener(changed, sync)
    window.addEventListener('pageshow', sync)
    return () => {
      window.removeEventListener('storage', sync)
      window.removeEventListener(changed, sync)
      window.removeEventListener('pageshow', sync)
    }
  }, [read])
  return value
}
