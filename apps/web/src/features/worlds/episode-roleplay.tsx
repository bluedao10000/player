import { TrialNotice } from '../reader/trial'
import { recordLanding } from '../analytics/pack'
import { landingPack } from './landing-pack'
import { pendingEpisode, clearOpening } from './episode-watch-entry'
import { SceneStage, scenePortrait, savedScene, saveScene, usePendingReply } from './scene-stage'
import { sceneCopy } from './scene-copy'
import { focusComposerTextarea, keptDraftNotice, selectSuggestionDraft } from './suggestion-draft'
import { siteOrigin } from '../../site'
import { AnswerShare, priorQuotes, shareExcerpt } from './answer-share'
import { CommunityLink } from '../post/community'
import { Speaker } from './conversation'
import { isMood, type Mood } from './roleplay-mood'
import { explorationSessionId } from '@anime/shared/exploration'
import type { WorldOverview } from '@anime/shared/knowledge'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { submitOnEnter } from './chat-composer'
import { readRoleplayWorkContext, type RoleplayWorkContext } from './episode-roleplay-context'
import { episodeRoleplayHref, roleplayChapterHref, roleplaySlug, sharedRoleplayHref, type EpisodeRoleplayTarget } from './episode-roleplay-links'
import { cachedGuestId, ensureGuestSession, isGuestTrialError, isCreditError, ReaderRequestError, refresh, request, useAccount } from '../reader/account'
import { ChatCompanion } from './companion/ChatCompanion'
import { CompanionConversationTracker } from './companion/controller'
import { matchCompanionTurn } from './companion/turn-adapter'
import './episode-roleplay.css'

type Action = 'speak' | 'reroll'

type Entry = {
  id: string; character?: string; characterName: string; readerIdentity?: string; label: string; prompt: string; opening?: string
  readerStarters?: string[]
  moodPortraits?: Partial<Record<Mood, string>>
}
type Prediction = { title: string }
type Commentary = {
  text: string
  kind?: 'hype' | 'heartbreak'
  hook?: string
  setup?: string
  payoff?: string
  question?: string
  sceneId?: string
}
type Guess = { revision: number; predictionIndex: number; note?: string }
type Outcome = 'confirmed' | 'refuted' | 'open'
type Reveal = {
  sourceChapter: string; sourceRevision: number; predictionIndex: number; title: string
  myNote?: string; outcome: Outcome; reason: string
}
type Followup = { chapter: string; revision: number; predictionIndex: number; outcome: Outcome; reason: string; prediction?: Prediction }
type Editorial = { commentary?: Commentary[]; predictions?: Prediction[]; followups?: Followup[] }
type Status = { preview?: Entry; title?: string; workTitle?: string; episode: number; status: 'scheduled' | 'aired'; revision?: number }
type Summary = { id: string; scene: string; resumable?: boolean }
type Episode = Status & { watched: boolean; entries?: Entry[]; editorial?: Editorial; sessions?: Summary[] }
type TrustStage = 'guarded' | 'wavering' | 'open'
type Turn = { id: string; text?: string; answer?: string; mode: string; mood?: Mood; cue?: string; stage?: TrustStage; rerollId?: string }
type Session = { id: string; scene?: string; revision?: number; state: { mode: string; turns: Turn[] }; entry?: Entry; opening?: string; rerollAvailable?: boolean; revisionChanged: boolean }

