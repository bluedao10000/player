import { siteOrigin } from '../../site'
import { ReadingStatistics } from '../analytics/preferences'
import { AnswerShare, shareExcerpt } from './answer-share'
import { track } from '../analytics/events'
import { CommunityLink } from '../post/community'
import { Speaker } from './conversation'
import { explorationSessionId } from '@anime/shared/exploration'
import type { CharacterCard } from '@anime/shared/knowledge'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { submitOnEnter } from './chat-composer'
import { readRoleplayWorkContext, type RoleplayWorkContext } from './episode-roleplay-context'
import { episodeRoleplayHref, roleplayChapterHref, roleplaySlug, sharedRoleplayHref, type EpisodeRoleplayTarget } from './episode-roleplay-links'
import { ensureGuestSession, isGuestTrialError, isCreditError, ReaderRequestError, refresh, request, useAccount } from '../reader/account'
import './episode-roleplay.css'

type Locale = 'zh' | 'en' | 'ja' | 'ko'
type Mode = 'acting' | 'checking' | 'analysis' | 'ended'
type Action = 'speak' | 'verify' | 'predict' | 'resume' | 'exit'

type Entry = { id: string; character?: string; characterName: string; readerIdentity?: string; label: string; prompt: string; opening?: string }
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
type Status = { title?: string; workTitle?: string; episode: number; status: 'scheduled' | 'aired'; revision?: number }
type Summary = { id: string; scene: string; resumable?: boolean }
type Episode = Status & { watched: boolean; entries?: Entry[]; editorial?: Editorial; sessions?: Summary[] }
type Turn = { id: string; text?: string; answer?: string; mode: Mode; locale?: string }
type Session = { id: string; scene?: string; revision?: number; state: { mode: Mode; turns: Turn[] }; entry?: Entry; opening?: string; evidence?: Evidence[]; predictions?: Prediction[]; revisionChanged: boolean }

