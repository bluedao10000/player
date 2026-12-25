import { sceneActor, sceneCopy } from './scene-copy'
import { SceneStage, savedScene, saveScene, usePendingReply } from './scene-stage'
import { ReaderLink } from '../global/reader-view'
import { CharacterAvatar } from './character-avatar'
import type { CharacterCard, WorldOverview } from '@anime/global-shared/knowledge'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useMessages } from '../i18n/provider'
import { explorationResponseLocale } from '@anime/global-shared/exploration'
import { createPortal } from 'react-dom'
import { submitOnEnter } from './chat-composer'
import { isCreditError, ReaderRequestError, request, useAccount } from '../reader/account'
import './episode-roleplay.css'

type Locale = 'zh' | 'en' | 'ja' | 'ko'
type Mode = 'acting' | 'checking' | 'analysis' | 'ended'
type Action = 'speak' | 'verify' | 'predict' | 'resume' | 'exit'

type Entry = { opening?: string; character?: string; id: string; characterName: string; readerIdentity?: string; label: string; prompt: string }
type Evidence = { label: string; url: string; quote?: string }
type Prediction = { title: string; support: string; counterpoint: string; watch: string }
type Passage = { text: string; evidence: Evidence[] }
type Commentary = Omit<Passage, 'evidence'> & {
  evidence?: Evidence[]
  kind?: 'hype' | 'heartbreak'
  hook?: string
  setup?: string
  payoff?: string
  question?: string
  sceneId?: string
  setupEvidence?: Evidence[]
  payoffEvidence?: Evidence[]
}
type Guess = { revision: number; predictionIndex: number; note?: string }
type Outcome = 'confirmed' | 'refuted' | 'open'
type Reveal = {
  sourceChapter: string; sourceRevision: number; predictionIndex: number; title: string
  myNote?: string; outcome: Outcome; reason: string; evidence: Evidence[]
}
type Followup = { chapter: string; revision: number; predictionIndex: number; outcome: Outcome; reason: string; evidence: Evidence[]; prediction?: Prediction }
type Editorial = { facts?: Passage[]; commentary?: Commentary[]; predictions?: Prediction[]; followups?: Followup[] }
type Status = { title?: string; episode: number; status: 'scheduled' | 'aired' }
type Episode = Status & { watched: boolean; revision?: number; entries?: Entry[]; editorial?: Editorial; sessions?: { id: string; scene: string }[] }
type Turn = { id: string; text?: string; answer?: string; mode: Mode; locale?: string }
type Session = { id: string; state: { mode: Mode; turns: Turn[] }; entry?: Entry; opening?: string; evidence?: Evidence[]; predictions?: Prediction[]; revisionChanged: boolean }

const zh = {
  entryNotice: '同人演绎 · 可回看原作', enterAs: '找{name}聊聊', hype: '燃点', heartbreak: '意难平',
  guess: '留下我的猜想', guessNote: '想记下什么？（可选）',
  saveGuess: '保存猜想', guessSaved: '已记下你的猜想', myReveal: '上集我的猜想', personalError: '暂时无法读取你的猜想。',
  saveError: '暂时无法保存猜想，请重试。', guessClosed: '下集已经播出，猜想已截止。',
  unavailable: '这集角色场景暂未开放。', back: '返回本周更新',
  heading: '看完这集，找角色聊聊', episode: '第 {n} 集', scheduled: '待播出', aired: '已播出',
  confirm: '我看完了', login: '登录后开始', fan: '同人演绎', identity: '这次，你是 {name}',
  self: '这次就做你自己', resumeSession: '接着上次聊', previousChats: '你的对话', oldSession: '旧场景', chooseScene: '换一幕聊聊',
  predictions: '你猜下集会怎样？', comments: '这一集最想聊的一幕', facts: '这集发生了什么', followups: '上集猜测回看',
  support: '我为什么这么猜', counterpoint: '不过，有个地方说不通', watch: '下集留意一下', confirmed: '还真是这样！', refuted: '这回猜错了', open: '这集还没揭晓',
  verification: '回看这一幕', verifyBody: '刚才那句是角色演绎。',
  noEvidence: '这一幕还没找到能回看的片段。', originalLine: '原文', analyze: '聊聊下集的线索', speakTo: '想对{name}说什么？',
  noPredictions: '我们还没放出对下集的猜想。', resume: '回到 {name}', exit: '先聊到这', ended: '这段聊到这里啦。',
  revised: '这一幕更新了，重新选一幕聊吧。', reader: '你', question: '想对角色说什么？',
  send: '发送', busy: '…', error: '刚才没发出去，再试一次？', credit: '本期可用积分不足。',
  quota: '今天的对话次数已用完。', conflict: '上一句还没回，等一下再发吧。',
}

