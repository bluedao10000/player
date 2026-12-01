import { useEffect, useRef, useState } from 'react'
import type { WorldOverview } from '@anime/shared/knowledge'
import { Layout, SectionHeader } from '../post/design'
import { Icon } from '../post/icons'
import { getStoryGuide, readableChapters, type StoryGuide } from './work-chat-data'
import { publishedStoryTransport, type StoryAnswer, type StoryTurn } from './work-chat-transport'
import { scopeOf, StoryClues, WorkInfo } from './work-chat-panels'

type Sheet = '作品信息' | '故事线索' | '故事背景'

function Composer({ title, replyLabel, busy, send }: { title: string; replyLabel: string; busy: boolean; send: (question: string) => boolean }) {
  const [draft, setDraft] = useState('')
  return <form className="wc-composer" onSubmit={e => {
    e.preventDefault()
    if (send(draft)) setDraft('')
  }}>
    <div className="wc-inputbox">
      <textarea aria-label={`关于《${title}》的问题`} placeholder="写下你的问题…" rows={2} value={draft}
        onChange={e => setDraft(e.target.value)} onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
            e.preventDefault()
            e.currentTarget.form?.requestSubmit()
          }
        }} />
      <div className="wc-compose-foot"><small>{replyLabel}</small>
        <button type="submit" disabled={busy || !draft.trim()}>{busy ? '正在载入回复…' : '发送'}<Icon name="forward" size={14}/></button>
      </div>
    </div>
  </form>
}

function Answer({ world, answer, busy, ask }: { world: WorldOverview; answer: StoryAnswer; busy: boolean; ask: (q: string) => void }) {
  const chapters = readableChapters(world).filter(c => answer.context.chapterSlugs.includes(c.slug))
  return <div className="wc-answer">
    <h2>{answer.title}</h2>
    {answer.paragraphs.map((p,i) => <p key={i}>{p}</p>)}
    {!!chapters.length && <details className="wc-citations"><summary>查看章节出处</summary>
      <nav className="wc-sources" aria-label="章节出处">{chapters.map(c => <a key={c.slug} href={c.href}>{world.work.format !== 'film' && `${c.label} · `}{c.title}</a>)}</nav>
    </details>}
    {!!answer.followUps.length && <div className="wc-follow"><small>继续问</small>
      <button type="button" disabled={busy} onClick={() => ask(answer.followUps[0])}>{answer.followUps[0]}<Icon name="forward" size={14}/></button>
    </div>}
  </div>
}

export function WorkPage(world: WorldOverview) {
  return <WorkChat key={`${world.work.slug}:${world.work.revision}`} world={world} guide={getStoryGuide(world)} />
}