const zh = {
  entryNotice: '同人演绎 · 可回看原作', enterAs: '找{name}聊聊', hype: '燃点', heartbreak: '意难平',
  guess: '留下我的猜想', guessNote: '想记下什么？（可选）',
  saveGuess: '保存猜想', guessSaved: '已记下你的猜想', myReveal: '上集我的猜想', personalError: '暂时无法读取你的猜想。',
  saveError: '暂时无法保存猜想，请重试。', guessClosed: '下集已经播出，猜想已截止。',
  unavailable: '这集角色场景暂未开放。', back: '返回首页',
  heading: '分集角色对话', episode: '第 {n} 集', scheduled: '待播出', aired: '已播出',
  confirm: '看完了，开始聊', login: '登录后开始', loginContinue: '登录继续聊', fan: '同人演绎', identity: '这次，你是 {name}',
  readEpisode: '看本集', workPage: '查看作品', episodeScenes: '选择本集场景', backEpisode: '返回本集', retry: '重试',
  confirmAgain: '本集对话已更新，请确认当前版本。', earlierEpisodes: '此前各集',
  newChat: '开始新对话', roleHeading: '角色对话', readEarlier: '阅读',
  self: '这次就做你自己', resumeSession: '接着上次聊', previousChats: '你的对话', oldSession: '旧场景', chooseScene: '换一幕聊聊',
  predictions: '你猜下集会怎样？', comments: '这一集最想聊的一幕', facts: '这集发生了什么', followups: '上集猜测回看',
  support: '我为什么这么猜', counterpoint: '不过，有个地方说不通', watch: '下集留意一下', confirmed: '还真是这样！', refuted: '这回猜错了', open: '这集还没揭晓',
  verification: '回看这一幕', verifyBody: '刚才那句是角色演绎。',
  noEvidence: '这一幕还没找到能回看的片段。', originalLine: '原文', analyze: '聊聊下集的线索', roleMode: '角色演绎', speakTo: '想对{name}说什么？',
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
    heading: 'Episode conversation', episode: 'Episode {n}', scheduled: 'Upcoming', aired: 'Aired',
    confirm: 'I’ve watched it. Let’s talk', login: 'Sign in to start', loginContinue: 'Sign in to continue', fan: 'Fan dramatization', identity: 'Play as {name}',
    readEpisode: 'Read this episode', workPage: 'View series', episodeScenes: 'Choose an episode scene', backEpisode: 'Back to this episode', retry: 'Try again',
    confirmAgain: 'The conversation has changed. Confirm the current version to continue.', earlierEpisodes: 'Earlier episodes',
    newChat: 'Start a new chat', roleHeading: 'Character conversation', readEarlier: 'Read',
    self: 'Talk as yourself', resumeSession: 'Open previous chat', previousChats: 'Your chats', oldSession: 'Earlier scene', chooseScene: 'Back to scenes',
    predictions: 'What might happen next?', comments: 'The moment we want to talk about', facts: 'What happened', followups: 'Revisiting last episode’s predictions',
    support: 'Why I think so', counterpoint: 'One thing doesn’t add up', watch: 'Keep an eye on this next time', confirmed: 'We called it!', refuted: 'That guess was off', open: 'This episode hasn’t answered it yet',
    verification: 'Revisit this scene', verifyBody: 'That last line was improvised in character.',
    noEvidence: 'We don’t have a link back to this scene yet.', originalLine: 'Original text', analyze: 'Think about next time', roleMode: 'Roleplay', speakTo: 'What do you want to say to {name}?',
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
    heading: 'エピソードの会話', episode: '第{n}話', scheduled: '配信予定', aired: '配信済み',
    confirm: '見終えたので話す', login: 'ログインして始める', loginContinue: 'ログインして続きを話す', fan: '二次創作', identity: '{name}として話す',
    readEpisode: '本編を読む', workPage: '作品を見る', episodeScenes: 'この話の場面を選ぶ', backEpisode: 'この話に戻る', retry: '再試行',
    confirmAgain: '会話が更新されました。現在のバージョンを確認してください。', earlierEpisodes: '前のエピソード',
    newChat: '新しい会話を始める', roleHeading: 'キャラクターと話す', readEarlier: '読む',
    self: '自分として話す', resumeSession: '前回の会話を開く', previousChats: 'これまでの会話', oldSession: '以前の場面', chooseScene: '場面一覧に戻る',
    predictions: '次回の展開を予想', comments: '今回語りたい場面', facts: '今回描かれたこと', followups: '前回の予想を振り返る',
    support: 'こう予想した理由', counterpoint: 'でも、気になる点', watch: '次回はここに注目', confirmed: '予想どおり！', refuted: '今回は外れた', open: '今回はまだ分からない',
    verification: 'この場面を振り返る', verifyBody: 'さっきのセリフは、キャラクターになりきって作ったものです。',
    noEvidence: 'この場面を見返せるリンクはまだありません。', originalLine: '原文', analyze: '次回の手がかりを考える', roleMode: 'ロールプレイ', speakTo: '{name}に何を伝えたいですか？',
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
    heading: '회차 대화', episode: '제{n}화', scheduled: '공개 예정', aired: '공개됨',
    confirm: '다 봤어요. 대화 시작', login: '로그인하고 시작하기', loginContinue: '로그인하고 대화 계속하기', fan: '팬 창작', identity: '{name}(으)로 대화',
    readEpisode: '이 회차 읽기', workPage: '작품 보기', episodeScenes: '이 회차의 장면 선택', backEpisode: '이 회차로 돌아가기', retry: '다시 시도',
    confirmAgain: '이 회차의 대화가 업데이트되었습니다. 현재 버전을 확인하세요.', earlierEpisodes: '이전 회차',
    newChat: '새 대화 시작', roleHeading: '캐릭터와 대화', readEarlier: '읽기',
    self: '나로서 대화', resumeSession: '이전 대화 열기', previousChats: '내 대화', oldSession: '이전 장면', chooseScene: '장면 목록으로',
    predictions: '다음 회차 전개 예상', comments: '이번 회차에서 이야기를 나누고 싶은 장면', facts: '이번 회차에 일어난 일', followups: '지난 회차 예상 돌아보기',
    support: '이렇게 생각한 이유', counterpoint: '그래도 걸리는 한 가지', watch: '다음 회차에서 살펴볼 것', confirmed: '정말 그랬어요!', refuted: '이번엔 예상이 빗나갔어요', open: '이번 회차에도 답은 안 나왔어요',
    verification: '이 장면 다시 보기', verifyBody: '방금 대사는 역할극으로 만든 말이에요.',
    noEvidence: '아직 이 장면을 다시 볼 수 있는 링크가 없어요.', originalLine: '원문', analyze: '다음 회차 단서 살펴보기', roleMode: '역할극', speakTo: '{name}에게 어떤 말을 하고 싶으신가요?',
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
    (value.character === undefined || roleplaySlug(value.character)) &&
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
    (value.workTitle === undefined || typeof value.workTitle === 'string')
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
    (value.scene === undefined || roleplaySlug(value.scene)) && (value.revision === undefined || validRevision(value.revision)) &&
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
      <a href={anchor.url}>{anchor.label}</a>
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
    {error === 'load' && <p role="status">{copy.personalError} <button className="ui-btn" type="button" onClick={() => {
      setError('')
      setLoadAttempt(attempt => attempt + 1)
    }}>{copy.retry}</button></p>}
    {error === 'save' && <p role="status">{copy.saveError}</p>}
  </>
}

