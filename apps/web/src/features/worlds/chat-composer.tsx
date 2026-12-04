import { useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { Icon } from '../post/icons'
import './chat-composer.css'

export const questionLimit = 600

export type ComposerControls = {
  draft: string
  setDraft: (value: string) => void
  mode: 'ready' | 'unavailable' | 'sending' | 'running' | 'retry'
  busy: boolean
  error: string
  retrySend: () => void
  edit: () => void
  reconnect: () => void
  stop: () => void
}

export function submitOnEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
  event.preventDefault()
  if (!event.repeat) event.currentTarget.form?.requestSubmit()
}

export function ChatProgress({ children }: { children: ReactNode }) {
  return <p className="chat-progress" role="status"><Icon name="book" size={16}/>{children}</p>
}

export function ChatComposer({ controls, send, label, placeholder, children, ref }: {
  controls: ComposerControls
  send: (value: string) => void
  label: string
  placeholder: string
  children?: ReactNode
  ref?: Ref<HTMLFormElement>
}) {
  const { draft, setDraft, mode, busy, error, retrySend, edit, reconnect, stop } = controls
  const input = useRef<HTMLTextAreaElement>(null)
  const canSend = mode === 'ready' && !busy && !!draft.trim() && draft.length <= questionLimit
  return <form ref={ref} className="chat-composer" onSubmit={event => {
    event.preventDefault()
    if (canSend) send(draft.trim())
  }}>
    {error && <div className="chat-notice" role="status">{error} {mode === 'retry' ? <>
      <button type="button" onClick={retrySend}>重新发送</button>
      <button type="button" onClick={() => { edit(); input.current?.focus() }}>继续编辑</button>
    </> : <button type="button" disabled={busy} onClick={reconnect}>重试</button>}</div>}
    <div className="chat-inputbox">
      <textarea ref={input} aria-label={label} placeholder={placeholder} rows={1} maxLength={questionLimit}
        value={mode === 'sending' ? '' : draft} readOnly={mode === 'sending' || mode === 'retry'}
        onChange={event => setDraft(event.target.value)} onKeyDown={submitOnEnter}/>
      <div className="chat-compose-foot">{children}
        {mode === 'running' ? <button className="chat-send" type="button" aria-label="停止回答" disabled={busy} onClick={stop}><span className="chat-stop"/></button>
          : <button className="chat-send" type="submit" aria-label="发送问题" disabled={!canSend}><Icon name="arrow" size={19}/></button>}
      </div>
    </div>
  </form>
}