function WorkChat({ world, guide }: { world: WorldOverview; guide: StoryGuide }) {
  const [turns, setTurns] = useState<StoryTurn[]>([])
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const request = useRef<AbortController | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const thread = useRef<HTMLDivElement>(null)
  const latest = useRef<HTMLElement>(null)
  const last = turns.at(-1)
  const busy = !!last && !last.answer && !last.error
  const context = turns.reduce<StoryAnswer['context'] | undefined>((previous, turn) => turn.answer?.context ?? previous, undefined)
  const setting = world.reader_intro?.setting || world.world_setting
  useEffect(() => {
    function followSettingLink() {
      if (location.hash !== '#world-setting' || !setting) return
      setSheet('故事背景')
      if (!dialog.current?.open) dialog.current?.showModal()
    }
    followSettingLink()
    window.addEventListener('hashchange', followSettingLink)
    return () => window.removeEventListener('hashchange', followSettingLink)
  }, [setting])
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    const el = thread.current, turn = latest.current
    if (el && turn) el.scrollTop += turn.getBoundingClientRect().top - el.getBoundingClientRect().top - 16
  }, [last])

  function ask(input: string) {
    const question = input.trim()
    if (!question || request.current) return false
    const controller = new AbortController()
    request.current = controller
    const history = [...turns, { question }]
    setTurns(history)
    void (async () => {
      try {
        const answer = await publishedStoryTransport.send(world, history, controller.signal)
        if (!controller.signal.aborted) setTurns([...turns, { question, answer }])
      } catch {
        if (!controller.signal.aborted) setTurns([...turns, { question, error: '回复载入失败。' }])
      } finally {
        if (request.current === controller) request.current = null
      }
    })()
    return true
  }
  function toStory() {
    dialog.current?.close()
    thread.current?.focus()
    thread.current?.scrollTo({ top: 0 })
  }
  const primary = guide.opening.question
  const more = guide.groups.map(group => ({ ...group, questions: group.questions.filter(q => q !== primary) })).filter(group => group.questions.length)
  const info = <WorkInfo world={world} toStory={toStory}/>
  const clues = <StoryClues world={world} context={context} openingCharacters={guide.opening.characterSlugs}/>
  return <div className="work-chat-shell"><Layout active="works"><div className="wc-layout">
    <aside className="wc-side" aria-label="作品信息">{info}</aside>
    <section className="wc-center" aria-label="作品故事">
      <header className="wc-head"><div><h1>{world.work.title}</h1><small>{world.work.edition_label}</small></div><span className="wc-scope">{scopeOf(world)}</span>
        <nav className="wc-tools" aria-label="查看作品资料">{(['作品信息', '故事线索'] as const).map((label,i) => <button key={label} type="button" aria-haspopup="dialog" onClick={() => { setSheet(label); dialog.current?.showModal() }}><Icon name={i ? 'compass' : 'book'} size={14}/>{label}</button>)}</nav>
      </header>
      <div className="wc-thread" ref={thread} tabIndex={0} aria-label="故事对话记录" role="region">
        <div className="wc-welcome">
          <h2>{guide.opening.title}</h2>
          <p>{guide.opening.text}</p>
          {primary && <button className="wc-first-question" type="button" disabled={busy} onClick={() => ask(primary)}>
            {primary}<Icon name="forward" size={16}/>
          </button>}
          {!!more.length && <details className="wc-more"><summary>更多问题</summary>
            {more.map(group => <section key={group.title}><SectionHeader>{group.title}</SectionHeader>
              <div className="wc-questions">{group.questions.map(q =>
                <button type="button" key={q} disabled={busy} onClick={() => ask(q)}>{q}<Icon name="forward" size={14}/></button>)}
              </div>
            </section>)}
          </details>}
        </div>
        {turns.map((turn,i) => <article className="wc-turn" key={i} ref={i === turns.length-1 ? latest : undefined}>
          <p className="wc-user" aria-label="你的问题">{turn.question}</p>
          {turn.answer ? <Answer world={world} answer={turn.answer} busy={busy} ask={ask}/> : turn.error ? <div role="alert">{turn.error} <button onClick={() => ask(turn.question)} disabled={busy}>重试</button></div> : <p className="wc-pending">正在载入回复…</p>}
        </article>)}
      </div>
      <span role="status" className="wc-sr">{busy ? '正在载入回复…' : last?.answer ? `已回复：${last.answer.title}` : ''}</span>
      {primary && <Composer title={world.work.title} replyLabel={guide.replyLabel} busy={busy} send={ask}/>}
    </section>
    <aside className="wc-side wc-right" aria-label="故事线索">{clues}</aside>
    <dialog className="wc-sheet" ref={dialog} aria-label={sheet ?? undefined} onClose={() => setSheet(null)} onClick={e => { if (e.target === dialog.current) dialog.current.close() }}>
      <div className="wc-sheet-inner"><div className="wc-sheet-head"><b>{sheet}</b><button type="button" onClick={() => dialog.current?.close()}>关闭</button></div>
        {sheet === '作品信息' && info}
        {sheet === '故事线索' && clues}
        {sheet === '故事背景' && <p id="world-setting">{setting}</p>}
      </div>
    </dialog>
  </div></Layout></div>
}