function EpisodeReveal({ path, reader, copy }: { path: string; reader: string; copy: typeof zh }) {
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
      <Sources anchors={item.evidence} copy={copy} />
    </article>)}
  </section>
}

export type RoleplayCatalog = { chapter: string; available: boolean; names: string[] }
type ChatPlacement = {
  people: CharacterCard[]
  switcher: ReactNode
  dock: HTMLDivElement | null
  character?: string
  onCatalog: (catalog: RoleplayCatalog) => void
  chapter: string
}

export function roleplayEntries(entries: Entry[] = [], character?: string) {
  return character ? entries.filter(item => item.characterName === character) : entries
}

function ShareScene({ href }: { href: string }) {
  const [copyState, setCopyState] = useState<'copied' | 'manual'>()
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(href)
      setCopyState('copied')
    } catch { setCopyState('manual') }
  }
  async function shareLink() {
    try {
      await navigator.share({ url: href })
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) await copyLink()
    }
  }
  return <div className="episode-roleplay-actions">
    <button className="ui-btn episode-roleplay-tool" type="button" onClick={() => void copyLink()}>复制场景链接</button>
    {typeof navigator !== 'undefined' && typeof navigator.share === 'function' &&
      <button className="ui-btn episode-roleplay-tool" type="button" onClick={() => void shareLink()}>分享场景</button>}
    {copyState === 'copied' && <span role="status">已复制场景链接</span>}
    {copyState === 'manual' && <input aria-label="场景分享链接" value={href} readOnly onFocus={event => event.target.select()} />}
  </div>
}

