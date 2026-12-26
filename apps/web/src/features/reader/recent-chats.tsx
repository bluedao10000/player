import { useEffect, useState } from 'react'
import { explorationSessionId } from '@anime/shared/exploration'
import { roleplayChapterHref, roleplaySlug } from '../worlds/episode-roleplay-links'
import { SectionHeader } from '../post/design'
import { Icon } from '../post/icons'
import { ReaderRequestError, request } from './account'
import type { libraryCatalog } from './library'

type Chat = {
  kind: 'roleplay'; work: string; chapter: string; sessionId: string
  revision: number; characterName: string; episode: number
}

export function recentChats(items: unknown): Chat[] {
  if (!Array.isArray(items)) return []
  const seen = new Set<string>()
  return items.filter((item): item is Chat => {
    if (item?.kind !== 'roleplay' || !roleplaySlug(item.work) || !roleplaySlug(item.chapter) ||
        !explorationSessionId(item.sessionId) || !Number.isSafeInteger(item.revision) || item.revision <= 0 ||
        !Number.isSafeInteger(item.episode) || item.episode <= 0 ||
        typeof item.characterName !== 'string' || !item.characterName.trim()) return false
    const key = item.work + '/' + item.characterName
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 5)
}

export function RecentChats({ reader, catalog }: {
  reader?: string; catalog: Awaited<ReturnType<typeof libraryCatalog>>
}) {
  const [items, setItems] = useState<Chat[] | 'error'>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setItems(undefined)
    void request('activity?kind=roleplay', undefined, reader, false, controller.signal).then(page => {
      if (!controller.signal.aborted) setItems(recentChats(page?.conversations))
    }).catch(error => {
      if (!controller.signal.aborted) setItems(!reader && error instanceof ReaderRequestError && error.status === 401 ? [] : 'error')
    })
    return () => controller.abort()
  }, [reader, attempt])

  return <section className="me-recent" aria-label="最近聊过的角色">
    <SectionHeader href="/characters" link="找角色">最近聊过的角色</SectionHeader>
    {items === 'error' ? <p role="alert">暂时打不开对话记录。 <button type="button" className="me-pill-btn"
      onClick={() => setAttempt(n => n + 1)}>重试</button></p> :
      !items ? <p role="status">正在查找最近的对话…</p> :
      items.length === 0 ? <p>挑一个角色聊上几句，下次就能从这里接着聊。</p> :
      items.map(item => {
        const path = roleplayChapterHref(item.work, item.chapter)
        const title = catalog?.find(chapter => chapter.href === path)?.work
        // The private session key stays out of request URLs and public share links.
        const href = path + '?roleplay=1&continue=1&latestRevision=' + item.revision + '#resume-' + item.sessionId
        return <a key={item.sessionId} className="me-resume" href={href}>
          <span aria-hidden="true">{Array.from(item.characterName)[0]}</span>
          <div><strong>{item.characterName}</strong><small>{title && title + ' · '}第 {item.episode} 集</small></div>
          <b>接着聊 <Icon name="arrow" size={15} /></b>
        </a>
      })}
  </section>
}