const copy = {
  enterAs: '找{name}聊聊', hype: '燃点', heartbreak: '意难平',
  guess: '押下集走向', guessNote: '留一句话（可选）', saveGuess: '就押这个', guessSaved: '已记下你的猜想',
  myReveal: '上集我的猜想', personalError: '暂时无法读取你的猜想。', saveError: '暂时无法保存猜想，请重试。',
  guessClosed: '下集已经播出，猜想已截止。', unavailable: '这集角色场景暂未开放。',
  heading: '分集角色对话', episode: '第 {n} 集', scheduled: '待播出',
  confirm: '看完了，开始聊', login: '登录后开始', loginContinue: '登录继续聊', identity: '这次，你是 {name}',
  workPage: '查看作品', episodeScenes: '选择本集场景', backEpisode: '返回本集', back: '返回', backPrevious: '返回上一页', retry: '重试',
  confirmAgain: '本集对话已更新，请确认当前版本。', earlierEpisodes: '此前各集',
  newChat: '开始新对话', roleHeading: '角色对话', readEarlier: '聊这集',
  self: '这次就做你自己', resumeSession: '接着上次聊', previousChats: '我的对话', chooseScene: '换一幕聊聊',
  predictions: '你猜下集会怎样？', comments: '这一集最想聊的一幕', followups: '上集猜测回看',
  confirmed: '还真是这样！', refuted: '这回猜错了', open: '这集还没揭晓',
  roleMode: '角色演绎', speakTo: '想对{name}说什么？', ended: '这段聊到这里啦。',
  revised: '这一幕更新了，重新选一幕聊吧。', reader: '你',
  send: '发送', busy: '…', error: '刚才没发出去，再试一次？', credit: '本期可用积分不足。',
  quota: '今天的对话次数已用完。', conflict: '上一句还没回，等一下再发吧。',
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function stringFields(value: unknown, ...fields: string[]) {
  return record(value) && fields.every(field => typeof value[field] === 'string')
}
function validList<T>(value: unknown, parse: (item: unknown) => item is T) {
  return Array.isArray(value) && value.every(parse)
}
function entry(value: unknown): value is Entry {
  return record(value) && stringFields(value, 'id', 'characterName', 'label', 'prompt') &&
    (value.character === undefined || roleplaySlug(value.character)) &&
    (value.opening === undefined || typeof value.opening === 'string') &&
    (value.readerStarters === undefined || (Array.isArray(value.readerStarters) && value.readerStarters.every(item => typeof item === 'string'))) &&
    (value.moodPortraits === undefined || (record(value.moodPortraits) &&
      Object.entries(value.moodPortraits).every(([key, path]) => isMood(key) && typeof path === 'string'))) &&
    (value.readerIdentity === undefined || typeof value.readerIdentity === 'string')
}
function prediction(value: unknown): value is Prediction {
  return stringFields(value, 'title')
}
function commentary(value: unknown): value is Commentary {
  return record(value) && typeof value.text === 'string' &&
    (value.kind === undefined || value.kind === 'hype' || value.kind === 'heartbreak') &&
    ['hook', 'setup', 'payoff', 'question', 'sceneId'].every(key => value[key] === undefined || typeof value[key] === 'string')
}
function guess(value: unknown): value is Guess {
  return record(value) && typeof value.revision === 'number' && Number.isSafeInteger(value.revision) && value.revision > 0 &&
    typeof value.predictionIndex === 'number' && Number.isSafeInteger(value.predictionIndex) && value.predictionIndex >= 0 &&
    (value.note === undefined || typeof value.note === 'string')
}
function guessResponse(value: unknown): value is { guess: Guess | null; closed?: boolean } {
  return record(value) && (value.guess === null || guess(value.guess)) && (value.closed === undefined || typeof value.closed === 'boolean')
}
function outcome(value: unknown): value is Outcome {
  return value === 'confirmed' || value === 'refuted' || value === 'open'
}
function reveal(value: unknown): value is Reveal {
  return record(value) && stringFields(value, 'sourceChapter', 'title', 'reason') &&
    Number.isSafeInteger(value.sourceRevision) && Number.isSafeInteger(value.predictionIndex) &&
    outcome(value.outcome) && (value.myNote === undefined || typeof value.myNote === 'string')
}
function revealResponse(value: unknown): value is { items: Reveal[] } {
  return record(value) && validList(value.items, reveal)
}
function followup(value: unknown): value is Followup {
  return record(value) && stringFields(value, 'chapter', 'reason') &&
    typeof value.revision === 'number' && typeof value.predictionIndex === 'number' &&
    outcome(value.outcome) &&
    (value.prediction === undefined || prediction(value.prediction))
}
function editorial(value: unknown): value is Editorial {
  return record(value) && (value.commentary === undefined || validList(value.commentary, commentary)) &&
    (value.predictions === undefined || validList(value.predictions, prediction)) &&
    (value.followups === undefined || validList(value.followups, followup))
}
function summary(value: unknown): value is Summary {
  return record(value) && stringFields(value, 'id', 'scene') && (value.resumable === undefined || typeof value.resumable === 'boolean')
}
function validRevision(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}
function status(value: unknown): value is Status {
  return record(value) && typeof value.episode === 'number' && Number.isSafeInteger(value.episode) && value.episode > 0 &&
    (value.status === 'scheduled' || value.status === 'aired') && (value.revision === undefined || validRevision(value.revision)) &&
    (value.title === undefined || typeof value.title === 'string') &&
    (value.workTitle === undefined || typeof value.workTitle === 'string') &&
    (value.preview === undefined || entry(value.preview))
}
function episode(value: unknown): value is Episode {
  if (!record(value)) return false
  const { watched, entries, sessions, editorial: notes } = value
  return typeof watched === 'boolean' && status(value) &&
    (entries === undefined || validList(entries, entry)) &&
    (sessions === undefined || validList(sessions, summary)) &&
    (notes === undefined || editorial(notes))
}
function turn(value: unknown): value is Turn {
  return record(value) && typeof value.id === 'string' && typeof value.mode === 'string' &&
    (value.text === undefined || typeof value.text === 'string') &&
    (value.answer === undefined || typeof value.answer === 'string') &&
    (value.mood === undefined || isMood(value.mood)) &&
    (value.cue === undefined || typeof value.cue === 'string') &&
    (value.stage === undefined || value.stage === 'guarded' || value.stage === 'wavering' || value.stage === 'open') &&
    (value.rerollId === undefined || typeof value.rerollId === 'string')
}
export function roleplaySession(value: unknown): value is Session {
  return record(value) && typeof value.id === 'string' && typeof value.revisionChanged === 'boolean' &&
    (value.scene === undefined || roleplaySlug(value.scene)) && (value.revision === undefined || validRevision(value.revision)) &&
    record(value.state) && typeof value.state.mode === 'string' && validList(value.state.turns, turn) &&
    (value.entry === undefined || entry(value.entry)) && (value.opening === undefined || typeof value.opening === 'string') &&
    (value.rerollAvailable === undefined || typeof value.rerollAvailable === 'boolean')
}

async function read<T>(path: string, parse: (value: unknown) => value is T, options?: {
  body?: object; reader?: string; signal?: AbortSignal
}): Promise<T> {
  const value: unknown = await request(path, options?.body, options?.reader, false, options?.signal)
  if (!parse(value)) throw new ReaderRequestError('', 502, 'invalid_response')
  return value
}

function Predictions({ items }: { items: Prediction[] }) {
  return <ul>{items.map((item, index) => (
    <li key={index}><strong>{item.title}</strong></li>
  ))}</ul>
}

function EditorialNotes({ notes, entries, sessions, busy, onEnter, onResume, reader, revision, path, login }: {
  notes: Editorial; entries: Entry[]; busy: boolean
  sessions: { id: string; scene: string }[]
  onEnter: (scene: Entry) => void; onResume: (id: string) => void
  reader?: string; revision?: number; path: string; login: string
}) {
  return <div className="episode-roleplay-notes">
    {notes.commentary?.length ? <section>
      <h3 className="episode-roleplay-sr">{copy.comments}</h3>
      {notes.commentary.map((item, index) => {
        const target = entries.find(entry => entry.id === item.sceneId)
        const previous = target && sessions.find(item => item.scene === target.id)
        const lines = [...new Set([item.setup, item.payoff, item.text].filter(line => line && line !== item.hook))]
        return <article key={index} className="episode-roleplay-comment">
          {item.kind && <small>{copy[item.kind]}</small>}
          {item.hook && <h4>{item.hook}</h4>}
          {lines.map(line => <p key={line}>{line}</p>)}
          {item.question && <p className="episode-roleplay-question">{item.question}</p>}
          {target && <div className="episode-roleplay-actions">
            <button type="button" className="ui-btn episode-roleplay-enter" disabled={busy}
              onClick={() => onEnter(target)}>{copy.enterAs.replace('{name}', target.characterName)}</button>
            {previous && <button type="button" className="ui-btn" disabled={busy} onClick={() => onResume(previous.id)}>{copy.resumeSession}</button>}
          </div>}
        </article>
      })}
    </section> : null}
    {notes.predictions?.length ? <section>
      <h3>{copy.predictions}</h3>
      {reader && revision
        ? <EpisodeGuess key={revision} path={path} reader={reader} revision={revision} predictions={notes.predictions} />
        : <><Predictions items={notes.predictions}/>{!reader && <a href={login}>登录押宝</a>}</>}
    </section> : null}
    {notes.followups?.length ? <section>
      <h3>{copy.followups}</h3>
      {notes.followups.map(item => <div key={`${item.chapter}/${item.revision}/${item.predictionIndex}`}>
        <strong>{copy[item.outcome]}</strong> {item.prediction?.title}
        <p>{item.reason}</p>
      </div>)}
    </section> : null}
  </div>
}

function EpisodeGuess({ path, reader, revision, predictions }: {
  path: string; reader: string; revision: number; predictions: Prediction[]
}) {
  const [loaded, setLoaded] = useState(false)
  const [closed, setClosed] = useState(false)
  const [index, setIndex] = useState<number>()
  const [note, setNote] = useState('')
  const [saved, setSaved] = useState<Guess>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void read(path + '/guess', guessResponse, { reader, signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return
      setClosed(Boolean(result.closed))
      if (result.guess?.revision === revision && predictions[result.guess.predictionIndex]) {
        setSaved(result.guess)
        setIndex(result.guess.predictionIndex)
        setNote(result.guess.note ?? '')
      }
      setLoaded(true)
    }).catch(() => { if (!controller.signal.aborted) setError('load') })
    return () => controller.abort()
  }, [path, reader, revision, predictions, loadAttempt])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (index === undefined || saving || closed) return
    setSaving(true)
    setError('')
    try {
      const result = await read(path + '/guess', guessResponse, { reader, body: {
        revision, predictionIndex: index, note: note.trim() || undefined,
      } })
      if (!result.guess || result.guess.revision !== revision || result.guess.predictionIndex !== index) throw new Error()
      setSaved(result.guess)
      setNote(result.guess.note ?? '')
      setClosed(Boolean(result.closed))
    } catch (failure) {
      if (failure instanceof ReaderRequestError && failure.code === 'guess_closed') setClosed(true)
      else setError('save')
    } finally {
      setSaving(false)
    }
  }

  const unchanged = saved && saved.predictionIndex === index && (saved.note ?? '') === note.trim()
  return <>
    {closed && <p>{copy.guessClosed}</p>}
    {closed && saved && <p><strong>{predictions[saved.predictionIndex]?.title}</strong>{saved.note && <><br />{saved.note}</>}</p>}
    {(!loaded || closed) && <Predictions items={predictions} />}
    {loaded && !closed && <form onSubmit={save} className="episode-roleplay-guess">
      <fieldset disabled={saving}>
        <legend className="episode-roleplay-sr">{copy.guess}</legend>
        {predictions.map((item, predictionIndex) => <div className="episode-roleplay-guess-option" key={predictionIndex}>
          <label>
            <input type="radio" name="prediction" checked={index === predictionIndex}
              onChange={() => setIndex(predictionIndex)} /> {item.title}
          </label>
        </div>)}
        <label className="episode-roleplay-note">{copy.guessNote}<input type="text" maxLength={300} value={note} onChange={event => setNote(event.target.value)} /></label>
        <button className="ui-btn episode-roleplay-enter" disabled={index === undefined || Boolean(unchanged)}>{copy.saveGuess}</button>
      </fieldset>
    </form>}
    {unchanged && <p role="status">{copy.guessSaved}</p>}
    {error === 'load' && <p role="status">{copy.personalError} <button className="ui-btn" type="button" onClick={() => {
      setError('')
      setLoadAttempt(attempt => attempt + 1)
    }}>{copy.retry}</button></p>}
    {error === 'save' && <p role="status">{copy.saveError}</p>}
  </>
}

function EpisodeReveal({ path, reader }: { path: string; reader: string }) {
  const [items, setItems] = useState<Reveal[]>()
  const [error, setError] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void read(path + '/reveal', revealResponse, { reader, signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setItems(result.items)
    }).catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [path, reader, loadAttempt])

  if (error) return <p role="status">{copy.personalError} <button className="ui-btn" type="button" onClick={() => {
    setError(false)
    setLoadAttempt(attempt => attempt + 1)
  }}>{copy.retry}</button></p>
  if (!items?.length) return null
  return <section className="episode-roleplay-reveal">
    <h3>{copy.myReveal}</h3>
    {items.map(item => <article key={`${item.sourceChapter}/${item.sourceRevision}/${item.predictionIndex}`}>
      <h4>{item.title}</h4>
      {item.myNote && <blockquote>{item.myNote}</blockquote>}
      <strong>{copy[item.outcome]}</strong>
      <p>{item.reason}</p>
    </article>)}
  </section>
}