function SceneChat({ card, current, scene, copy, busy, onBack, onTurn, placement, draftText, notice, onDraftChange, shareHref, backLabel, backHref, previous }: {
  draftText?: string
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
  copy: typeof zh
  busy: boolean
  onBack: () => void
  onTurn: (action: Action, text?: string) => Promise<boolean>
}) {
  const turns = current?.state.turns ?? []
  const currentMode = current?.state.mode ?? 'acting'
  const text = draftText ?? (turns.some(item => item.text) ? '' : scene.prompt)
  const opening = current?.opening ?? scene.opening
  const log = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (turns.length) log.current?.lastElementChild?.scrollIntoView({ block: 'nearest' })
  }, [turns.length])
  const name = scene.characterName
  const speakTo = copy.speakTo.replace('{name}', name)
  const acting = currentMode === 'acting' && !current?.revisionChanged
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!text.trim() || busy) return
    void onTurn('speak', text.trim())
  }
  const composer = <form onSubmit={submit}>
    {notice}
    <div className={placement ? 'wc-fan-input' : 'conversation-input'}>
      <label>
        <textarea rows={2} aria-label={speakTo} placeholder={speakTo}
          onKeyDown={placement ? submitOnEnter : undefined} value={text} maxLength={1500}
          onChange={event => onDraftChange(event.target.value)} disabled={busy}/>
      </label>
      <div className="episode-roleplay-actions">
        {placement?.switcher}
        <button className="ui-btn episode-roleplay-enter" aria-label={copy.send} disabled={busy || !text.trim()}>↑</button>
      </div>
    </div>
  </form>
  return <>
    <header className="episode-roleplay-session-head">
      <h3>{scene.label || name}</h3>
      {backHref ? <a className="ui-btn episode-roleplay-tool" href={backHref}>{backLabel}</a> :
        <button className="ui-btn episode-roleplay-tool" type="button" disabled={busy} onClick={onBack}>{backLabel ?? copy.chooseScene}</button>}
    </header>
    {shareHref && !current?.revisionChanged && <ShareScene href={shareHref} />}
    {previous}
    <p>{scene.readerIdentity ? copy.identity.replace('{name}', scene.readerIdentity) : copy.self}</p>
    {opening && <div className="episode-roleplay-bubble">
      <strong>{name}</strong><p>{opening}</p>
    </div>}
    <div ref={log} className="episode-roleplay-turns" role="log" aria-live="polite">
      {turns.filter(item => item.text || item.answer).map(item => <div key={item.id}>
        {item.text && <p className="conversation-reader" aria-label={copy.reader}>{item.text}</p>}
        {item.answer && <>
          <Speaker name={name} mode={copy.roleMode}/>
          <p lang={item.locale} className="wc-roleplay-text">{item.answer}</p>
          {card && shareHref && item.mode === 'acting' && !current?.revisionChanged && (!item.locale || item.locale === 'zh') &&
            <AnswerShare {...card} speaker={name} question={item.text} excerpt={shareExcerpt(item.answer)}
              sharePath={shareHref.slice(siteOrigin.length)}/>}
        </>}
      </div>)}
    </div>
    {current?.revisionChanged ? <p role="status">{copy.revised}</p> : <>
      {currentMode === 'checking' && <section>
        <h4>{copy.verification}</h4><p>{copy.verifyBody}</p>
        {current?.evidence?.length ? <Sources anchors={current.evidence} copy={copy} /> : <p>{copy.noEvidence}</p>}
      </section>}
      {currentMode === 'analysis' && <section>
        <h4>{copy.predictions}</h4>
        {current?.predictions?.length ? <Predictions items={current.predictions} copy={copy} /> : <p>{copy.noPredictions}</p>}
      </section>}
      {currentMode === 'ended' && <p role="status">{copy.ended}</p>}
      {current && currentMode !== 'ended' && <div className="episode-roleplay-actions episode-roleplay-tools">
        {acting ? <>
          <button type="button" className="ui-btn" disabled={busy} onClick={() => void onTurn('verify')}>{copy.verification}</button>
          <button type="button" className="ui-btn" disabled={busy} onClick={() => void onTurn('predict')}>{copy.analyze}</button>
        </> : <button type="button" className="ui-btn" disabled={busy} onClick={() => void onTurn('resume')}>
          {copy.resume.replace('{name}', name)}
        </button>}
        <button type="button" className="ui-btn" disabled={busy} onClick={() => void onTurn('exit')}>{copy.exit}</button>
      </div>}
      {acting && (placement?.dock ? createPortal(composer, placement.dock) : composer)}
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

type Invitation = { scene: string; prompt: string }
type Draft = { id: string; text: string; requestId?: string }
type Problem = 'invalid' | 'stale' | 'unavailable' | 'network' | 'restore'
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
      return { id: value.id, text: value.text.slice(0, 1500),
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

export function EpisodeRoleplay({ work, chapter, chapterHref = roleplayChapterHref(work, chapter), invitation, locale = 'zh', loginPath = '/login', isolated = false, placement, target = wholeEpisode }: {
  work: string; chapter: string; chapterHref?: string; locale?: Locale; loginPath?: string; isolated?: boolean
  invitation?: Invitation; placement?: ChatPlacement; target?: EpisodeRoleplayTarget
}) {
  const account = useAccount()
  const reader = account && account !== 'error' ? account.id : undefined
  const [expired, setExpired] = useState<{ path: string; reader?: string }>()
  const path = 'roleplay/' + encodeURIComponent(work) + '/' + encodeURIComponent(chapter)
  return <EpisodeRoleplayPanel key={JSON.stringify([path, reader, target, invitation, placement?.character])}
    work={work} chapter={chapter} chapterHref={chapterHref} invitation={invitation} path={path} accountReady={account === null || Boolean(reader)}
    accountError={account === 'error'} reader={reader}
    locale={locale} loginPath={loginPath} isolated={isolated} placement={placement} target={target}
    signIn={expired?.path === path && (!reader || expired.reader === reader)} onSignIn={() => setExpired({ path, reader })} />
}

function EpisodeRoleplayPanel({ work, chapter, chapterHref, invitation, path, reader: accountId, accountReady, accountError,
  locale, loginPath, isolated, placement, target, signIn, onSignIn }: {
  work: string; chapter: string; chapterHref: string; invitation?: Invitation; path: string; reader?: string
  accountReady: boolean; accountError: boolean; locale: Locale; loginPath: string; isolated: boolean
  placement?: ChatPlacement; target: EpisodeRoleplayTarget; signIn: boolean; onSignIn: () => void
}) {
  const copy = labels[locale]
  const workHref = '/work/' + encodeURIComponent(work)
  const catalogHref = episodeRoleplayHref(chapterHref)
  const draftKey = 'folio.' + path
  const scoped = target.kind === 'character' || target.kind === 'scene'
  const scope = scoped ? JSON.stringify(target) : invitation ? JSON.stringify(invitation) : placement?.character ?? ''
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
  const [available, setAvailable] = useState<Status>()
  const [workContext, setWorkContext] = useState<RoleplayWorkContext>()
  const [problem, setProblem] = useState<Problem | undefined>(target.kind === 'invalid' ? 'invalid' : undefined)
  const [data, setData] = useState<Episode>()
  const [reading, setReading] = useState(true)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [active, setActive] = useState<Session>()
  const [selectedScene, setSelectedScene] = useState<string>()
  const [choosing, setChoosing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [retryAction, setRetryAction] = useState<() => void>()
  const [creditsExhausted, setCreditsExhausted] = useState(false)

  async function loadStatus(signal?: AbortSignal) {
    const current = await read(path + '/status', status, { signal })
    signal?.throwIfAborted()
    setAvailable(current)
    if (current.status === 'aired' && expected.current !== undefined && current.revision !== expected.current) {
      if (scoped || aligned.current || current.revision === undefined) throw changedRevision()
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

  function eligibleEntries(next?: Episode) {
    if (!next?.watched) return []
    const entries = entriesForTarget(roleplayEntries(next.entries, placement?.character), target)
    if (!invitation) return entries
    const matches = entries.filter(entry => invitation.scene
      ? entry.id === invitation.scene
      : entry.characterName === invitation.prompt.split(/[，,]/, 1)[0])
    return matches.length === 1 ? matches : []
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
      let current = await loadStatus(signal)
      if (signal.aborted) return
      const saved = restoreDraft.current ? savedRoleplayDraft(draftKey, scope) : undefined
      if (!accountReady || current.status !== 'aired') return
      if (!accountId && saved && !guest.current) onSignIn()
      let next: Episode
      try {
        // A visitor may already have an authenticated guest cookie in another tab.
        next = await read(path, episode, { reader: accountId, signal })
      } catch (error) {
        if (!accountId && error instanceof ReaderRequestError && error.status === 401) {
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
      const original = accountId ? saved : undefined
      if (original && !next.watched) throw new ReaderRequestError('', 409, 'draft_not_claimed')
      const entries = eligibleEntries(next)
      const previous = original ? next.sessions?.find(item => item.id === original.id) :
        !choosing && (isolated || placement?.character) && entries.length === 1
          ? next.sessions?.find(item => item.resumable !== false && item.scene === entries[0].id) : undefined
      if (original && previous && (previous.resumable === false || !entries.some(scene => scene.id === previous.scene))) throw changedRevision()
      const id = original?.id ?? previous?.id
      if (!id) return
      let restored: Session
      try {
        restored = await read(path + '/sessions/' + id, session, { reader: accountId, signal })
      } catch (error) {
        if (error instanceof ReaderRequestError && error.status === 404) {
          if (original) throw new ReaderRequestError('', 409, 'draft_not_claimed')
          if (!signal.aborted) setData({ ...next, sessions: next.sessions?.filter(item => item.id !== id) })
          return
        }
        throw error
      }
      if (signal.aborted) return
      checkSession(restored, entries)
      if (restored.id !== id) throw changedRevision()
      if (saved?.id === id) {
        storedDraft.current = true
        setDraft(saved)
        if (saved.requestId) retries.current = { key: turnKey(restored.id, 'speak', saved.text.trim()), id: saved.requestId }
      }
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
      (!data?.watched || Boolean(data.entries?.length || data.sessions?.length || Object.values(data.editorial ?? {}).some(items => items.length))),
      names: [...new Set(data?.entries?.map(item => item.characterName) ?? [])] })
  }, [report, chapterSlug, available, data])

  const alternate = () => {
    if (typeof window === 'undefined') {
      const query = new URLSearchParams({ explore: '1', chapter, mode: 'analysis' })
      return <a href={workHref + '?' + query}>改聊本集剧情</a>
    }
    const url = new URL(location.href)
    url.searchParams.delete('roleScene')
    url.searchParams.set('explore', '1')
    url.searchParams.set('mode', 'analysis')
    return <a href={url.pathname + url.search}>改聊本集剧情</a>
  }

  function loginHref() {
    const query = new URLSearchParams(location.search)
    if (placement && !query.has('session')) query.set('chapter', placement.chapter)
    const returnTo = location.pathname + (query.size ? '?' + query : '') + '#episode-roleplay'
    return loginPath + '?returnTo=' + encodeURIComponent(returnTo)
  }

  function reload() {
    setReading(true)
    setError('')
    setRetryAction(undefined)
    setLoadAttempt(attempt => attempt + 1)
  }

  function recovery({ retry = false, choose = false, workLink = false } = {}) {
    return <nav className="episode-roleplay-actions episode-roleplay-navigation" aria-label={copy.episodeScenes}>
      <a className="ui-btn episode-roleplay-tool" href={chapterHref}>{copy.readEpisode}</a>
      {retry && <button type="button" className="ui-btn" disabled={reading || busy} onClick={reload}>{copy.retry}</button>}
      {choose && <a className="ui-btn episode-roleplay-tool" href={catalogHref}>{copy.episodeScenes}</a>}
      {workLink && <a className="ui-btn episode-roleplay-tool" href={workHref}>{copy.workPage}</a>}
      {invitation && alternate()}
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
      if (isGuestTrialError(err)) {
        setExhausted(err.code === 'guest_trial_exhausted')
        if (err.code === 'guest_trial_exhausted') track('guest_trial_exhausted')
        setTrialMessage(err.message)
      }
      else if (err instanceof ReaderRequestError && err.status === 401) onSignIn()
      else if (err instanceof ReaderRequestError && err.code === 'confirm_again') setError(copy.confirmAgain)
      else if (revisionError(err) || (err instanceof ReaderRequestError && (err.status === 404 || err.code === 'watch_required'))) {
        setActive(undefined)
        setProblem('stale')
      } else {
        setCreditsExhausted(isCreditError(err))
        setError(failure(err, copy))
        if (!isCreditError(err) && !(err instanceof ReaderRequestError && err.status === 429)) setRetryAction(() => retry)
      }
      return false
    } finally {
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

  const currentEntries = eligibleEntries(data)
  const sessions = data?.sessions?.filter(item => item.resumable !== false) ?? []
  const invited = invitation ? currentEntries[0] : undefined
  const defaultScene = !choosing && (isolated || placement?.character) && currentEntries.length === 1 ? currentEntries[0] : undefined
  const staged = currentEntries.find(item => item.id === selectedScene) ?? defaultScene
  const standaloneEntries = scoped ? currentEntries : currentEntries.filter(entry => !data?.editorial?.commentary?.some(comment => comment.sceneId === entry.id))
  const history = data?.watched && !invitation && new URLSearchParams(location.search).get('continue') === '1'
    ? sessions.filter(item => currentEntries.some(entry => entry.id === item.scene)) : undefined

  function start(scene: Entry) {
    setActive(undefined)
    setSelectedScene(scene.id)
    setError('')
    setRetryAction(undefined)
  }

  function writeDraft(next: Draft) {
    storedDraft.current = true
    try { sessionStorage.setItem(draftKey, JSON.stringify({ ...next, scope })) } catch {}
  }

  function turnKey(id: string, action: Action, text: string) {
    return JSON.stringify([id, action, text, locale])
  }

  async function send(action: Action, text = '', current = active) {
    const scene = current?.entry ?? staged
    if (!scene || signIn || (!current && action !== 'speak')) return false
    return run(async () => {
      const reader = await readerForWrite()
      if (!current) {
        const id = requestID('scene/' + scene.id)
        const result = await read(path + '/sessions', session, { reader, body: {
          id, scene: scene.id, readerIdentity: scene.readerIdentity ?? '',
          expectedRevision: expected.current, expectedCharacter: scene.character,
        } })
        if (result.id !== id) throw changedRevision()
        checkSession(result, currentEntries, scene)
        current = result
        setActive(result)
        setDraft({ id, text })
      }
      const sessionID = current.id
      const id = requestID(turnKey(sessionID, action, text))
      try {
        const result = await read(path + '/sessions/' + sessionID, session, { reader, body: { id, action, text, locale } })
        if (result.id !== sessionID) throw changedRevision()
        checkSession(result, currentEntries, scene)
        return result
      } catch (err) {
        if (isGuestTrialError(err) || (err instanceof ReaderRequestError && err.status === 401)) {
          const unsent = action === 'speak' ? text : draft?.id === sessionID ? draft.text : ''
          writeDraft({ id: sessionID, text: unsent, requestId: action === 'speak' ? id : undefined })
        }
        throw err
      }
    }, result => {
      if (action === 'speak') {
        if (result.state.turns.at(-1)?.answer) track('chat_reply')
        setDraft({ id: result.id, text: '' })
        setTrialMessage('')
        storedDraft.current = false
        try {
          if (savedRoleplayDraft(draftKey, scope)?.id === result.id) sessionStorage.removeItem(draftKey)
        } catch {}
      }
      setActive(result)
    }, () => void send(action, text, current))
  }

  function back() {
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
      const result = await read(path + '/sessions/' + id, session, { reader: accountId })
      if (result.id !== id) throw changedRevision()
      checkSession(result, currentEntries, scene)
      return result
    }, setActive, () => resumeSession(id))
  }

  const Heading = isolated ? 'h1' : 'h2'
  const episodeLabel = available && copy.episode.replace('{n}', String(available.episode))
  const publicTitle = workContext?.title || available?.workTitle
  const chatTitle = publicTitle || (data?.watched ? available?.title : undefined)
  const context = episodeLabel && (chatTitle ? chatTitle + ' · ' + episodeLabel : episodeLabel)
  if (problem || !available) {
    if (!isolated && (!problem || problem === 'unavailable')) return null
    const message = problem === 'invalid' ? '这条角色链接不完整。' : problem === 'stale' ? copy.revised :
      problem === 'unavailable' ? copy.unavailable : problem === 'restore' ? '暂时无法接上原对话，草稿仍保存在此浏览器。' :
      '暂时无法加载这集的角色对话。'
    return <section className={'episode-roleplay' + (isolated && !invitation ? ' episode-roleplay-context-page' : ' episode-roleplay-gate')}
      id="episode-roleplay" aria-labelledby="episode-roleplay-heading">
      <Heading id="episode-roleplay-heading">{context || copy.heading}</Heading>
      <p role="status">{reading && !problem ? copy.busy : message}</p>
      {recovery({ retry: Boolean(problem && problem !== 'invalid'), choose: scoped && problem === 'stale', workLink: Boolean(problem) })}
      {!problem && signIn && <a href={loginHref()}>{copy.login}</a>}
    </section>
  }

  const watched = Boolean(data?.watched)
  const current = watched && active?.entry && currentEntries.some(item => item.id === active.entry?.id &&
    item.character === active.entry.character) && (expected.current === undefined || active.revision === expected.current) ? active : undefined
  const scene = current?.entry ?? staged
  const composerKey = current?.id ?? (scene && 'scene/' + scene.id)
  const shareHref = scene && sharedRoleplayHref(work, chapter, current?.revision ?? data?.revision, scene.id, scene.character)
  const notice = (trialMessage || signIn) && <div className="chat-notice" role="status">
    {trialMessage && <span>{trialMessage}</span>}
    <span className="chat-notice-actions"><a href={loginHref()}>{scene || trialMessage ? copy.loginContinue : copy.login}</a>
      {locale === 'zh' && exhausted && trialMessage && !accountId && <CommunityLink trial/>}</span>
  </div>
  const disabled = busy || reading || signIn
  const canConfirm = available.status === 'aired' && !watched && !reading && accountReady && !signIn && !trialMessage
  const hasOtherScenes = scoped && data?.entries?.some(item => !currentEntries.includes(item))
  const hasEditorial = !scoped && !invitation && Object.values(data?.editorial ?? {}).some(items => items.length)
  const unavailableScene = watched && !currentEntries.length && !hasEditorial
  const directBack = isolated && currentEntries.length === 1 && !hasEditorial ? (hasOtherScenes ? catalogHref : chapterHref) : undefined
  const showPublicContext = isolated && !invitation && !watched

  return (
    <section className={'episode-roleplay' + (showPublicContext ? ' episode-roleplay-context-page' : !watched ? ' episode-roleplay-gate' : '')}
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
      </> : <>
        <Heading id="episode-roleplay-heading">{context}</Heading>
        {available.status === 'scheduled' && <p className="episode-roleplay-meta">{copy.scheduled}</p>}
      </>}
      {watched && !scene && <p className="episode-roleplay-notice">{copy.entryNotice}</p>}
      {canConfirm && <div className="episode-roleplay-actions">
        <button className="ui-btn episode-roleplay-enter" type="button" disabled={busy} onClick={confirm}>{copy.confirm}</button>
        {isolated && <a className="ui-btn episode-roleplay-read-entry" href={chapterHref}>{copy.readEpisode}</a>}
      </div>}
      {accountError && !accountReady && <p role="status">暂时无法读取登录状态。 <button type="button" className="ui-btn"
        onClick={() => void refresh()}>{copy.retry}</button></p>}
      {!scene && notice}
      {scene && composerKey ? <SceneChat onBack={back} key={composerKey} current={current} scene={scene}
        draftText={draft?.id === composerKey ? draft?.text : !current && invited ? invitation?.prompt || undefined : undefined}
        card={locale === 'zh' ? { work: publicTitle || scene.label, chapter: '第 ' + available.episode + ' 集' } : undefined}
        shareHref={shareHref} notice={notice} backHref={directBack}
        backLabel={directBack ? (hasOtherScenes ? copy.episodeScenes : copy.readEpisode) :
          currentEntries.length === 1 ? copy.backEpisode : undefined}
        previous={current && directBack ? <button className="ui-btn episode-roleplay-tool" type="button" disabled={disabled}
          onClick={() => start(scene)}>{copy.newChat}</button> :
          !current && sessions.filter(item => item.scene === scene.id).slice(0, 1).map(item =>
            <button key={item.id} className="ui-btn episode-roleplay-tool" type="button" disabled={disabled}
              onClick={() => resumeSession(item.id)}>{copy.resumeSession}</button>)}
        onDraftChange={text => {
          setDraft({ id: composerKey, text })
          setRetryAction(undefined)
          if (current && (storedDraft.current || notice)) writeDraft({ id: current.id, text })
        }} copy={copy} busy={disabled} onTurn={send} placement={placement} />
      : watched && data && <>
        {!invitation && unavailableScene && <p role="status">{scoped ? '这个角色场景暂不可用。' : copy.unavailable}</p>}
        {invitation && !invited && <p>这个角色场景暂不可用。{alternate()}</p>}
        {invited && <div className="conversation-invite">
          <Speaker name={invited.characterName} mode={copy.roleMode}/>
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
        {!scoped && !invitation && accountId && <EpisodeReveal path={path} reader={accountId} copy={copy} />}
        {!scoped && !invitation && data.editorial && <EditorialNotes notes={data.editorial} copy={copy} entries={currentEntries} sessions={sessions}
          busy={disabled} displayName={name => name} onEnter={start} onResume={resumeSession}
          predictions={accountId && data.revision && data.editorial.predictions?.length ? <EpisodeGuess key={data.revision}
            path={path} reader={accountId} revision={data.revision} predictions={data.editorial.predictions} copy={copy} /> : undefined} />}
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
      </>}
      {isolated && !canConfirm && !scene && recovery({ retry: unavailableScene, choose: Boolean(hasOtherScenes),
        workLink: !showPublicContext && (available.status === 'scheduled' || unavailableScene) })}
      {(busy || reading) && <p role="status">{copy.busy}</p>}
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

export function EpisodeRoleplayPage({ work, chapter, chapterHref, locale = 'zh', loginPath, target }: {
  work: string; chapter: string; chapterHref?: string; locale?: Locale; loginPath?: string; target: EpisodeRoleplayTarget
}) {
  return <main className="episode-roleplay-page">
    <EpisodeRoleplay work={work} chapter={chapter} chapterHref={chapterHref} locale={locale} loginPath={loginPath} target={target} isolated />
    {import.meta.env.VITE_FOLIO_ANALYTICS === '1' && <ReadingStatistics/>}
  </main>
}
