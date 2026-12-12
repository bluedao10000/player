import { ReaderLink } from '../global/reader-view'
import { CharacterAvatar } from './character-avatar'
import type { CharacterCard } from '@anime/shared/knowledge'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useMessages } from '../i18n/provider'
import { explorationResponseLocale } from '@anime/shared/exploration'
import { createPortal } from 'react-dom'
import { submitOnEnter } from './chat-composer'
import { isCreditError, ReaderRequestError, request, useAccount } from '../reader/account'
import './episode-roleplay.css'

type Locale = 'zh' | 'en' | 'ja' | 'ko'
type Mode = 'acting' | 'checking' | 'analysis' | 'ended'
type Action = 'speak' | 'verify' | 'predict' | 'resume' | 'exit'

type Entry = { id: string; characterName: string; readerIdentity?: string; label: string; prompt: string }
type Evidence = { label: string; url: string; quote?: string }
type Prediction = { title: string; support: string; counterpoint: string; watch: string }
type Passage = { text: string; evidence: Evidence[] }
type Followup = { chapter: string; revision: number; predictionIndex: number; outcome: 'confirmed' | 'refuted' | 'open'; reason: string; evidence: Evidence[]; prediction?: Prediction }
type Editorial = { facts?: Passage[]; commentary?: Passage[]; predictions?: Prediction[]; followups?: Followup[] }
type Status = { title?: string; episode: number; status: 'scheduled' | 'aired' }
type Episode = Status & { watched: boolean; entries?: Entry[]; editorial?: Editorial; sessions?: { id: string; scene: string }[] }
type Turn = { id: string; text?: string; answer?: string; mode: Mode; locale?: string }
type Session = { id: string; state: { mode: Mode; turns: Turn[] }; entry?: Entry; opening?: string; evidence?: Evidence[]; predictions?: Prediction[]; revisionChanged: boolean }

const zh = {
  unavailable: '这集角色场景暂未开放。', back: '返回本周更新',
  heading: '看完这集，找角色聊聊', episode: '第 {n} 集', scheduled: '待播出', aired: '已播出',
  confirm: '我看完本集了', login: '登录后开始', fan: '同人演绎', identity: '代入 {name}',
  self: '以自己身份', resumeSession: '打开上次对话', oldSession: '旧场景', chooseScene: '返回场景列表',
  predictions: '下集怎么走', comments: '这一幕为什么过不去', facts: '已播事实', followups: '上集猜测回看',
  support: '支持', counterpoint: '反证', watch: '下集观察点', confirmed: '已印证', refuted: '已推翻', open: '仍待验证',
  verification: '查看依据', verifyBody: '刚才的角色对白是同人演绎。可回看这里列出的已播场景。',
  noEvidence: '本场景暂未提供可回看的依据。', originalLine: '原文', analyze: '分析下集',
  noPredictions: '本集暂未发布下集推测。', resume: '回到 {name}', exit: '结束对话', ended: '对话已结束。',
  revised: '这个场景已有调整。请选择本集的可用场景。', reader: '你', question: '想对角色说什么？',
  send: '发送', busy: '请稍候…', error: '暂时无法完成，请重试。', credit: '本期可用积分不足。',
  quota: '今天的对话次数已用完。', conflict: '正在处理这段对话，请稍后再试。',
}