export type RoleplayCatalog = { chapter: string; available: boolean; names: string[] }
type ChatPlacement = {
  world: WorldOverview
  switcher: ReactNode
  dock: HTMLDivElement | null
  active?: boolean
  character?: string
  onCatalog: (catalog: RoleplayCatalog) => void
  chapter: string
}

export function roleplayEntries(entries: Entry[] = [], character?: string) {
  return character ? entries.filter(item => item.characterName === character) : entries
}

function milestones(turns: Turn[]) {
  const labels = new Map<Turn, string>()
  const rank = { guarded: 1, wavering: 2, open: 3 }
  let highest = 0
  for (const turn of turns) {
    if (!turn.answer || !turn.stage || rank[turn.stage] <= highest) continue
    if (highest) labels.set(turn, turn.stage === 'open' ? '卸下心防' : '态度松动')
    highest = rank[turn.stage]
  }
  return labels
}

type SceneChatCompanionProps = {
  tracker: CompanionConversationTracker
  conversationId: string
  skipEntrance: boolean
  eventTick: number
  ready: boolean
  fallbackCast?: WorldOverview['characters']
}

function latestSpeechTurn(turns: readonly Turn[]) {
  for (let i = turns.length - 1; i >= 0; i--) {
    const item = turns[i]
    if (item.mode === 'acting' && item.text?.trim() && item.answer?.trim()) return item
  }
  return undefined
}

function isSilenceReply(answer?: string) {
  return !answer || !answer.replace(/[\s….。—-]/g, '')
}

type SuggestionsResponse = {
  turnId: string
  rerollId?: string
  suggestions: string[]
}

function suggestionsResponse(value: unknown): value is SuggestionsResponse {
  return record(value) && typeof value.turnId === 'string' &&
    (value.rerollId === undefined || typeof value.rerollId === 'string') &&
    Array.isArray(value.suggestions) && value.suggestions.every(item => typeof item === 'string')
}

function dynamicNextSuggestionsEnabled() {
  const envFlag = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_DYNAMIC_SUGGESTIONS_ENABLED
  if (envFlag === 'false' || envFlag === '0') return false
  if (typeof window !== 'undefined' && (window as { __FOLIO_DISABLE_NEXT_SUGGESTIONS__?: boolean }).__FOLIO_DISABLE_NEXT_SUGGESTIONS__) {
    return false
  }
  return true
}