const labels: Record<Locale, typeof zh> = {
  zh,
  en: {
    entryNotice: 'Fan roleplay · Source scenes available', enterAs: 'Talk to {name}', hype: 'The payoff', heartbreak: 'The moment that hurt',
    guess: 'Make my prediction', guessNote: 'Anything you want to remember? (Optional)',
    saveGuess: 'Save prediction', guessSaved: 'Your prediction is saved', myReveal: 'My prediction from last episode', personalError: 'Couldn’t load your prediction.',
    saveError: 'Couldn’t save your prediction. Try again.', guessClosed: 'The next episode has aired. Predictions are closed.',
    unavailable: 'This episode’s character scenes are unavailable.', back: 'Back to this week’s episodes',
    heading: 'Talk to a character after watching', episode: 'Episode {n}', scheduled: 'Upcoming', aired: 'Aired',
    confirm: 'I’ve watched this episode', login: 'Sign in to start', fan: 'Fan dramatization', identity: 'Play as {name}',
    self: 'Talk as yourself', resumeSession: 'Open previous chat', previousChats: 'Your chats', oldSession: 'Earlier scene', chooseScene: 'Back to scenes',
    predictions: 'What might happen next?', comments: 'The moment we want to talk about', facts: 'What happened', followups: 'Revisiting last episode’s predictions',
    support: 'Why I think so', counterpoint: 'One thing doesn’t add up', watch: 'Keep an eye on this next time', confirmed: 'We called it!', refuted: 'That guess was off', open: 'This episode hasn’t answered it yet',
    verification: 'Revisit this scene', verifyBody: 'That last line was improvised in character.',
    noEvidence: 'We don’t have a link back to this scene yet.', originalLine: 'Original text', analyze: 'Think about next time', speakTo: 'What do you want to say to {name}?',
    noPredictions: 'There are no published predictions for this episode.', resume: 'Return to {name}', exit: 'Let’s leave it here', ended: 'That’s where we’ll leave it for now.',
    revised: 'This scene has changed. Choose a scene from the current episode.', reader: 'You', question: 'What do you want to say?',
    send: 'Send', busy: 'Working…', error: 'Please try again in a moment.', credit: 'You’re out of credits for this billing period.',
    quota: 'You’ve reached today’s chat limit.', conflict: 'A chat request is already in progress. Try again shortly.',
  },
  ja: {
    entryNotice: '二次創作 · 本編を振り返れます', enterAs: '{name}と話す', hype: '胸が熱くなる瞬間', heartbreak: '胸に残る瞬間',
    guess: '自分の予想を残す', guessNote: '覚えておきたいこと（任意）',
    saveGuess: '予想を保存', guessSaved: '予想を保存しました', myReveal: '前回の自分の予想', personalError: '予想を読み込めませんでした。',
    saveError: '予想を保存できませんでした。もう一度お試しください。', guessClosed: '次回が公開されたため、予想は締め切られました。',
    unavailable: 'この話の場面はまだ公開されていません。', back: '今週の更新に戻る',
    heading: '視聴後にキャラクターと話す', episode: '第{n}話', scheduled: '配信予定', aired: '配信済み',
    confirm: 'この話を見終えました', login: 'ログインして始める', fan: '二次創作', identity: '{name}として話す',
    self: '自分として話す', resumeSession: '前回の会話を開く', previousChats: 'これまでの会話', oldSession: '以前の場面', chooseScene: '場面一覧に戻る',
    predictions: '次回の展開を予想', comments: '今回語りたい場面', facts: '今回描かれたこと', followups: '前回の予想を振り返る',
    support: 'こう予想した理由', counterpoint: 'でも、気になる点', watch: '次回はここに注目', confirmed: '予想どおり！', refuted: '今回は外れた', open: '今回はまだ分からない',
    verification: 'この場面を振り返る', verifyBody: 'さっきのセリフは、キャラクターになりきって作ったものです。',
    noEvidence: 'この場面を見返せるリンクはまだありません。', originalLine: '原文', analyze: '次回の手がかりを考える', speakTo: '{name}に何を伝えたいですか？',
    noPredictions: 'この話の予想はまだありません。', resume: '{name}との会話に戻る', exit: 'また話そう', ended: '今回はここまで。また話そうね。',
    revised: '場面が更新されました。場面一覧から選び直してください。', reader: 'あなた', question: '何を伝えたいですか？',
    send: '送信', busy: '処理中…', error: '時間をおいて再試行してください。', credit: '今期のクレジットが不足しています。',
    quota: '本日の会話上限に達しました。', conflict: '会話を処理中です。時間をおいて再試行してください。',
  },
  ko: {
    entryNotice: '팬 창작 · 원작 장면 다시 보기 가능', enterAs: '{name}와 이야기하기', hype: '가슴 벅찬 순간', heartbreak: '마음에 걸리는 순간',
    guess: '내 예상 남기기', guessNote: '기억해 두고 싶은 말 (선택)',
    saveGuess: '예상 저장', guessSaved: '예상을 저장했어요', myReveal: '지난 회차에 남긴 내 예상', personalError: '예상을 불러오지 못했어요.',
    saveError: '예상을 저장하지 못했어요. 다시 시도해 주세요.', guessClosed: '다음 회차가 공개되어 예상을 마감했어요.',
    unavailable: '이 회차의 대화 장면을 이용할 수 없습니다.', back: '이번 주 회차로 돌아가기',
    heading: '시청 후 캐릭터와 대화하기', episode: '제{n}화', scheduled: '공개 예정', aired: '공개됨',
    confirm: '이 회차를 다 봤어요', login: '로그인하고 시작하기', fan: '팬 창작', identity: '{name}(으)로 대화',
    self: '나로서 대화', resumeSession: '이전 대화 열기', previousChats: '내 대화', oldSession: '이전 장면', chooseScene: '장면 목록으로',
    predictions: '다음 회차 전개 예상', comments: '이번 회차에서 이야기를 나누고 싶은 장면', facts: '이번 회차에 일어난 일', followups: '지난 회차 예상 돌아보기',
    support: '이렇게 생각한 이유', counterpoint: '그래도 걸리는 한 가지', watch: '다음 회차에서 살펴볼 것', confirmed: '정말 그랬어요!', refuted: '이번엔 예상이 빗나갔어요', open: '이번 회차에도 답은 안 나왔어요',
    verification: '이 장면 다시 보기', verifyBody: '방금 대사는 역할극으로 만든 말이에요.',
    noEvidence: '아직 이 장면을 다시 볼 수 있는 링크가 없어요.', originalLine: '원문', analyze: '다음 회차 단서 살펴보기', speakTo: '{name}에게 어떤 말을 하고 싶으신가요?',
    noPredictions: '이 회차의 예상이 아직 공개되지 않았습니다.', resume: '{name}에게 돌아가기', exit: '오늘은 여기까지', ended: '이야기는 여기까지예요. 다음에 또 얘기해요.',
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
    (value.opening === undefined || typeof value.opening === 'string') &&
    (value.readerIdentity === undefined || typeof value.readerIdentity === 'string')
}
function evidence(value: unknown): value is Evidence {
  if (!record(value) || typeof value.url !== 'string' || typeof value.label !== 'string' ||
      (value.quote !== undefined && typeof value.quote !== 'string')) return false
  if (/[\\\u0000-\u0020\u007f]/.test(value.url)) return false
  if (value.url.startsWith('#') || (value.url.startsWith('/') && !value.url.startsWith('//'))) return true
  try { return new URL(value.url).protocol === 'https:' } catch { return false }
}
function prediction(value: unknown): value is Prediction {
  return stringFields(value, 'title', 'support', 'counterpoint', 'watch')
}
function passage(value: unknown): value is Passage {
  return record(value) && typeof value.text === 'string' && validList(value.evidence, evidence)
}
function commentary(value: unknown): value is Commentary {
  return record(value) && typeof value.text === 'string' &&
    (value.kind === undefined || value.kind === 'hype' || value.kind === 'heartbreak') &&
    ['hook', 'setup', 'payoff', 'question', 'sceneId'].every(key => value[key] === undefined || typeof value[key] === 'string') &&
    ['evidence', 'setupEvidence', 'payoffEvidence'].every(key => value[key] === undefined || validList(value[key], evidence))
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
  return record(value) && stringFields(value, 'sourceChapter', 'title', 'reason') && validList(value.evidence, evidence) &&
    Number.isSafeInteger(value.sourceRevision) && Number.isSafeInteger(value.predictionIndex) &&
    outcome(value.outcome) && (value.myNote === undefined || typeof value.myNote === 'string')
}
function revealResponse(value: unknown): value is { items: Reveal[] } {
  return record(value) && validList(value.items, reveal)
}
function followup(value: unknown): value is Followup {
  return record(value) && stringFields(value, 'chapter', 'reason') && validList(value.evidence, evidence) &&
    typeof value.revision === 'number' && typeof value.predictionIndex === 'number' &&
    outcome(value.outcome) &&
    (value.prediction === undefined || prediction(value.prediction))
}
function editorial(value: unknown): value is Editorial {
  return record(value) && (value.facts === undefined || validList(value.facts, passage)) &&
    (value.commentary === undefined || validList(value.commentary, commentary)) &&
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
  const { watched, entries, sessions, revision, editorial: notes } = value
  return typeof watched === 'boolean' && status(value) &&
    (revision === undefined || Number.isSafeInteger(revision)) &&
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
  const unique = new Map(anchors.map(anchor => [JSON.stringify([anchor.url, anchor.label, anchor.quote]), anchor]))
  return <ul>{[...unique].map(([key, anchor]) => (
    <li key={key}>
      <ReaderLink href={anchor.url}>{anchor.label}</ReaderLink>
      {anchor.quote && <p>{copy.originalLine} <q>{anchor.quote}</q></p>}
    </li>
  ))}</ul>
}

function PredictionClues({ item, copy }: { item: Prediction; copy: typeof zh }) {
  return <dl><dt>{copy.support}</dt><dd>{item.support}</dd>
    <dt>{copy.counterpoint}</dt><dd>{item.counterpoint}</dd>
    <dt>{copy.watch}</dt><dd>{item.watch}</dd></dl>
}

function Predictions({ items, copy }: { items: Prediction[]; copy: typeof zh }) {
  return <ul>{items.map((item, index) => (
    <li key={index}><strong>{item.title}</strong><PredictionClues item={item} copy={copy} /></li>
  ))}</ul>
}

function EditorialNotes({ notes, copy, entries, sessions, busy, displayName, onEnter, onResume, predictions }: {
  notes: Editorial; copy: typeof zh; entries: Entry[]; busy: boolean
  sessions: { id: string; scene: string }[]
  displayName: (name: string) => string
  onEnter: (scene: Entry) => void; onResume: (id: string) => void; predictions?: ReactNode
}) {
  return <div className="episode-roleplay-notes">
    {notes.commentary?.length ? <section>
      <h3 className="episode-roleplay-sr">{copy.comments}</h3>
      {notes.commentary.map((item, index) => {
        const target = entries.find(entry => entry.id === item.sceneId)
        const previous = target && sessions.find(item => item.scene === target.id)
        const lines = [...new Set([item.setup, item.payoff, item.text].filter(line => line && line !== item.hook))]
        const anchors = [...(item.setupEvidence ?? []), ...(item.payoffEvidence?.length ? item.payoffEvidence : item.evidence ?? [])]
        return <article key={index} className="episode-roleplay-comment">
          {item.kind && <small>{copy[item.kind]}</small>}
          {item.hook && <h4>{item.hook}</h4>}
          {lines.map(line => <p key={line}>{line}</p>)}
          {item.question && <p className="episode-roleplay-question">{item.question}</p>}
          {target && <div className="episode-roleplay-actions">
            <button type="button" className="ui-btn episode-roleplay-enter" disabled={busy}
              onClick={() => onEnter(target)}>{copy.enterAs.replace('{name}', displayName(target.characterName))}</button>
            {previous && <button type="button" className="ui-btn" disabled={busy} onClick={() => onResume(previous.id)}>{copy.resumeSession}</button>}
          </div>}
          {anchors.length > 0 && <details><summary>{copy.verification}</summary><Sources anchors={anchors} copy={copy} /></details>}
        </article>
      })}
    </section> : null}
    {notes.facts?.length ? <details className="episode-roleplay-facts">
      <summary>{copy.facts}</summary>
      {notes.facts.map((item, index) => <div key={index}><p>{item.text}</p><Sources anchors={item.evidence} copy={copy} /></div>)}
    </details> : null}
    {notes.predictions?.length ? <section>
      <h3>{copy.predictions}</h3>
      {predictions ?? <Predictions items={notes.predictions} copy={copy} />}
    </section> : null}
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

function EpisodeGuess({ path, reader, revision, predictions, copy }: {
  path: string; reader: string; revision: number; predictions: Prediction[]; copy: typeof zh
}) {
  const [loaded, setLoaded] = useState(false)
  const [closed, setClosed] = useState(false)
  const [index, setIndex] = useState<number>()
  const [note, setNote] = useState('')
  const [saved, setSaved] = useState<Guess>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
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
  }, [path, reader, revision, predictions])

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
    {(!loaded || closed) && <Predictions items={predictions} copy={copy} />}
    {loaded && !closed && <form onSubmit={save} className="episode-roleplay-guess">
      <fieldset disabled={saving}>
        <legend className="episode-roleplay-sr">{copy.guess}</legend>
        {predictions.map((item, predictionIndex) => <div className="episode-roleplay-guess-option" key={predictionIndex}>
          <label>
            <input type="radio" name="prediction" checked={index === predictionIndex}
              onChange={() => setIndex(predictionIndex)} /> {item.title}
          </label>
          <PredictionClues item={item} copy={copy} />
        </div>)}
        <label>{copy.guessNote}<textarea rows={2} maxLength={300} value={note} onChange={event => setNote(event.target.value)} /></label>
        <button className="ui-btn episode-roleplay-enter" disabled={index === undefined || Boolean(unchanged)}>{copy.saveGuess}</button>
      </fieldset>
    </form>}
    {unchanged && <p role="status">{copy.guessSaved}</p>}
    {error && <p role="status">{error === 'load' ? copy.personalError : copy.saveError}</p>}
  </>
}