const labels: Record<Locale, typeof zh> = {
  zh,
  en: {
    unavailable: 'This episode’s character scenes are unavailable.', back: 'Back to this week’s episodes',
    heading: 'Talk to a character after watching', episode: 'Episode {n}', scheduled: 'Upcoming', aired: 'Aired',
    confirm: 'I’ve watched this episode', login: 'Sign in to start', fan: 'Fan dramatization', identity: 'Play as {name}',
    self: 'Talk as yourself', resumeSession: 'Open previous chat', oldSession: 'Earlier scene', chooseScene: 'Back to scenes',
    predictions: 'What might happen next?', comments: 'The choice this scene hinges on', facts: 'What happened', followups: 'Revisiting last episode’s predictions',
    support: 'Evidence for', counterpoint: 'Evidence against', watch: 'What to look for', confirmed: 'Confirmed', refuted: 'Refuted', open: 'Still open',
    verification: 'Check the evidence', verifyBody: 'The dialogue above was improvised. Revisit the published scene at the links below.',
    noEvidence: 'There are no source anchors for this scene yet.', originalLine: 'Original text', analyze: 'Analyze next episode',
    noPredictions: 'There are no published predictions for this episode.', resume: 'Return to {name}', exit: 'End chat', ended: 'Conversation ended.',
    revised: 'This scene has changed. Choose a scene from the current episode.', reader: 'You', question: 'What do you want to say?',
    send: 'Send', busy: 'Working…', error: 'Please try again in a moment.', credit: 'You’re out of credits for this billing period.',
    quota: 'You’ve reached today’s chat limit.', conflict: 'A chat request is already in progress. Try again shortly.',
  },
  ja: {
    unavailable: 'この話の場面はまだ公開されていません。', back: '今週の更新に戻る',
    heading: '視聴後にキャラクターと話す', episode: '第{n}話', scheduled: '配信予定', aired: '配信済み',
    confirm: 'この話を見終えました', login: 'ログインして始める', fan: '二次創作', identity: '{name}として話す',
    self: '自分として話す', resumeSession: '前回の会話を開く', oldSession: '以前の場面', chooseScene: '場面一覧に戻る',
    predictions: '次回の展開を予想', comments: 'この場面で問われる選択', facts: '放送で描かれたこと', followups: '前回の予想を振り返る',
    support: '根拠', counterpoint: '反証', watch: '次回の注目点', confirmed: '的中', refuted: '外れ', open: '未確定',
    verification: '根拠を確認する', verifyBody: 'ここまでの会話は二次創作です。公開済みの場面をリンクから確認できます。',
    noEvidence: 'この場面の出典はまだありません。', originalLine: '原文', analyze: '次回を考察する',
    noPredictions: 'この話の予想はまだありません。', resume: '{name}との会話に戻る', exit: '会話を終了', ended: '会話が終了しました。',
    revised: '場面が更新されました。場面一覧から選び直してください。', reader: 'あなた', question: '何を伝えたいですか？',
    send: '送信', busy: '処理中…', error: '時間をおいて再試行してください。', credit: '今期のクレジットが不足しています。',
    quota: '本日の会話上限に達しました。', conflict: '会話を処理中です。時間をおいて再試行してください。',
  },
  ko: {
    unavailable: '이 회차의 대화 장면을 이용할 수 없습니다.', back: '이번 주 회차로 돌아가기',
    heading: '시청 후 캐릭터와 대화하기', episode: '제{n}화', scheduled: '공개 예정', aired: '공개됨',
    confirm: '이 회차를 다 봤어요', login: '로그인하고 시작하기', fan: '팬 창작', identity: '{name}(으)로 대화',
    self: '나로서 대화', resumeSession: '이전 대화 열기', oldSession: '이전 장면', chooseScene: '장면 목록으로',
    predictions: '다음 회차 전개 예상', comments: '이 장면의 어려운 선택', facts: '공개된 내용', followups: '지난 회차 예상 돌아보기',
    support: '근거', counterpoint: '반대 근거', watch: '다음 회차 관전 포인트', confirmed: '확인됨', refuted: '틀림', open: '미확정',
    verification: '근거 보기', verifyBody: '위 대화는 팬 창작입니다. 링크에서 공개된 장면을 다시 볼 수 있습니다.',
    noEvidence: '이 장면의 출처는 아직 없습니다.', originalLine: '원문', analyze: '다음 회차 분석',
    noPredictions: '이 회차의 예상이 아직 공개되지 않았습니다.', resume: '{name}에게 돌아가기', exit: '대화 끝내기', ended: '대화가 끝났습니다.',
    revised: '이 장면이 변경되었습니다. 현재 회차에서 장면을 선택하세요.', reader: '나', question: '어떤 말을 하고 싶으신가요?',
    send: '보내기', busy: '처리 중…', error: '잠시 후 다시 시도해 주세요.', credit: '이번 결제 기간의 크레딧이 부족합니다.',
    quota: '오늘의 대화 한도에 도달했습니다.', conflict: '다른 대화 요청을 처리하고 있습니다. 잠시 후 다시 시도해 주세요.',
  },
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function stringFields(value: unknown, ...fields: string[]) {
  return record(value) && fields.every(field => typeof value[field] === 'string')
}
function mode(value: unknown): value is Mode {
  return value === 'acting' || value === 'checking' || value === 'analysis' || value === 'ended'
}
function validList<T>(value: unknown, parse: (item: unknown) => item is T) {
  return Array.isArray(value) && value.every(parse)
}
function entry(value: unknown): value is Entry {
  return record(value) && stringFields(value, 'id', 'characterName', 'label', 'prompt') &&
    (value.readerIdentity === undefined || typeof value.readerIdentity === 'string')
}
function evidence(value: unknown): value is Evidence {
  if (!record(value) || typeof value.url !== 'string' || typeof value.label !== 'string' ||
      (value.quote !== undefined && typeof value.quote !== 'string')) return false
  if (value.url.includes('\\')) return false
  if (value.url.startsWith('#') || (value.url.startsWith('/') && !value.url.startsWith('//'))) return true
  try { return new URL(value.url).protocol === 'https:' } catch { return false }
}
function prediction(value: unknown): value is Prediction {
  return stringFields(value, 'title', 'support', 'counterpoint', 'watch')
}
function passage(value: unknown): value is Passage {
  return record(value) && typeof value.text === 'string' && validList(value.evidence, evidence)
}
function followup(value: unknown): value is Followup {
  return record(value) && stringFields(value, 'chapter', 'reason') && validList(value.evidence, evidence) &&
    typeof value.revision === 'number' && typeof value.predictionIndex === 'number' &&
    (value.outcome === 'confirmed' || value.outcome === 'refuted' || value.outcome === 'open') &&
    (value.prediction === undefined || prediction(value.prediction))
}
function editorial(value: unknown): value is Editorial {
  return record(value) && (value.facts === undefined || validList(value.facts, passage)) &&
    (value.commentary === undefined || validList(value.commentary, passage)) &&
    (value.predictions === undefined || validList(value.predictions, prediction)) &&
    (value.followups === undefined || validList(value.followups, followup))
}
function summary(value: unknown): value is { id: string; scene: string } { return stringFields(value, 'id', 'scene') }
function status(value: unknown): value is Status {
  return record(value) && Number.isInteger(value.episode) && (value.status === 'scheduled' || value.status === 'aired') &&
    (value.title === undefined || typeof value.title === 'string')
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
  return record(value) && typeof value.id === 'string' && mode(value.mode) &&
    (value.text === undefined || typeof value.text === 'string') &&
    (value.answer === undefined || typeof value.answer === 'string') &&
    (value.locale === undefined || typeof value.locale === 'string')
}
function session(value: unknown): value is Session {
  return record(value) && typeof value.id === 'string' && typeof value.revisionChanged === 'boolean' &&
    record(value.state) && mode(value.state.mode) && validList(value.state.turns, turn) &&
    (value.entry === undefined || entry(value.entry)) && (value.opening === undefined || typeof value.opening === 'string') &&
    (value.evidence === undefined || validList(value.evidence, evidence)) &&
    (value.predictions === undefined || validList(value.predictions, prediction))
}

async function read<T>(path: string, parse: (value: unknown) => value is T, options?: {
  body?: object; reader?: string; signal?: AbortSignal
}): Promise<T> {
  const value: unknown = await request(path, options?.body, options?.reader, false, options?.signal)
  if (!parse(value)) throw new ReaderRequestError('', 502, 'invalid_response')
  return value
}

function Sources({ anchors, copy }: { anchors: Evidence[]; copy: typeof zh }) {
  if (!anchors.length) return null
  return <ul>{anchors.map(anchor => (
    <li key={anchor.url + anchor.label}>
      <a href={anchor.url}>{anchor.label}</a>
      {anchor.quote && <p>{copy.originalLine} <q>{anchor.quote}</q></p>}
    </li>
  ))}</ul>
}

function Predictions({ items, copy }: { items: Prediction[]; copy: typeof zh }) {
  return <ul>{items.map(item => (
    <li key={item.title}>
      <strong>{item.title}</strong>
      <dl><dt>{copy.support}</dt><dd>{item.support}</dd>
        <dt>{copy.counterpoint}</dt><dd>{item.counterpoint}</dd>
        <dt>{copy.watch}</dt><dd>{item.watch}</dd></dl>
    </li>
  ))}</ul>
}

function EditorialNotes({ notes, copy }: { notes: Editorial; copy: typeof zh }) {
  const sections = [
    { label: copy.comments, items: notes.commentary },
    { label: copy.facts, items: notes.facts },
  ]
  return <div className="episode-roleplay-notes">
    {notes.predictions?.length ? <section>
      <h3>{copy.predictions}</h3><Predictions items={notes.predictions} copy={copy} />
    </section> : null}
    {sections.map(({ label, items }) => items?.length ? <section key={label}>
      <h3>{label}</h3>
      {items.map(item => <div key={item.text}><p>{item.text}</p><Sources anchors={item.evidence} copy={copy} /></div>)}
    </section> : null)}
    {notes.followups?.length ? <section>
      <h3>{copy.followups}</h3>
      {notes.followups.map(item => <div key={`${item.chapter}/${item.revision}/${item.predictionIndex}`}>
        <strong>{copy[item.outcome]}</strong> {item.prediction?.title}
        <p>{item.reason}</p>
        <Sources anchors={item.evidence} copy={copy} />
        {item.prediction && <details><summary>{item.prediction.title}</summary>
          <Predictions items={[item.prediction]} copy={copy} />
        </details>}
      </div>)}
    </section> : null}
  </div>
}

export type RoleplayCatalog = { chapter: string; available: boolean; names: string[] }
type ChatPlacement = {
  people: CharacterCard[]
  displayName: (name: string) => string
  switcher: ReactNode
  dock: HTMLDivElement | null
  character?: string
  onCatalog: (catalog: RoleplayCatalog) => void
  chapter: string
}

export function roleplayEntries(entries: Entry[] = [], character?: string) {
  return character ? entries.filter(item => item.characterName === character) : entries
}

function SceneChat({ current, copy, busy, onTurn, placement }: {
  placement?: ChatPlacement
  current: Session
  copy: typeof zh
  busy: boolean
  onTurn: (action: Action, text?: string, recommended?: boolean) => Promise<boolean>
}) {
  const { t } = useMessages()
  const [text, setText] = useState('')
  const { mode: currentMode, turns } = current.state
  const name = current.entry && (placement?.displayName(current.entry.characterName) ?? current.entry.characterName)
  const acting = currentMode === 'acting' && !current.revisionChanged
  const first = !turns.some(item => item.text)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!text.trim() || busy) return
    void onTurn('speak', text.trim()).then(sent => { if (sent) setText('') })
  }
  const recommended = first && current.entry?.prompt && <button type="button" className="ui-btn" disabled={busy}
    onClick={() => void onTurn('speak', current.entry?.prompt, true)}>{current.entry.prompt}</button>
  const composer = <form onSubmit={submit}>
    {placement && <p className="wc-fan-banner">{t('workChat.banner')}</p>}
    <div className={placement ? 'wc-fan-input' : undefined}>
      <label>
        {!placement && copy.question}
        <textarea rows={2} aria-label={copy.question} placeholder={placement ? t('workChat.speak', { name: name ?? copy.fan }) : undefined}
          onKeyDown={placement ? submitOnEnter : undefined} value={text} maxLength={1500} onChange={event => setText(event.target.value)} disabled={busy}/>
      </label>
      <div className="episode-roleplay-actions">
        {placement?.switcher}
        <button className="ui-btn" aria-label={copy.send} disabled={busy || !text.trim()}>{placement ? '↑' : copy.send}</button>
        {!placement && recommended}
      </div>
    </div>
  </form>
  return <>
    <h3>{name ?? copy.oldSession}</h3>
    {current.entry && <p>{current.entry.label} · {current.entry.readerIdentity
      ? copy.identity.replace('{name}', current.entry.readerIdentity) : copy.self} · {copy.fan}</p>}
    {current.opening && <p>{current.opening}</p>}
    <div className="episode-roleplay-turns" role="log" aria-live="polite">
      {turns.filter(item => item.text || item.answer).map(item => <div key={item.id}>
        {item.text && <p><strong>{copy.reader}</strong>{' '}{item.text}</p>}
        {item.answer && <p lang={explorationResponseLocale(item.locale) ?? (item.locale === 'zh' ? 'zh-CN' : undefined)} className={placement && item.mode === 'acting' ? 'wc-fan-reply' : undefined}>
          {placement && item.mode === 'acting' && <CharacterAvatar name={name || copy.fan} portrait={placement.people.find(p => p.name === name)?.portrait} size={26}/>}
          <strong>{name ?? copy.fan}</strong>
          {placement && item.mode === 'acting' && <small>{t('workChat.fanTag')}</small>}{' '}<span className="wc-roleplay-text">{item.answer}</span></p>}
      </div>)}
    </div>
    {current.revisionChanged ? <p role="status">{copy.revised}</p> : <>
      {currentMode === 'checking' && <section>
        <h4>{copy.verification}</h4><p>{copy.verifyBody}</p>
        {current.evidence?.length ? <Sources anchors={current.evidence} copy={copy} /> : <p>{copy.noEvidence}</p>}
      </section>}
      {currentMode === 'analysis' && <section>
        <h4>{copy.predictions}</h4>
        {current.predictions?.length ? <Predictions items={current.predictions} copy={copy} /> : <p>{copy.noPredictions}</p>}
      </section>}
      {currentMode === 'ended' && <p role="status">{copy.ended}</p>}
      {acting && placement && recommended}
      {acting && (placement?.dock ? createPortal(composer, placement.dock) : composer)}
      {currentMode !== 'ended' && <div className="episode-roleplay-actions">
        {acting ? <>
          <button type="button" className="ui-btn" disabled={busy} onClick={() => void onTurn('verify')}>{copy.verification}</button>
          <button type="button" className="ui-btn" disabled={busy} onClick={() => void onTurn('predict')}>{copy.analyze}</button>
        </> : <button type="button" className="ui-btn" disabled={busy} onClick={() => void onTurn('resume')}>
          {copy.resume.replace('{name}', name ?? copy.fan)}
        </button>}
        <button type="button" className="ui-btn" disabled={busy} onClick={() => void onTurn('exit')}>{copy.exit}</button>
      </div>}
    </>}
  </>
}