export function SceneChat({ work, chapter, reply, storage, card, current, scene, preview, invitationPrompt, readerId, busy, onBack, onTurn, placement, draftText, notice, onDraftChange, shareHref, backLabel, backHref, previous, companion }: {
  work: string; chapter: string; reply: ReturnType<typeof usePendingReply>; storage: string
  draftText?: string
  preview?: boolean
  invitationPrompt?: string
  readerId?: string
  onDraftChange: (text: string) => void
  notice?: ReactNode
  card?: { work: string; chapter: string }
  shareHref?: string
  backLabel?: string
  backHref?: string
  previous?: ReactNode
  placement?: ChatPlacement
  current?: Session
  scene: Entry
  busy: boolean
  onBack: () => void
  onTurn: (action: Action, text?: string) => Promise<boolean>
  companion?: SceneChatCompanionProps
}) {
  const turns = current?.state.turns ?? []
  const promotions = milestones(turns)
  const currentMode = current?.state.mode ?? 'acting'
  const [saved] = useState(() => savedScene(storage).slice(0, 1500))
  const [companionActive, setCompanionActive] = useState(false)
  const text = draftText ?? (saved || (!current ? invitationPrompt : '') || '')
  const opening = current?.opening ?? scene.opening
  const name = scene.characterName
  const speakTo = copy.speakTo.replace('{name}', name)
  const canSpeak = currentMode !== 'ended' && !current?.revisionChanged
  const formRef = useRef<HTMLFormElement>(null)
  const nextTurn = latestSpeechTurn(turns)
  const nextKey = current?.id && nextTurn
    ? `${current.id}|${current.revision ?? ''}|${scene.id}|${nextTurn.id}|${nextTurn.rerollId ?? ''}`
    : ''
  const nextTurnQuiet = isSilenceReply(nextTurn?.answer)
  const canShowNextTrigger = dynamicNextSuggestionsEnabled() && canSpeak && Boolean(nextKey) && !nextTurnQuiet && !reply.message
  const suggestCacheRef = useRef(new Map<string, string[]>())
  const suggestAbortRef = useRef<AbortController | null>(null)
  const activeKeyRef = useRef(nextKey)
  activeKeyRef.current = nextKey
  const [nextPanel, setNextPanel] = useState<{
    key: string
    items: string[]
    visibleCount: number
    loading: boolean
    highlight: boolean
    keptDraft: boolean
  }>({ key: '', items: [], visibleCount: 0, loading: false, highlight: false, keptDraft: false })

  useEffect(() => {
    suggestAbortRef.current?.abort()
    suggestAbortRef.current = null
    setNextPanel({ key: nextKey, items: [], visibleCount: 0, loading: false, highlight: false, keptDraft: false })
  }, [nextKey, canSpeak, current?.revisionChanged])

  useEffect(() => () => { suggestAbortRef.current?.abort() }, [])

  useEffect(() => {
    if (!text.trim()) {
      setNextPanel(prev => prev.keptDraft ? { ...prev, keptDraft: false } : prev)
    }
  }, [text])

  async function requestNextSuggestions() {
    if (!canShowNextTrigger || !current?.id || !nextTurn || busy) return
    const key = nextKey
    const cached = suggestCacheRef.current.get(key)
    if (cached !== undefined) {
      setNextPanel(prev => ({
        key,
        items: cached,
        visibleCount: prev.key === key && prev.visibleCount >= cached.length ? 0 : cached.length,
        loading: false,
        highlight: false,
        keptDraft: false,
      }))
      return
    }
    if (nextPanel.loading && nextPanel.key === key) return
    suggestAbortRef.current?.abort()
    const controller = new AbortController()
    suggestAbortRef.current = controller
    const capturedTurnId = nextTurn.id
    const capturedRerollId = nextTurn.rerollId ?? ''
    setNextPanel({ key, items: [], visibleCount: 0, loading: true, highlight: false, keptDraft: false })
    try {
      const suggestionsPath = 'roleplay/' + encodeURIComponent(work) + '/' + encodeURIComponent(chapter) +
        '/sessions/' + encodeURIComponent(current.id) + '/suggestions'
      const result = await read(suggestionsPath, suggestionsResponse, {
        reader: readerId,
        signal: controller.signal,
        body: {
          turnId: capturedTurnId,
          ...(capturedRerollId ? { rerollId: capturedRerollId } : {}),
          locale: 'zh-CN',
        },
      })
      if (controller.signal.aborted || activeKeyRef.current !== key) return
      if (result.turnId !== capturedTurnId || (result.rerollId ?? '') !== capturedRerollId) return
      const clean = result.suggestions.map(item => item.trim()).filter(Boolean).slice(0, 2)
      suggestCacheRef.current.set(key, clean)
      setNextPanel({ key, items: clean, visibleCount: clean.length, loading: false, highlight: false, keptDraft: false })
    } catch {
      if (controller.signal.aborted || activeKeyRef.current !== key) return
      setNextPanel({ key, items: [], visibleCount: 0, loading: false, highlight: false, keptDraft: false })
    } finally {
      if (suggestAbortRef.current === controller) suggestAbortRef.current = null
    }
  }

  function handleCompanionTap() {
    if (!canShowNextTrigger) return
    const cached = suggestCacheRef.current.get(nextKey)
    if (cached !== undefined) {
      if (cached.length === 0) return
      setNextPanel(prev => ({
        key: nextKey,
        items: cached,
        visibleCount: prev.key === nextKey && prev.visibleCount > 0 ? Math.min(cached.length, prev.visibleCount) : 1,
        loading: false,
        highlight: false,
        keptDraft: false,
      }))
      return
    }
    // Never trigger network inference on a plain companion tap: only gently reveal/highlight the trigger.
    setNextPanel(prev => ({
      ...prev,
      key: nextKey,
      highlight: true,
    }))
  }

  function applyNextChip(option: string) {
    const visible = nextPanel.key === nextKey ? nextPanel.items.slice(0, nextPanel.visibleCount) : []
    const result = selectSuggestionDraft(text, option, visible)
    if (result.keptExisting) {
      setNextPanel(prev => ({ ...prev, keptDraft: true }))
      requestAnimationFrame(() => focusComposerTextarea(formRef.current))
      return
    }
    setNextPanel(prev => ({ ...prev, keptDraft: false }))
    const next = result.nextDraft.slice(0, 1500)
    onDraftChange(next)
    requestAnimationFrame(() => focusComposerTextarea(formRef.current, 'textarea', next))
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!text.trim() || busy) return
    suggestAbortRef.current?.abort()
    void onTurn('speak', text.trim())
  }
  const activeNextItems = nextPanel.key === nextKey ? nextPanel.items.slice(0, nextPanel.visibleCount) : []
  const renderComposer = (companionNode: ReactNode) => <form ref={formRef} className="scene-compose" onSubmit={submit}>
    {notice}
    {companionNode}
    {canShowNextTrigger && activeNextItems.length > 0 && (
      <div className="scene-next-tray" role="group" aria-label={sceneCopy.nextLabel}>
        <small className="scene-next-label">{sceneCopy.nextLabel}</small>
        <div className="scene-next-chips">
          {activeNextItems.map(option => (
            <button
              key={option}
              type="button"
              className="scene-next-chip"
              disabled={busy}
              aria-pressed={text.trim() === option}
              onClick={() => applyNextChip(option)}
            >
              {option}
            </button>
          ))}
        </div>
        {nextPanel.keptDraft && text.trim() && (
          <small className="scene-next-kept" role="status">{keptDraftNotice}</small>
        )}
      </div>
    )}
    <div className={placement ? 'wc-fan-input' : 'conversation-input'}>
      <label>
        <textarea rows={2} aria-label={speakTo} placeholder={speakTo}
          onKeyDown={submitOnEnter} value={reply.message ? '' : text} maxLength={1500}
          onChange={event => onDraftChange(event.target.value)} disabled={busy}/>
      </label>
      <div className="episode-roleplay-actions">
        {canShowNextTrigger && (
          <button
            type="button"
            className="scene-next-trigger"
            data-highlight={nextPanel.key === nextKey && nextPanel.highlight ? '1' : undefined}
            aria-expanded={activeNextItems.length > 0}
            disabled={busy || (nextPanel.loading && nextPanel.key === nextKey)}
            onClick={() => void requestNextSuggestions()}
          >
            {nextPanel.loading && nextPanel.key === nextKey ? sceneCopy.nextLoading : sceneCopy.nextTrigger}
          </button>
        )}
        {placement?.switcher}
        <button className="ui-btn episode-roleplay-enter" aria-label={copy.send} disabled={busy || !text.trim()}>↑</button>
      </div>
    </div>
  </form>
  return <SceneStage preview={preview} work={work} chapter={chapter} storage={storage} embedded={placement?.world}
    character={scene.character} label={scene.label} name={name} opening={opening || ''} prompt={scene.prompt}
    readerStarters={scene.readerStarters} invitationPrompt={turns.length === 0 ? invitationPrompt : undefined}
    share={current?.revisionChanged ? undefined : shareHref}
    identity={scene.readerIdentity ? copy.identity.replace('{name}', scene.readerIdentity) : copy.self}
    draft={text} busy={busy} pending={reply} onDraft={onDraftChange} canSpeak={canSpeak} started={turns.length > 0}
    companionActive={companionActive}
    header={<>{backHref ? <a href={backHref}>{backLabel}</a> :
      <button type="button" disabled={busy} onClick={onBack}>{backLabel ?? copy.chooseScene}</button>}{previous}</>}>
    {(portrait, stage) => {
      const companionVisible = Boolean(companion?.ready) && (placement
        ? Boolean(placement.active ?? placement.dock)
        : Boolean(stage?.roleVisible ?? true))
      const companionCast = placement?.world.characters ?? stage?.cast ?? companion?.fallbackCast
      const companionNode = companion && canSpeak && !current?.revisionChanged
        ? <ChatCompanion
            work={work}
            sceneCharacter={scene.character}
            cast={companionCast}
            visible={companionVisible}
            readingHistory={Boolean(stage?.readingHistory)}
            keyboardOpen={Boolean(stage?.keyboardOpen)}
            conversationId={companion.conversationId}
            skipEntrance={companion.skipEntrance}
            tracker={companion.tracker}
            eventTick={companion.eventTick}
            onStageActiveChange={setCompanionActive}
            onTap={handleCompanionTap}
          />
        : null
      const composer = renderComposer(companionNode)
      return <>
      <div className="episode-roleplay-turns" role="log" aria-live="polite">
        {turns.filter(item => item.text || item.answer).map(item => <div key={item.id}>
          {item.text && <p className="conversation-reader" aria-label={copy.reader}>{item.text}</p>}
          {item.answer && <>
            {promotions.has(item) && <div className="scene-milestone">✦ {promotions.get(item)}</div>}
            <Speaker character={{ name, portrait, moodPortraits: scene.moodPortraits }} mood={item.mood} mode={copy.roleMode}/>
            {item.cue?.trim() && <p className="scene-cue">{item.cue.trim()}</p>}
            <p className="wc-roleplay-text">{item.answer}</p>
            {current?.rerollAvailable && canSpeak && item === turns.at(-1) &&
              <button type="button" className="scene-reroll" disabled={busy} onClick={() => void onTurn('reroll')}>换个回答</button>}
            {card && shareHref && item.mode === 'acting' && !current?.revisionChanged &&
              <AnswerShare key={item.answer} {...card} earlier={() => priorQuotes(turns, item)} speaker={name} question={item.text} cue={item.cue} mood={item.mood} excerpt={shareExcerpt(item.answer)}
                sharePath={shareHref.slice(siteOrigin.length)}/>}
          </>}
        </div>)}
      </div>
      {current?.revisionChanged ? <p role="status">{copy.revised}</p> : <>
        {canSpeak ? (placement?.dock ? createPortal(composer, placement.dock) : composer) : <p role="status">{copy.ended}</p>}
      </>}
    </>
    }}
  </SceneStage>
}

function failure(error: unknown) {
  if (!(error instanceof ReaderRequestError)) return copy.error
  if (error.code === 'reroll_unavailable') return '这条回复不能再换了。'
  if (error.code === 'reroll_same_reply') return '这次回复没变，再试一次？'
  if (isCreditError(error)) return copy.credit
  if (error.status === 429) return copy.quota
  if (error.code === 'turn_in_progress') return copy.conflict
  if (error.code === 'revision_changed' || error.status === 404) return copy.revised
  return copy.error
}

type Invitation = { title: string; scene: string; character?: string; prompt: string; cast: WorldOverview['characters'] }
type Draft = { id: string; text: string; requestId?: string; optionalLogin?: boolean }
type Problem = 'resume' | 'invalid' | 'stale' | 'unavailable' | 'network' | 'restore'
const wholeEpisode: EpisodeRoleplayTarget = { kind: 'episode' }

function entriesForTarget(entries: Entry[], target: EpisodeRoleplayTarget) {
  if (target.kind === 'invalid') return []
  if (target.kind === 'episode') return entries
  const matching = entries.filter(item => item.character === target.character &&
    (target.kind !== 'scene' || item.id === target.scene))
  return target.kind === 'scene' && matching.length !== 1 ? [] : matching
}

function savedRoleplayDraft(key: string, scope: string): Draft | undefined {
  if (location.hash !== '#episode-roleplay') return
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (record(value) && (value.scope ?? '') === scope && typeof value.id === 'string' &&
        explorationSessionId(value.id) && typeof value.text === 'string') {
      return { id: value.id, text: value.text.slice(0, 1500), optionalLogin: value.optionalLogin === true,
        requestId: typeof value.requestId === 'string' ? explorationSessionId(value.requestId) : undefined }
    }
  } catch {}
}

function revisionError(error: unknown) {
  return error instanceof ReaderRequestError && error.code === 'revision_changed'
}

function changedRevision() {
  return new ReaderRequestError('', 409, 'revision_changed')
}