function EpisodeReveal({ path, reader, copy }: { path: string; reader: string; copy: typeof zh }) {
  const [items, setItems] = useState<Reveal[]>()
  const [error, setError] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void read(path + '/reveal', revealResponse, { reader, signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setItems(result.items)
    }).catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [path, reader])

  if (error) return <p role="status">{copy.personalError}</p>
  if (!items?.length) return null
  return <section className="episode-roleplay-reveal">
    <h3>{copy.myReveal}</h3>
    {items.map(item => <article key={`${item.sourceChapter}/${item.sourceRevision}/${item.predictionIndex}`}>
      <h4>{item.title}</h4>
      {item.myNote && <blockquote>{item.myNote}</blockquote>}
      <strong>{copy[item.outcome]}</strong>
      <p>{item.reason}</p>
      <Sources anchors={item.evidence} copy={copy} />
    </article>)}
  </section>
}

export type RoleplayCatalog = { chapter: string; available: boolean; names: string[] }
type ChatPlacement = {
  world: WorldOverview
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

function SceneChat({ work, chapter, locale, reply, storage, revision, clearError, current, copy, busy, onBack, onTurn, placement }: {
  revision?: number; clearError: () => void
  work: string; chapter: string; locale: Locale; reply: ReturnType<typeof usePendingReply>; storage: string
  placement?: ChatPlacement
  current: Session
  copy: typeof zh
  busy: boolean
  onBack: () => void
  onTurn: (action: Action, text?: string) => Promise<boolean>
}) {
  const [text, setValue] = useState(() => savedScene(storage).slice(0, 1500))
  function setText(value: string) {
    clearError()
    setValue(value)
    saveScene(storage, value)
  }
  useEffect(() => {
    if (!busy && current.state.turns.at(-1)?.text === text.trim() && !savedScene(storage)) setValue('')
  }, [busy, storage])
  const { mode: currentMode, turns } = current.state
  const name = current.entry && sceneActor(work, placement?.displayName(current.entry.characterName) ?? current.entry.characterName, locale)
  const speakTo = name ? copy.speakTo.replace('{name}', name) : copy.question
  const acting = currentMode === 'acting' && !current.revisionChanged
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!text.trim() || busy) return
    void onTurn('speak', text.trim()).then(sent => { if (sent) setText('') })
  }
  const composer = <form className="scene-compose" onSubmit={submit}>
    <div className={placement ? 'wc-fan-input' : 'conversation-input'}>
      <label>
        <textarea rows={2} aria-label={speakTo} placeholder={speakTo}
          onKeyDown={submitOnEnter} value={reply.message ? '' : text} maxLength={1500} onChange={event => setText(event.target.value)} disabled={busy}/>
      </label>
      <div className="episode-roleplay-actions">
        {placement?.switcher}
        <button className="ui-btn episode-roleplay-enter" aria-label={copy.send} disabled={busy || !text.trim()}>↑</button>
      </div>
    </div>
  </form>
  const url = new URL(location.origin + (location.pathname.includes('/anime/') ? '/' + locale + '/anime/' : '/work/') +
    encodeURIComponent(work) + '/chapter/' + encodeURIComponent(chapter))
  url.searchParams.set('roleplay', '1')
  if (current.entry) url.searchParams.set('roleScene', current.entry.id)
  if (revision) url.searchParams.set('latestRevision', String(revision))
  url.hash = 'episode-roleplay'
  return <SceneStage work={work} chapter={chapter} locale={locale} storage={storage} embedded={placement?.world}
    label={current.entry?.label || copy.oldSession} name={current.entry?.characterName || name || copy.fan} opening={current.opening || current.entry?.opening || ''}
    prompt={current.entry?.prompt || ''} share={current.revisionChanged ? undefined : url.href}
    identity={current.entry?.readerIdentity ? copy.identity.replace('{name}', current.entry.readerIdentity) : copy.self}
    draft={text} busy={busy} pending={reply} onDraft={setText} canSpeak={acting} started={turns.length > 0}
    header={<button type="button" disabled={busy} onClick={onBack}>{copy.chooseScene}</button>}>
    <div className="episode-roleplay-turns" role="log" aria-live="polite">
      {turns.filter(item => item.text || item.answer).map(item => <div key={item.id}>
        {item.text && <p><strong>{copy.reader}</strong>{' '}{item.text}</p>}
        {item.answer && <p lang={explorationResponseLocale(item.locale) ?? (item.locale === 'zh' ? 'zh-CN' : undefined)} className={placement && item.mode === 'acting' ? 'wc-fan-reply' : undefined}>
          {placement && item.mode === 'acting' && <CharacterAvatar name={name || copy.fan} portrait={placement.people.find(p => p.name === name)?.portrait} size={26}/>}
          <strong>{name ?? copy.fan}</strong>
          {' '}<span className="wc-roleplay-text">{item.answer}</span></p>}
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
      {acting && (placement?.dock ? createPortal(composer, placement.dock) : composer)}
      {!!current.id && currentMode !== 'ended' && <div className="episode-roleplay-actions episode-roleplay-tools">
        {acting ? <>
          <button type="button" className="ui-btn" disabled={busy} onClick={() => void onTurn('verify')}>{copy.verification}</button>
          <button type="button" className="ui-btn" disabled={busy} onClick={() => void onTurn('predict')}>{copy.analyze}</button>
        </> : <button type="button" className="ui-btn" disabled={busy} onClick={() => void onTurn('resume')}>
          {copy.resume.replace('{name}', name ?? copy.fan)}
        </button>}
        <button type="button" className="ui-btn" disabled={busy} onClick={() => void onTurn('exit')}>{copy.exit}</button>
      </div>}
    </>}
  </SceneStage>
}