function failure(error: unknown, copy: typeof zh) {
  if (!(error instanceof ReaderRequestError)) return copy.error
  if (isCreditError(error)) return copy.credit
  if (error.status === 429) return copy.quota
  if (error.code === 'turn_in_progress') return copy.conflict
  if (error.code === 'revision_changed' || error.status === 404) return copy.revised
  return copy.error
}

export function EpisodeRoleplay({ work, chapter, locale = 'zh', loginPath = '/login', isolated = false, placement }: {
  work: string; chapter: string; locale?: Locale; loginPath?: string; isolated?: boolean; placement?: ChatPlacement
}) {
  const account = useAccount()
  const reader = account && account !== 'error' ? account.id : undefined
  const path = 'roleplay/' + encodeURIComponent(work) + '/' + encodeURIComponent(chapter)
  return <EpisodeRoleplayPanel key={path + '/' + (reader ?? '')} path={path} reader={reader} locale={locale} loginPath={loginPath} isolated={isolated} placement={placement} />
}

function EpisodeRoleplayPanel({ path, reader, locale, loginPath, isolated, placement }: { placement?: ChatPlacement; path: string; reader?: string; locale: Locale; loginPath: string; isolated: boolean }) {
  const copy = labels[locale]
  const [available, setAvailable] = useState<Status | null>()
  const [data, setData] = useState<Episode>()
  const [active, setActive] = useState<Session>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { t } = useMessages()
  const [creditsExhausted, setCreditsExhausted] = useState(false)
  const [signIn, setSignIn] = useState(false)
  const retries = useRef<{ key: string; id: string }>(undefined)
  const pending = useRef(false)

  useEffect(() => {
    const request = new AbortController()
    void read(path + '/status', status, { signal: request.signal }).then(current => {
      setAvailable(current)
      if (current.status === 'aired' && reader) {
        return read(path, episode, { signal: request.signal }).then(setData)
      }
    }).catch(() => { if (!request.signal.aborted) setAvailable(status => status ?? null) })
    return () => request.abort()
  }, [path, reader])

  const report = placement?.onCatalog
  const chapterSlug = placement?.chapter
  useEffect(() => {
    if (report && chapterSlug) report({ chapter: chapterSlug, available: available?.status === 'aired' &&
      (!data?.watched || Boolean(data.entries?.length || data.sessions?.length)),
      names: [...new Set(data?.entries?.map(item => item.characterName) ?? [])] })
  }, [report, chapterSlug, available, data])

  if (!available) return isolated && <section className="episode-roleplay" id="episode-roleplay">
    <p role="status">{available === null ? copy.unavailable : copy.busy}</p>
  </section>

  async function run<T>(next: () => Promise<T>, apply: (result: T) => void) {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    setError('')
    try {
      apply(await next())
      retries.current = undefined
      return true
    } catch (err) {
      if (err instanceof ReaderRequestError && err.status === 401) {
        setSignIn(true)
        setActive(undefined)
        setData(undefined)
      } else {
        setCreditsExhausted(isCreditError(err))
        setError(failure(err, copy))
      }
      return false
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  function requestID(key: string) {
    if (retries.current?.key === key) return retries.current.id
    const id = crypto.randomUUID()
    retries.current = { key, id }
    return id
  }

  function confirm() {
    if (!reader) return setSignIn(true)
    return run(() => read(path + '/confirm', episode, { reader, body: { watched: true } }), setData)
  }

  function start(scene: Entry) {
    return run(() => read(path + '/sessions', session, { reader, body: {
      id: requestID('scene/' + scene.id), scene: scene.id, readerIdentity: scene.readerIdentity ?? '',
    } }), setActive)
  }

  async function send(action: Action, text = '', recommended = false) {
    if (!active) return false
    const target = path + '/sessions/' + active.id
    return run(async () => {
      try {
        return await read(target, session, { reader, body: {
          id: requestID(JSON.stringify([target, action, text, recommended, locale])),
          action, text, recommended, locale,
        } })
      } catch (err) {
        if (err instanceof ReaderRequestError && (err.status === 404 || err.code === 'revision_changed')) {
          return read(target, session)
        }
        throw err
      }
    }, setActive)
  }

  function back() {
    void run(() => read(path, episode), next => { setActive(undefined); setData(next) })
  }

  return (
    <section className="episode-roleplay" id="episode-roleplay" aria-labelledby="episode-roleplay-heading">
      <h2 id="episode-roleplay-heading">{copy.heading}</h2>
      <p>{available.title && <>{available.title} · </>}{copy.episode.replace('{n}', String(available.episode))} · {copy[available.status]}</p>
      {available.status === 'aired' && !data?.watched && !signIn &&
        <button className="ui-btn" type="button" disabled={busy} onClick={() => void confirm()}>{copy.confirm}</button>}
      {signIn && <a className="ui-btn" href={loginPath + '?returnTo=' + encodeURIComponent(location.pathname + location.search + '#episode-roleplay')}>
        {copy.login}
      </a>}
      {active && (!placement?.character || active.entry?.characterName === placement.character) ? <>
        <button className="ui-btn" type="button" disabled={busy} onClick={back}>{copy.chooseScene}</button>
        <SceneChat key={active.id} current={active} copy={copy} busy={busy} onTurn={send} placement={placement} />
      </> : data?.watched && <>
        {roleplayEntries(data.entries, placement?.character).map(scene => <div className="episode-roleplay-entry" key={scene.id}>
          <p>{placement?.displayName(scene.characterName) ?? scene.characterName} · {scene.label} · {scene.readerIdentity
            ? copy.identity.replace('{name}', scene.readerIdentity) : copy.self} · {copy.fan}</p>
          <button className="ui-btn" type="button" disabled={busy} onClick={() => void start(scene)}>{scene.prompt}</button>
          {data.sessions?.find(item => item.scene === scene.id) && <button className="ui-btn" type="button" disabled={busy}
            onClick={() => {
              const previous = data.sessions?.find(item => item.scene === scene.id)
              if (previous) void run(() => read(path + '/sessions/' + previous.id, session), setActive)
            }}>{copy.resumeSession}</button>}
        </div>)}
        {!placement && data.editorial && <EditorialNotes notes={data.editorial} copy={copy} />}
      </>}
      {busy && <p role="status">{copy.busy}</p>}
      {error && <p role="alert">{error} {creditsExhausted && <><ReaderLink className="ui-btn" href="/me#membership">{t('workChat.upgrade')}</ReaderLink> <ReaderLink href="/me#balance">{t('workChat.balance')}</ReaderLink></>}</p>}
    </section>
  )
}

export function EpisodeRoleplayPage({ work, chapter, locale = 'zh', loginPath }: {
  work: string; chapter: string; locale?: Locale; loginPath?: string
}) {
  return <main className="column">
    <EpisodeRoleplay work={work} chapter={chapter} locale={locale} loginPath={loginPath} isolated />
    <a href={loginPath?.endsWith('/login') ? loginPath.slice(0, -'login'.length) : '/'}>{labels[locale].back}</a>
  </main>
}