export function EpisodeRoleplay({ work, chapter, invitation, fallback, isolated = false, placement, target = wholeEpisode }: {
  work: string; chapter: string; fallback?: ReactNode; isolated?: boolean
  invitation?: Invitation; placement?: ChatPlacement; target?: EpisodeRoleplayTarget
}) {
  const account = useAccount()
  const reader = account && account !== 'error' ? account.id : undefined
  const [expired, setExpired] = useState<{ path: string; reader?: string }>()
  const path = 'roleplay/' + encodeURIComponent(work) + '/' + encodeURIComponent(chapter)
  return <EpisodeRoleplayPanel key={JSON.stringify([path, reader, target, invitation?.scene, invitation?.character, invitation?.prompt, placement?.character])}
    work={work} chapter={chapter} fallback={fallback} invitation={invitation} path={path} accountReady={account === null || Boolean(reader)}
    accountError={account === 'error'} reader={reader}
    isolated={isolated} placement={placement} target={target}
    signIn={expired?.path === path && (!reader || expired.reader === reader)} onSignIn={() => setExpired({ path, reader })} />
}

function EpisodeRoleplayPanel({ work, chapter, fallback, invitation, path, reader: accountId, accountReady, accountError,
  isolated, placement, target, signIn, onSignIn }: {
  work: string; chapter: string; fallback?: ReactNode; invitation?: Invitation; path: string; reader?: string
  accountReady: boolean; accountError: boolean; isolated: boolean
  placement?: ChatPlacement; target: EpisodeRoleplayTarget; signIn: boolean; onSignIn: () => void
}) {
  const chapterHref = roleplayChapterHref(work, chapter)
  const workHref = '/work/' + encodeURIComponent(work)
  const catalogHref = episodeRoleplayHref(chapterHref)
  const draftKey = 'folio.' + path
  const scoped = target.kind === 'character' || target.kind === 'scene'
  const scope = scoped ? JSON.stringify(target) : invitation
    ? JSON.stringify([invitation.scene, invitation.character, typeof location !== 'undefined' && landingPack(location.search)])
    : placement?.character ?? ''
  const guest = useRef<string>(undefined)
  const expected = useRef(target.kind === 'invalid' ? undefined : target.revision)
  const aligned = useRef(false)
  const storedDraft = useRef(false)
  const restoreDraft = useRef(true)
  const retries = useRef<{ key: string; id: string }>(undefined)
  const pending = useRef(false)
  const [draft, setDraft] = useState<Draft>()
  const [exhausted, setExhausted] = useState(false)
  const [trialMessage, setTrialMessage] = useState('')
  const [initial] = useState(() => {
    if (!isolated || invitation || target.kind !== 'episode' || !accountReady) return
    const ready = pendingEpisode(episodeRoleplayHref(chapterHref, target), accountId)
    if (ready && episode(ready.data)) return { ready, data: ready.data }
  })
  const [available, setAvailable] = useState<Status | undefined>(initial?.ready.status)
  const [workContext, setWorkContext] = useState<RoleplayWorkContext>()
  const [problem, setProblem] = useState<Problem | undefined>(target.kind === 'invalid' ? 'invalid' : undefined)
  const [data, setData] = useState<Episode | undefined>(initial?.data)
  const [reading, setReading] = useState(true)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [active, setActive] = useState<Session>()
  const [selectedScene, setSelectedScene] = useState<string>()
  const [choosing, setChoosing] = useState(false)
  const reply = usePendingReply()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [retryAction, setRetryAction] = useState<() => void>()
  const [creditsExhausted, setCreditsExhausted] = useState(false)
  const companionTrackerRef = useRef<CompanionConversationTracker | null>(null)
  if (!companionTrackerRef.current) companionTrackerRef.current = new CompanionConversationTracker()
  const companionTracker = companionTrackerRef.current
  const [companionEventTick, setCompanionEventTick] = useState(0)

  async function loadStatus(signal?: AbortSignal) {
    const params = new URLSearchParams()
    if (isolated && (invitation || scoped)) {
      params.set('preview', '1')
      const scene = target.kind === 'scene' ? target.scene : invitation?.scene
      const character = scoped ? target.character : invitation?.character
      if (scene) params.set('scene', scene)
      if (character) params.set('character', character)
    }
    const current = await read(path + '/status' + (params.size ? '?' + params : ''), status, { signal })
    signal?.throwIfAborted()
    setAvailable(current)
    if (current.status === 'aired' && expected.current !== undefined && current.revision !== expected.current) {
      const sameScene = target.kind === 'scene' && current.preview?.id === target.scene &&
        current.preview.character === target.character && current.revision !== undefined && current.revision > target.revision
      if ((scoped && !sameScene) || aligned.current || current.revision === undefined) throw changedRevision()
      aligned.current = true
    }
    if (current.status === 'aired') expected.current = current.revision
    if (current.status === 'scheduled' && (scoped || expected.current !== undefined)) throw changedRevision()
    return current
  }

  function checkEpisode(next: Episode, current: Status) {
    if (next.episode !== current.episode || next.status !== current.status ||
        (next.watched && expected.current !== undefined && next.revision !== expected.current)) throw changedRevision()
  }

  function matchingEntries(items?: Entry[]) {
    const entries = entriesForTarget(roleplayEntries(items, placement?.character), target)
    if (!invitation) return entries
    const matches = entries.filter(entry => (!invitation.scene || entry.id === invitation.scene) &&
      (!invitation.character || entry.character === invitation.character))
    return matches
  }

  function eligibleEntries(next?: Episode) {
    return next?.watched ? matchingEntries(next.entries) : []
  }

  function checkSession(result: Session, entries: Entry[], scene?: Entry) {
    if (result.revisionChanged || (expected.current !== undefined && result.revision !== expected.current)) throw changedRevision()
    const actual = result.entry
    if (!actual || (result.scene !== undefined && result.scene !== actual.id) ||
        !entries.some(item => item.id === actual.id && item.character === actual.character && item.characterName === actual.characterName) ||
        (scene && (scene.id !== actual.id || scene.character !== actual.character))) throw changedRevision()
  }

  useEffect(() => {
    if (target.kind === 'invalid') return
    const controller = new AbortController()
    const { signal } = controller
    setReading(true)
    async function load() {
      const resume = !choosing && isolated && target.kind === 'episode' && !invitation &&
        new URLSearchParams(location.search).get('continue') === '1' && location.hash.startsWith('#resume-')
      const resumeId = resume ? explorationSessionId(location.hash.slice(8)) : undefined
      const resumeError = () => new ReaderRequestError('', 409, 'resume_unavailable')
      if (resume && !resumeId) throw resumeError()
      const prepared = loadAttempt === 0 ? initial : undefined
      if (prepared) clearOpening(prepared.ready)
      let current = prepared?.ready.status ?? await loadStatus(signal)
      if (signal.aborted) return
      const saved = restoreDraft.current ? savedRoleplayDraft(draftKey, scope) : undefined
      if (resumeId && (target.kind !== 'episode' || current.status !== 'aired' || current.revision !== target.revision)) throw resumeError()
      if (!accountReady || current.status !== 'aired') return
      if (!accountId && saved && !saved.optionalLogin && !guest.current) onSignIn()
      let next: Episode
      try {
        // A visitor may already have an authenticated guest cookie in another tab.
        next = prepared?.data ?? await read(path + (resumeId ? '?history=1' : ''), episode, { reader: accountId, signal })
      } catch (error) {
        if (!accountId && error instanceof ReaderRequestError && error.status === 401) {
          if (resumeId) throw resumeError()
          if (!signal.aborted) setData(undefined)
          return
        }
        throw error
      }
      if (next.watched && expected.current !== undefined && next.revision !== expected.current && !scoped && !aligned.current) {
        current = await loadStatus(signal)
        if (current.status !== 'aired') throw changedRevision()
        next = await read(path, episode, { reader: accountId, signal })
      }
      checkEpisode(next, current)
      if (signal.aborted) return
      setAvailable(current)
      setData(next)
      const original = accountId || (saved?.optionalLogin && next.sessions?.some(item => item.id === saved.id)) ? saved : undefined
      if (original && !next.watched) throw new ReaderRequestError('', 409, 'draft_not_claimed')
      const entries = eligibleEntries(next)
      const previous = original ? next.sessions?.find(item => item.id === original.id) :
        !choosing && (isolated || placement?.character) && entries.length === 1
          ? next.sessions?.find(item => item.resumable !== false && item.scene === entries[0].id) : undefined
      if (original && previous && (previous.resumable === false || !entries.some(scene => scene.id === previous.scene))) throw changedRevision()
      if (resumeId && !next.watched) throw resumeError()
      const id = resumeId ?? original?.id ?? previous?.id
      if (!id) return
      let restored: Session
      try {
        restored = await read(path + '/sessions/' + id + (resumeId ? '?history=1' : ''), roleplaySession, { reader: accountId, signal })
      } catch (error) {
        if (error instanceof ReaderRequestError && error.status === 404) {
          if (resumeId) throw resumeError()
          if (original) throw new ReaderRequestError('', 409, 'draft_not_claimed')
          if (!signal.aborted) setData({ ...next, sessions: next.sessions?.filter(item => item.id !== id) })
          return
        }
        throw error
      }
      if (signal.aborted) return
      checkSession(restored, entries)
      if (restored.id !== id) throw changedRevision()
      if (resumeId && restored.state.mode === 'ended') throw resumeError()
      if (saved?.id === id) {
        storedDraft.current = !saved.optionalLogin
        if (saved.optionalLogin) {
          try { sessionStorage.removeItem(draftKey) } catch {}
        }
        setDraft(saved)
        if (saved.requestId) retries.current = { key: turnKey(restored.id, 'speak', saved.text.trim()), id: saved.requestId }
      }
      companionTracker.prepareResume(restored.id)
      setActive(restored)
    }
    void load().then(() => {
      if (!signal.aborted) setProblem(undefined)
    }).catch(error => {
      if (signal.aborted) return
      if (error instanceof ReaderRequestError && error.status === 401) {
        onSignIn()
        setProblem(undefined)
      } else if (revisionError(error)) setProblem('stale')
      else if (error instanceof ReaderRequestError && error.code === 'resume_unavailable') setProblem('resume')
      else if (error instanceof ReaderRequestError && error.code === 'draft_not_claimed') setProblem('restore')
      else setProblem(error instanceof ReaderRequestError && error.status === 404 ? 'unavailable' : 'network')
    }).finally(() => {
      if (!signal.aborted) setReading(false)
    })
    return () => controller.abort()
  }, [path, accountId, accountReady, scope, loadAttempt])

  const publicEpisode = isolated && !invitation && !reading && !data?.watched ? available?.episode : undefined
  useEffect(() => {
    if (publicEpisode === undefined) return
    const controller = new AbortController()
    void readRoleplayWorkContext(work, chapter, publicEpisode, controller.signal).then(context => {
      if (!controller.signal.aborted) setWorkContext(context)
    })
    return () => controller.abort()
  }, [work, chapter, publicEpisode])

  const report = placement?.onCatalog
  const chapterSlug = placement?.chapter
  useEffect(() => {
    if (report && chapterSlug) report({ chapter: chapterSlug, available: available?.status === 'aired' &&
      (!data?.watched || Boolean(data.entries?.length || data.sessions?.length)),
      names: [...new Set(data?.entries?.map(item => item.characterName) ?? [])] })
  }, [report, chapterSlug, available, data])

  const alternate = () => <a href={chapterHref + '?explore=1'}>剧情问答</a>

  function loginHref() {
    const query = new URLSearchParams(location.search)
    // The invitation is already represented by its target and the saved draft.
    // Avoid leaking text into login URLs or exceeding the return-path limit.
    if (invitation) query.delete('prompt')
    if (placement && !query.has('session')) query.set('chapter', placement.chapter)
    const returnTo = location.pathname + (query.size ? '?' + query : '') + '#episode-roleplay'
    return '/login?returnTo=' + encodeURIComponent(returnTo)
  }

  function reload() {
    setReading(true)
    setError('')
    setRetryAction(undefined)
    setLoadAttempt(attempt => attempt + 1)
  }

  function recovery({ retry = false, choose = false, workLink = false } = {}) {
    return <nav className="episode-roleplay-actions episode-roleplay-navigation" aria-label={copy.episodeScenes}>
      {available?.status !== 'scheduled' && alternate()}
      {retry && <button type="button" className="ui-btn" disabled={reading || busy} onClick={reload}>{copy.retry}</button>}
      {choose && <a className="ui-btn episode-roleplay-tool" href={catalogHref}>{copy.episodeScenes}</a>}
      {workLink && <a className="ui-btn episode-roleplay-tool" href={workHref}>{copy.workPage}</a>}
    </nav>
  }

  async function run<T>(next: () => Promise<T>, apply: (result: T) => void, retry: () => void) {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    setError('')
    setRetryAction(undefined)
    setCreditsExhausted(false)
    try {
      apply(await next())
      retries.current = undefined
      return true
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return false
      if (isGuestTrialError(err)) {
        setExhausted(err.code === 'guest_trial_exhausted')
        setTrialMessage(err.message)
      }
      else if (err instanceof ReaderRequestError && err.status === 401) onSignIn()
      else if (err instanceof ReaderRequestError && err.code === 'confirm_again') setError(copy.confirmAgain)
      else if (revisionError(err) || (err instanceof ReaderRequestError && (err.status === 404 || err.code === 'watch_required'))) {
        setActive(undefined)
        setProblem('stale')
      } else {
        setCreditsExhausted(isCreditError(err))
        setError(failure(err))
        if (!isCreditError(err) && !(err instanceof ReaderRequestError && err.status === 429)) setRetryAction(() => retry)
      }
      return false
    } finally {
      reply.finish()
      pending.current = false
      setBusy(false)
    }
  }

  async function readerForWrite() {
    if (accountId) return accountId
    return guest.current = guest.current ?? await ensureGuestSession()
  }

  function requestID(key: string) {
    if (retries.current?.key === key) return retries.current.id
    const id = crypto.randomUUID()
    retries.current = { key, id }
    return id
  }

  function confirm() {
    if (!available || available.status !== 'aired') return
    void run(async () => {
      const reader = await readerForWrite()
      try {
        const result = await read(path + '/confirm', episode, {
          reader, body: { watched: true, expectedRevision: expected.current, expectedEpisode: available.episode },
        })
        if (!result.watched || result.status !== 'aired') throw new ReaderRequestError('', 502, 'invalid_response')
        checkEpisode(result, available)
        return result
      } catch (err) {
        if (scoped || aligned.current || !revisionError(err)) throw err
        const current = await loadStatus()
        if (current.status !== 'aired' || !aligned.current || current.episode !== available.episode) throw err
        throw new ReaderRequestError('', 409, 'confirm_again')
      }
    }, setData, confirm)
  }

  const preview = !data?.watched && !choosing && !reading && accountReady && isolated && (invitation || scoped) &&
    available?.status === 'aired' && available.revision && available.preview && roleplaySlug(available.preview.id) &&
    roleplaySlug(available.preview.character) ? matchingEntries([available.preview])[0] : undefined
  const currentEntries = preview ? [preview] : eligibleEntries(data)
  // Only attribute a usable, aired destination. A bad or withdrawn link must
  // not invent a visit or attach the pack to another scene.
  const validLanding = !accountId && accountReady && !reading && !problem && isolated && available?.status === 'aired' &&
    (invitation || scoped ? currentEntries.length > 0 : target.kind === 'episode')
  useEffect(() => { if (validLanding) recordLanding() }, [validLanding, path, scope])
  const sessions = data?.sessions?.filter(item => item.resumable !== false) ?? []
  const invited = invitation && currentEntries.length === 1 ? currentEntries[0] : undefined
  const defaultScene = !choosing && (isolated || placement?.character) && currentEntries.length === 1 ? currentEntries[0] : undefined
  const staged = currentEntries.find(item => item.id === selectedScene) ?? defaultScene
  const standaloneEntries = scoped || invitation ? currentEntries : currentEntries.filter(entry => !data?.editorial?.commentary?.some(comment => comment.sceneId === entry.id))
  const history = data?.watched && !invitation && new URLSearchParams(location.search).get('continue') === '1'
    ? sessions.filter(item => currentEntries.some(entry => entry.id === item.scene)) : undefined

  function start(scene: Entry) {
    companionTracker.restartScene()
    setActive(undefined)
    setSelectedScene(scene.id)
    setDraft({ id: 'scene/' + scene.id, text: '' })
    setError('')
    setRetryAction(undefined)
  }

  function writeDraft(next: Draft) {
    storedDraft.current = true
    try { sessionStorage.setItem(draftKey, JSON.stringify({ ...next, scope })) } catch {}
  }

  function turnKey(id: string, action: Action, text: string) {
    return JSON.stringify([id, action, text])
  }

  async function send(action: Action, text = '', current = active) {
    const scene = current?.entry ?? staged
    if (!scene || signIn || (!current && action !== 'speak')) return false
    return run(async () => {
      const signal = reply.begin(action === 'speak' ? text : '')
      const reader = await readerForWrite()
      signal.throwIfAborted()
      if (!current) {
        let confirmedScene = scene
        if (preview && available) {
          const confirmed = await read(path + '/confirm', episode, { reader, signal, body: {
            watched: true, expectedRevision: available.revision, expectedEpisode: available.episode,
          } })
          signal.throwIfAborted()
          checkEpisode(confirmed, available)
          const matches = eligibleEntries(confirmed)
          if (matches.length !== 1 || matches[0].id !== preview.id || matches[0].character !== preview.character ||
              matches[0].characterName !== preview.characterName) throw changedRevision()
          confirmedScene = matches[0]
          setData(confirmed)
          setDraft({ id: 'scene/' + scene.id, text })
        }
        const id = requestID('scene/' + scene.id)
        const result = await read(path + '/sessions', roleplaySession, { reader, signal, body: {
          id, scene: scene.id, readerIdentity: confirmedScene.readerIdentity ?? '',
          expectedRevision: expected.current, expectedCharacter: scene.character,
        } })
        signal.throwIfAborted()
        if (result.id !== id) throw changedRevision()
        checkSession(result, currentEntries, scene)
        companionTracker.bindCreatedSessionInPlace(result.id, accountId ? undefined : reader)
        current = result
        setActive(result)
        setDraft({ id, text })
      }
      const sessionID = current.id
      const targetId = action === 'reroll' ? current.state.turns.at(-1)?.id : undefined
      const id = requestID(turnKey(sessionID, action, targetId ?? text))
      try {
        const result = await read(path + '/sessions/' + sessionID, roleplaySession, { reader, signal, body: { id, action, text, targetId } })
        signal.throwIfAborted()
        if (result.id !== sessionID) throw changedRevision()
        checkSession(result, currentEntries, scene)
        return { result, action, requestId: id, targetId, userText: text, reader }
      } catch (err) {
        if (isGuestTrialError(err) || (err instanceof ReaderRequestError && err.status === 401)) {
          const unsent = action === 'speak' ? text : draft?.id === sessionID ? draft.text : ''
          writeDraft({ id: sessionID, text: unsent, requestId: action === 'speak' ? id : undefined })
        }
        throw err
      }
    }, ({ result, action: doneAction, requestId, targetId, userText, reader }) => {
      if (doneAction === 'speak') {
        saveScene(storage, '')
        setDraft({ id: result.id, text: '' })
        setTrialMessage('')
        storedDraft.current = false
        try {
          if (savedRoleplayDraft(draftKey, scope)?.id === result.id) sessionStorage.removeItem(draftKey)
        } catch {}
      }
      companionTracker.bindCreatedSessionInPlace(result.id, accountId ? undefined : reader)
      const snap = companionTracker.snapshot()
      const matched = matchCompanionTurn({
        action: doneAction,
        requestId,
        targetId,
        userText,
        turns: result.state.turns,
        scopeKey: snap.scopeKey,
        sessionId: result.id,
      })
      if (matched) {
        const accepted = companionTracker.enqueueCandidate({
          action: doneAction,
          sessionId: result.id,
          requestId,
          targetId,
          userText: matched.userText,
          turn: matched.turn,
          priorTurns: matched.priorTurns,
          dedupKey: matched.dedupKey,
          createdAt: Date.now(),
        })
        if (accepted) setCompanionEventTick(tick => tick + 1)
      }
      setActive(result)
    }, () => void send(action, text, current))
  }

  function back() {
    companionTracker.leaveScene()
    restoreDraft.current = false
    setChoosing(true)
    setSelectedScene(undefined)
    setReading(true)
    setActive(undefined)
    setError('')
    setRetryAction(undefined)
    setLoadAttempt(attempt => attempt + 1)
  }

  function resumeSession(id: string) {
    const previous = sessions.find(item => item.id === id)
    const scene = currentEntries.find(item => item.id === previous?.scene)
    if (!scene) return
    void run(async () => {
      const result = await read(path + '/sessions/' + id, roleplaySession, { reader: accountId })
      if (result.id !== id) throw changedRevision()
      checkSession(result, currentEntries, scene)
      return result
    }, result => {
      companionTracker.prepareResume(result.id)
      setActive(result)
    }, () => resumeSession(id))
  }

  const Heading = isolated ? 'h1' : 'h2'
  const episodeLabel = available && copy.episode.replace('{n}', String(available.episode))
  const publicTitle = invitation?.title || workContext?.title || available?.workTitle
  const chatTitle = publicTitle || (data?.watched ? available?.title : undefined)
  const context = episodeLabel && (chatTitle ? chatTitle + ' · ' + episodeLabel : episodeLabel)
  if (problem === 'unavailable' && !scoped && !invitation && fallback) return fallback
  if (problem || !available) {
    if (!isolated && (!problem || problem === 'unavailable')) return null
    const message = problem === 'resume' ? '这段对话已过期或已更新，请回到本集重新选择。' : problem === 'invalid' ? '这条角色链接不完整。' : problem === 'stale' ? copy.revised :
      problem === 'unavailable' ? copy.unavailable : problem === 'restore' ? '暂时无法接上原对话，草稿仍保存在此浏览器。' :
      '暂时无法加载这集的角色对话。'
    return <section className={'episode-roleplay' + (isolated && !invitation ? ' episode-roleplay-context-page' : ' episode-roleplay-gate')}
      id="episode-roleplay" aria-labelledby="episode-roleplay-heading">
      <Heading id="episode-roleplay-heading">{context || copy.heading}</Heading>
      <p role="status">{reading && !problem ? copy.busy : message}</p>
      {problem && recovery({ retry: problem !== 'invalid', choose: problem === 'resume' || (scoped && problem === 'stale'), workLink: true })}
      {!problem && signIn && <a href={loginHref()}>{copy.login}</a>}
    </section>
  }

  const watched = Boolean(data?.watched)
  const current = watched && active?.entry && currentEntries.some(item => item.id === active.entry?.id &&
    item.character === active.entry.character) && (expected.current === undefined || active.revision === expected.current) ? active : undefined
  const scene = current?.entry ?? staged
  const composerKey = current?.id ?? (scene && 'scene/' + scene.id)
  const guestId = accountId ? undefined : (guest.current ?? cachedGuestId())
  const companionSnap = companionTracker.sync({
    accountId,
    guestId,
    work,
    chapter,
    revision: current?.revision ?? data?.revision ?? available?.revision,
    sceneId: scene?.id,
    rawSceneCharacter: scene?.character,
    sessionId: current?.id,
    initialTurnCount: current?.state.turns.length ?? 0,
  })
  const storage = JSON.stringify(['folio.scene', path, accountId ?? guest.current ?? cachedGuestId() ?? 'guest', 'zh', data?.revision ?? available?.revision, scene?.id, scope])
  const shareHref = scene && sharedRoleplayHref(work, chapter, current?.revision ?? data?.revision ?? available?.revision, scene.id, scene.character)
  const notice = (trialMessage || signIn) && <div className="chat-notice" role="status">
    {trialMessage && <span>{trialMessage}</span>}
    <span className="chat-notice-actions"><a href={loginHref()}>{scene || trialMessage ? copy.loginContinue : copy.login}</a>
      {exhausted && trialMessage && !accountId && <CommunityLink trial/>}</span>
  </div>
  const disabled = busy || reading || signIn
  const canConfirm = !preview && available.status === 'aired' && !watched && !reading && accountReady && !signIn && !trialMessage
  const hasOtherScenes = scoped && data?.entries?.some(item => !currentEntries.includes(item))
  const hasEditorial = !scoped && !invitation && Boolean(data?.editorial?.predictions?.length ||
    data?.editorial?.commentary?.length || data?.editorial?.followups?.length)
  const unavailableScene = watched && !currentEntries.length && !hasEditorial
  if (watched && !currentEntries.length && !scoped && !invitation && fallback) return fallback
  const directBack = isolated && currentEntries.length === 1 && !hasEditorial ? (hasOtherScenes ? catalogHref : workHref) : undefined
  const showPublicContext = isolated && !invitation && !watched && !preview
  function goBack() {
    if (window.history.length > 1 && document.referrer) {
      try {
        if (new URL(document.referrer).origin === window.location.origin) {
          window.history.back()
          return
        }
      } catch {}
    }
    window.location.href = directBack ?? workHref
  }

  return (
    <section className={'episode-roleplay' + (showPublicContext ? ' episode-roleplay-context-page' : !watched && !preview ? ' episode-roleplay-gate' : '')}
      id="episode-roleplay" aria-labelledby="episode-roleplay-heading">
      {showPublicContext ? <>
        <a className="episode-roleplay-work-link" href={workHref} aria-label={publicTitle ? copy.workPage + ' · ' + publicTitle : copy.workPage}>
          <span aria-hidden="true">‹</span> {publicTitle || copy.workPage}
        </a>
        <header className="episode-roleplay-entry-context">
          {workContext?.cover && <img alt="" width={80} height={112} src={workContext.cover} />}
          <div>
            <Heading id="episode-roleplay-heading">{episodeLabel} · {copy.roleHeading}</Heading>
            {available.status === 'scheduled' && <p>{copy.scheduled}</p>}
          </div>
        </header>
      </> : isolated ? <>
        <div className="episode-roleplay-heading-bar">
          <button type="button" className="episode-roleplay-back" onClick={goBack} aria-label={copy.backPrevious}>
            <span aria-hidden="true">‹</span> {copy.back}
          </button>
          <Heading id="episode-roleplay-heading">{context}</Heading>
        </div>
        {available.status === 'scheduled' && <p className="episode-roleplay-meta">{copy.scheduled}</p>}
      </> : <>
        <Heading id="episode-roleplay-heading">{context}</Heading>
        {available.status === 'scheduled' && <p className="episode-roleplay-meta">{copy.scheduled}</p>}
      </>}
      {canConfirm && <div className="episode-roleplay-actions">
        <button className="ui-btn episode-roleplay-enter" type="button" disabled={busy} onClick={confirm}>{copy.confirm}</button>
      </div>}
      {accountError && !accountReady && <p role="status">暂时无法读取登录状态。 <button type="button" className="ui-btn"
        onClick={() => void refresh()}>{copy.retry}</button></p>}
      {!scene && notice}
      {scene && composerKey ? <SceneChat preview={!!preview} work={work} chapter={chapter} reply={reply} storage={storage} onBack={back} key={storage} current={current} scene={scene}
        invitationPrompt={(invited && scene.id === invited.id && invitation?.prompt) ||
          (preview ? preview.readerStarters?.[0] || preview.prompt : undefined)}
        readerId={accountId ?? guestId}
        draftText={draft?.id === composerKey ? draft?.text : undefined}
        card={{ work: publicTitle || scene.label, chapter: '第 ' + available.episode + ' 集' }}
        shareHref={shareHref} notice={notice || (preview
          ? <small className="scene-watch-hint">发送即确认已看完第 {available.episode} 集 · <a href={workHref}>切换集数</a></small>
          : null) || (!accountId && !busy && (current || guestId) &&
          <TrialNotice guest={guestId} turn={current?.state.turns.at(-1)?.rerollId ?? current?.state.turns.at(-1)?.id}
            href={loginHref()} onLogin={() => {
              if (current) writeDraft({ id: current.id, optionalLogin: true, text: draft?.id === current.id ? draft.text : savedScene(storage) })
            }} />)} backHref={directBack}
        backLabel={directBack ? (hasOtherScenes ? copy.episodeScenes : copy.workPage) :
          currentEntries.length === 1 ? copy.backEpisode : undefined}
        previous={current && directBack ? <button className="ui-btn episode-roleplay-tool" type="button" disabled={disabled}
          onClick={() => start(scene)}>{copy.newChat}</button> :
          !current && sessions.filter(item => item.scene === scene.id).slice(0, 1).map(item =>
            <button key={item.id} className="ui-btn episode-roleplay-tool" type="button" disabled={disabled}
              onClick={() => resumeSession(item.id)}>{copy.resumeSession}</button>)}
        onDraftChange={text => {
          saveScene(storage, text)
          setDraft({ id: composerKey, text })
          setRetryAction(undefined)
          if (current && (storedDraft.current || notice)) writeDraft({ id: current.id, text })
        }} busy={disabled} onTurn={send} placement={placement}
        companion={{
          tracker: companionTracker,
          conversationId: companionSnap.localConversationId,
          skipEntrance: companionSnap.skipEntrance,
          eventTick: companionEventTick,
          ready: !reading,
          fallbackCast: invitation?.cast,
        }} />
      : watched && data && <>
        {!invitation && unavailableScene && <p role="status">{scoped ? '这个角色场景暂不可用。' : copy.unavailable}</p>}
        {invitation && !currentEntries.length && <p>这个角色场景暂不可用。{alternate()}</p>}
        {invited && <div className="conversation-invite">
          <Speaker mode={copy.roleMode} character={{ name: invited.characterName,
            portrait: scenePortrait(invitation?.cast, invited.character, invited.characterName) }}/>
          <p>{invitation?.prompt || invited.prompt}</p>
          <button type="button" className="ui-btn episode-roleplay-enter" disabled={disabled}
            onClick={() => start(invited)}>和{invited.characterName}聊聊</button>
          {sessions.filter(item => item.scene === invited.id).slice(0, 1).map(item =>
            <button key={item.id} className="ui-btn" type="button" disabled={disabled}
              onClick={() => resumeSession(item.id)}>{copy.resumeSession}</button>)}
        </div>}
        {Boolean(history?.length) && <section className="episode-roleplay-recent">
          <h3>{copy.previousChats}</h3>
          {history?.map(item => {
            const entry = currentEntries.find(entry => entry.id === item.scene)
            return <div className="episode-roleplay-actions" key={item.id}><span>{entry?.label || entry?.characterName}</span>
              <button className="ui-btn" type="button" disabled={disabled} onClick={() => resumeSession(item.id)}>{copy.resumeSession}</button>
            </div>
          })}
        </section>}
        {standaloneEntries.filter(scene => scene !== invited).map(scene => <div className="episode-roleplay-entry" key={scene.id}>
          <div><h3>{scene.label || scene.characterName}</h3>
            {scene.label && scene.label !== scene.characterName && <p>{scene.characterName}</p>}
            {scene.readerIdentity && <p>{copy.identity.replace('{name}', scene.readerIdentity)}</p>}
          </div>
          {scene.prompt && <p className="episode-roleplay-question">{scene.prompt}</p>}
          <button className="ui-btn episode-roleplay-enter" type="button" disabled={disabled}
            onClick={() => start(scene)}>{copy.enterAs.replace('{name}', scene.characterName)}</button>
          {sessions.filter(item => item.scene === scene.id).slice(0, 1).map(previous =>
            <button key={previous.id} className="ui-btn" type="button" disabled={disabled}
              onClick={() => resumeSession(previous.id)}>{copy.resumeSession}</button>)}
        </div>)}
        {!scoped && !invitation && data.editorial && <EditorialNotes notes={data.editorial} entries={currentEntries} sessions={sessions}
          busy={disabled} onEnter={start} onResume={resumeSession}
          reader={accountId} path={path} revision={data.revision} login={loginHref()} />}
        {!scoped && !invitation && accountId && <EpisodeReveal path={path} reader={accountId} />}
      </>}
      {isolated && watched && !scene && recovery({ retry: unavailableScene, choose: Boolean(hasOtherScenes), workLink: true })}
      {((busy && !reply.message) || reading) && <p role="status">{copy.busy}</p>}
      {error && <p role="alert">{error} {retryAction && <button type="button" className="ui-btn" disabled={disabled}
        onClick={retryAction}>{copy.retry}</button>} {creditsExhausted && <a className="ui-btn" href="/me#membership">升级账号</a>}</p>}
      {showPublicContext && Boolean(workContext?.earlier.length) && <nav className="episode-roleplay-earlier" aria-label={copy.earlierEpisodes}>
        <h2>{copy.earlierEpisodes}</h2>
        <ul>{workContext?.earlier.map(item => <li key={item.episode}>
          <a href={item.href}><strong>{copy.episode.replace('{n}', String(item.episode))}</strong>
            <span>{copy.readEarlier} <span aria-hidden="true">›</span></span></a>
        </li>)}</ul>
      </nav>}
    </section>
  )
}