function failure(error: unknown, copy: typeof zh) {
  if (!(error instanceof ReaderRequestError)) return copy.error
  if (isCreditError(error)) return copy.credit
  if (error.status === 429) return copy.quota
  if (error.code === 'turn_in_progress') return copy.conflict
  if (error.code === 'revision_changed' || error.status === 404) return copy.revised
  return copy.error
}

export function EpisodeRoleplay({ work, chapter, title, locale = 'zh', loginPath = '/login', isolated = false, placement }: {
  work: string; chapter: string; title?: string; locale?: Locale; loginPath?: string; isolated?: boolean; placement?: ChatPlacement
}) {
  const account = useAccount()
  const reader = account && account !== 'error' && !account.pending ? account.id : undefined
  const path = 'roleplay/' + encodeURIComponent(work) + '/' + encodeURIComponent(chapter)
  return <EpisodeRoleplayPanel title={title} key={JSON.stringify([path, reader, locale, placement?.character])} path={path} accountReady={account === null || Boolean(reader)} reader={reader} locale={locale} loginPath={loginPath} isolated={isolated} placement={placement} />
}

function EpisodeRoleplayPanel({ path, reader, accountReady, locale, loginPath, isolated, placement, title }: { title?: string; accountReady: boolean; placement?: ChatPlacement; path: string; reader?: string; locale: Locale; loginPath: string; isolated: boolean }) {
  const copy = labels[locale]
  const [available, setAvailable] = useState<Status | null>()
  const [data, setData] = useState<Episode>()
  const [reading, setReading] = useState(Boolean(reader))
  const [active, setActive] = useState<Session>()
  const [choosing, setChoosing] = useState(false)
  const [staged, setStaged] = useState<Entry>()
  const [retry, setRetry] = useState<() => void>()
  const [work, chapter] = path.split('/').slice(1)
  const query = new URLSearchParams(typeof location === 'undefined' ? '' : location.search)
  const requested = isolated ? query.get('roleScene') : null
  const entries = roleplayEntries(data?.entries, placement?.character)
  const initial = requested ? entries.find(item => item.id === requested) : entries.length === 1 ? entries[0] : undefined
  const requestedRevision = query.get('latestRevision')
  const invalidInvite = Boolean(isolated && data?.watched && requested !== null && (
    !requested || query.getAll('roleScene').length !== 1 || !initial ||
    (requestedRevision !== null && (query.getAll('latestRevision').length !== 1 || requestedRevision !== String(data.revision)))))
  const selected = staged ?? (!invalidInvite && !choosing && (isolated || placement?.character) && query.get('continue') !== '1' ? initial : undefined)
  const preview: Session | undefined = selected && data?.watched ? {
    id: '', entry: selected, opening: selected.opening, state: { mode: 'acting', turns: [] }, revisionChanged: false,
  } : undefined
  const current = active ?? preview
  const storage = JSON.stringify(['folio.scene', path, reader, locale, data?.revision, current?.entry?.id])
  const restored = useRef(false)
  useEffect(() => {
    if (!data?.watched || !selected || choosing || restored.current || active) return
    restored.current = true
    const last = data.sessions?.find(item => item.scene === selected.id)
    if (last) resumeSession(last.id)
  }, [data, selected, choosing, active])
  const reply = usePendingReply()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { t } = useMessages()
  const [creditsExhausted, setCreditsExhausted] = useState(false)
  const [signIn, setSignIn] = useState(false)
  const retries = useRef<{ key: string; id: string }>(undefined)
  const pending = useRef(false)
  const activeRoom = useRef('')

  useEffect(() => {
    const request = new AbortController()
    void read(path + '/status', status, { signal: request.signal }).then(current => {
      setAvailable(current)
      if (current.status === 'aired' && reader) {
        return read(path, episode, { reader, signal: request.signal }).then(setData)
      }
    }).catch(() => {
      if (!request.signal.aborted) setAvailable(status => status ?? null)
    }).finally(() => {
      if (!request.signal.aborted) setReading(false)
    })
    return () => request.abort()
  }, [path, reader])

  const report = placement?.onCatalog
  const chapterSlug = placement?.chapter
  useEffect(() => {
    if (report && chapterSlug) report({ chapter: chapterSlug, available: available?.status === 'aired' &&
      (!data?.watched || Boolean(data.entries?.length || data.sessions?.length || Object.values(data.editorial ?? {}).some(items => items.length))),
      names: [...new Set(data?.entries?.map(item => item.characterName) ?? [])] })
  }, [report, chapterSlug, available, data])

  if (!available) return isolated && <section className="episode-roleplay" id="episode-roleplay">
    <p role="status">{available === null ? copy.unavailable : copy.busy}</p>
  </section>

  async function run<T>(next: () => Promise<T>, apply: (result: T) => void, again?: () => void) {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    setRetry(undefined)
    setError('')
    try {
      apply(await next())
      retries.current = undefined
      return true
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return false
      if (err instanceof ReaderRequestError && err.status === 401) {
        setSignIn(true)
        setActive(undefined)
        setData(undefined)
      } else {
        if (again && !(err instanceof ReaderRequestError && [404, 409, 429].includes(err.status))) setRetry(() => again)
        setCreditsExhausted(isCreditError(err))
        setError(failure(err, copy))
      }
      return false
    } finally {
      reply.finish()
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
    activeRoom.current = ''
    setChoosing(true)
    setStaged(scene)
    setActive(undefined)
    setError('')
    setRetry(undefined)
  }

  async function send(action: Action, text = '') {
    if (!current || pending.current) return false
    let sessionId = activeRoom.current || current.id
    return run(async () => {
      const signal = reply.begin(action === 'speak' ? text : '')
      if (!sessionId && current.entry) {
        const scene = current.entry
        const created = await read(path + '/sessions', session, { reader, signal, body: {
          id: requestID('scene/' + scene.id), scene: scene.id, readerIdentity: scene.readerIdentity ?? '',
        } })
        signal.throwIfAborted()
        if (created.revisionChanged || created.entry?.id !== scene.id) throw new ReaderRequestError('', 409, 'revision_changed')
        sessionId = created.id
        activeRoom.current = sessionId
        setActive(created)
      }
      const target = path + '/sessions/' + sessionId
      const result = await read(target, session, { reader, signal, body: {
        id: requestID(JSON.stringify([target, action, text, locale])), action, text, locale,
      } })
      signal.throwIfAborted()
      if (result.id !== sessionId) throw new ReaderRequestError('', 409, 'revision_changed')
      return result
    }, result => {
      if (action === 'speak') saveScene(storage, '')
      setActive(result)
    }, () => void send(action, text))
  }

  function back() {
    setChoosing(true)
    activeRoom.current = ''
    setStaged(undefined)
    void run(() => read(path, episode, { reader }), next => { setActive(undefined); setData(next) })
  }

  const currentEntries = entries
  const history = data?.watched && new URLSearchParams(location.search).get('continue') === '1'
    ? data.sessions?.filter(item => currentEntries.some(entry => entry.id === item.scene)) : undefined
  const workTitle = title || (locale === 'zh' || !/[㐀-鿿]/u.test(available.title ?? '') ? available.title : undefined)
  const episodeLabel = copy.episode.replace('{n}', String(available.episode))
  const standaloneEntries = currentEntries.filter(entry => !data?.editorial?.commentary?.some(comment => comment.sceneId === entry.id))

  function resumeSession(id: string) {
    activeRoom.current = ''
    void run(async () => {
      const result = await read(path + '/sessions/' + id, session, { reader })
      const expected = data?.sessions?.find(item => item.id === id)
      if (result.id !== id || result.entry?.id !== expected?.scene) throw new ReaderRequestError('', 409, 'revision_changed')
      return result
    }, setActive, () => resumeSession(id))
  }

  if (invalidInvite) return <section id="episode-roleplay" className="episode-roleplay">
    <p role="status">{copy.revised}</p><a href={location.pathname + '?roleplay=1#episode-roleplay'}>{copy.chooseScene}</a>
  </section>
  return (
    <section className="episode-roleplay" id="episode-roleplay" aria-labelledby="episode-roleplay-heading">
      <h2 id="episode-roleplay-heading">{data?.watched
        ? <>{workTitle && <>{workTitle} </>}{episodeLabel}</>
        : copy.heading}</h2>
      {!data?.watched && <p className="episode-roleplay-meta">
        {workTitle && <span>{workTitle}</span>} <span>{episodeLabel}</span> <span>{copy[available.status]}</span>
      </p>}
      {data?.watched && !current && <p className="episode-roleplay-notice">{copy.entryNotice}</p>}
      {available.status === 'aired' && !data?.watched && !signIn &&
        <button className="ui-btn episode-roleplay-enter" type="button" disabled={busy || reading || !accountReady} onClick={() => void confirm()}>{copy.confirm}</button>}
      {signIn && <a className="ui-btn" href={loginPath + '?returnTo=' + encodeURIComponent(location.pathname + location.search + '#episode-roleplay')}>
        {copy.login}
      </a>}
      {current && (!placement?.character || current.entry?.characterName === placement.character) ? <>
        <SceneChat revision={data?.revision} clearError={() => { setRetry(undefined); setError('') }}
          work={work} chapter={chapter} locale={locale} reply={reply} storage={storage} onBack={back}
          key={storage} current={current} copy={copy} busy={busy} onTurn={send} placement={placement} />
      </> : data?.watched && <>
        {Boolean(history?.length) && <section className="episode-roleplay-recent">
          <h3>{copy.previousChats}</h3>
          {history?.map(item => {
            const entry = currentEntries.find(entry => entry.id === item.scene)
            return <div className="episode-roleplay-actions" key={item.id}><span>{entry?.label || entry?.characterName}</span>
              <button className="ui-btn" type="button" disabled={busy} onClick={() => resumeSession(item.id)}>{copy.resumeSession}</button>
            </div>
          })}
        </section>}
        {reader && <EpisodeReveal path={path} reader={reader} copy={copy} />}
        {data.editorial && <EditorialNotes notes={data.editorial} copy={copy} entries={currentEntries} sessions={data.sessions ?? []}
          busy={busy} displayName={placement?.displayName ?? (name => name)} onEnter={start} onResume={resumeSession}
          predictions={reader && data.revision && data.editorial.predictions?.length ? <EpisodeGuess key={data.revision}
            path={path} reader={reader} revision={data.revision} predictions={data.editorial.predictions} copy={copy} /> : undefined} />}
        {standaloneEntries.map(scene => <div className="episode-roleplay-entry" key={scene.id}>
          <div><h3>{scene.label || (placement?.displayName(scene.characterName) ?? scene.characterName)}</h3>
            {scene.label && scene.label !== (placement?.displayName(scene.characterName) ?? scene.characterName) && <p>{(placement?.displayName(scene.characterName) ?? scene.characterName)}</p>}
            {scene.readerIdentity && <p>{copy.identity.replace('{name}', scene.readerIdentity)}</p>}
          </div>
          {scene.prompt && <p className="episode-roleplay-question">{scene.prompt}</p>}
          <button className="ui-btn episode-roleplay-enter" type="button" disabled={busy}
            onClick={() => void start(scene)}>{copy.enterAs.replace('{name}', (placement?.displayName(scene.characterName) ?? scene.characterName))}</button>
          {data.sessions?.filter(item => item.scene === scene.id).slice(0, 1).map(previous =>
            <button key={previous.id} className="ui-btn" type="button" disabled={busy}
              onClick={() => resumeSession(previous.id)}>{copy.resumeSession}</button>)}
        </div>)}
      </>}
      {busy && !reply.message && <p role="status">{copy.busy}</p>}
      {error && <p role="alert">{error} {retry && !creditsExhausted && <button type="button" disabled={busy} onClick={retry}>{sceneCopy[locale].retry}</button>} {creditsExhausted && <><ReaderLink className="ui-btn" href="/me#membership">{t('workChat.upgrade')}</ReaderLink> <ReaderLink href="/me#balance">{t('workChat.balance')}</ReaderLink></>}</p>}
    </section>
  )
}

export function EpisodeRoleplayPage({ work, chapter, title, locale = 'zh', loginPath }: {
  work: string; chapter: string; title?: string; locale?: Locale; loginPath?: string
}) {
  return <main className="column episode-roleplay-page">
    <EpisodeRoleplay work={work} chapter={chapter} title={title} locale={locale} loginPath={loginPath} isolated />
    <a href={loginPath?.endsWith('/login') ? loginPath.slice(0, -'login'.length) : '/'}>{labels[locale].back}</a>
  </main>
}
