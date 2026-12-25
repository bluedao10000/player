import {
  explorationResponseLocale,
  explorationSessionUrl,
  isExplorationMedia,
  isExplorationSequence,
  type ExplorationProcess,
  type ExplorationResearch,
  type ExplorationSession,
  type ExplorationStreamDeltaEvent,
  type ExplorationStreamEvent,
  type ExplorationTurn,
} from '@anime/global-shared/exploration'

type StreamState = {
  turn: ExplorationTurn
  authoritativeAnswer: string
  previewSuffix: string
}

export function explorationStreamState(turn: ExplorationTurn): StreamState {
  return { turn: retainExplorationTurnLocale(turn), authoritativeAnswer: turn.answer, previewSuffix: '' }
}

export function retainExplorationTurnLocale(turn: ExplorationTurn, previous?: ExplorationTurn): ExplorationTurn {
  const locale = explorationResponseLocale(turn.response_locale) ??
    explorationResponseLocale(previous?.id === turn.id ? previous.response_locale : undefined)
  return locale === turn.response_locale ? turn : { ...turn, response_locale: locale }
}

function conflictingExplorationLocales(previous: unknown, incoming: unknown) {
  const before = explorationResponseLocale(previous)
  const after = explorationResponseLocale(incoming)
  return Boolean(before && after && before !== after)
}

export type ExplorationSessionState = ExplorationSession & { localeConflicts?: string[] }

export function mergeExplorationSession(current: ExplorationSessionState | undefined, incoming: ExplorationSession): ExplorationSessionState {
  const sameSession = current?.sessionId === incoming.sessionId ? current : undefined
  const previous = new Map(sameSession?.turns.map(turn => [turn.id, turn]))
  let localeConflicts = sameSession?.localeConflicts
  const turns = incoming.turns.map(turn => {
    const accepted = previous.get(turn.id)
    if (!accepted) return retainExplorationTurnLocale(turn)
    if (localeConflicts?.includes(turn.id)) return accepted
    if (conflictingExplorationLocales(accepted.response_locale, turn.response_locale)) {
      localeConflicts = [...(localeConflicts ?? []), turn.id]
      return accepted
    }
    return retainExplorationTurnLocale(turn, accepted)
  })
  return { ...incoming, turns, localeConflicts }
}

type SnapshotWatermark = { seq: string; attempt?: number }

class ResponseLocaleConflict extends Error {
  constructor(readonly watermark?: SnapshotWatermark) {
    super('Exploration stream changed response language')
  }
}

function streamResponseLocale(turn: ExplorationTurn, value: unknown, watermark?: SnapshotWatermark) {
  if (conflictingExplorationLocales(turn.response_locale, value)) {
    throw new ResponseLocaleConflict(watermark)
  }
  return explorationResponseLocale(value) ?? explorationResponseLocale(turn.response_locale)
}

export function authoritativeExplorationTurn(current: ExplorationTurn, turn: ExplorationTurn, watermark?: SnapshotWatermark) {
  if (turn.id !== current.id) return
  const seq = watermark?.seq ?? current.seq
  if ((turn.seq !== undefined && !isExplorationSequence(turn.seq)) ||
      (isExplorationSequence(seq) && (!isExplorationSequence(turn.seq) || BigInt(turn.seq) < BigInt(seq)))) return
  const attempt = turn.streamAttempt ?? current.streamAttempt
  if (!isNonNegativeInteger(attempt ?? 0) || (attempt ?? 0) < Math.max(current.streamAttempt ?? 0, watermark?.attempt ?? 0)) return
  return retainExplorationTurnLocale({ ...turn, streamAttempt: attempt }, current)
}

function upsert<T extends { id?: string }>(items: T[] | undefined, item: T) {
  const list = items ?? []
  const index = list.findIndex(value => value.id === item.id)
  return index < 0 ? [...list, item] : list.map((value, i) => i === index ? item : value)
}

const utf8 = new TextEncoder()
const decodeUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function applyPreview(state: StreamState, event: ExplorationStreamDeltaEvent): StreamState {
  if ((state.turn.streamAttempt ?? 0) > 0 && event.attempt !== state.turn.streamAttempt) return state
  const visible = utf8.encode(state.turn.answer)
  const delta = utf8.encode(event.delta)
  const overlap = visible.length - event.fromByte
  if (overlap < 0 || overlap >= delta.length) return state
  for (let index = 0; index < overlap; index++) {
    if (visible[event.fromByte + index] !== delta[index]) return state
  }
  const suffix = decodeUtf8.decode(delta.subarray(overlap))
  return {
    ...state,
    turn: { ...state.turn, streamAttempt: event.attempt, answer: state.turn.answer + suffix,
      response_locale: streamResponseLocale(state.turn, event.response_locale) },
    previewSuffix: state.previewSuffix + suffix,
  }
}

export function applyExplorationStreamEvent(state: StreamState, event: ExplorationStreamEvent): StreamState {
  if (state.turn.status !== 'running') return state
  if (event.type === 'delta') return applyPreview(state, event)
  // A snapshot can reset a cursor from a truncated or expired event history.
  if ('turn' in event) {
    if (event.turn.id !== state.turn.id) throw new Error('Exploration snapshot belongs to another turn')
    const attempt = event.turn.streamAttempt ?? state.turn.streamAttempt
    if (!isNonNegativeInteger(attempt ?? 0) || (attempt ?? 0) < (state.turn.streamAttempt ?? 0)) return state
    return explorationStreamState({
      ...event.turn, streamAttempt: attempt,
      response_locale: streamResponseLocale(state.turn, event.turn.response_locale, { seq: event.seq, attempt }),
    })
  }

  const current = BigInt(state.turn.seq ?? '0')
  const incoming = BigInt(event.seq)
  if (incoming <= current) return state
  if (incoming !== current + 1n) throw new Error('Exploration stream skipped an event')

  let turn = { ...state.turn, seq: event.seq }
  switch (event.type) {
    case 'stage':
    case 'tool': {
      if (event.attempt < (turn.streamAttempt ?? 0)) return { ...state, turn }
      const sameAttempt = turn.streamAttempt === event.attempt
      if (!sameAttempt) {
        turn = { ...turn, answer: state.authoritativeAnswer, lastTool: undefined, process: [], research: [], usedWeb: false, streamAttempt: event.attempt }
      }
      const step: ExplorationProcess = event.type === 'stage'
        ? { kind: 'stage', id: event.id, name: event.stage }
        : { kind: 'lookup', id: event.id, name: event.tool, count: event.count, status: event.status }
      turn.process = upsert(turn.process, step).slice(-32)
      if (event.type === 'tool') {
        turn.lastTool = event.tool
        if (event.tool === 'search_web') {
          turn.usedWeb = true
          turn.research = upsert(turn.research, {
            id: event.id, tool: event.tool, query: event.query ?? '', status: event.status, cards: event.cards ?? [],
          })
        }
      }
      return { ...state, turn, previewSuffix: sameAttempt ? state.previewSuffix : '' }
    }
    case 'checkpoint':
      if (event.answer.length < state.authoritativeAnswer.length) return { ...state, turn }
      return explorationStreamState({
        ...turn, answer: event.answer, cards: event.cards, media: event.media,
        bindings: event.bindings, followUps: event.followUps,
        response_locale: streamResponseLocale(state.turn, event.response_locale),
      })
    case 'media':
      return { ...state, turn: { ...turn, media: event.media } }
    case 'done':
    case 'interrupted':
    case 'failed': {
      const status = event.type === 'interrupted' ? 'interrupted' : 'failed'
      const finishLookup = <T extends ExplorationResearch['status'] | undefined>(current: T) =>
        current === 'searching' ? status : current
      return explorationStreamState({
        ...turn, status: event.status, answer: event.answer, cards: event.cards, media: event.media,
        bindings: event.bindings, followUps: event.followUps, outcome: event.outcome, errorCode: event.errorCode,
        response_locale: streamResponseLocale(state.turn, event.response_locale),
        answerStatus: event.answerStatus, usedWeb: event.usedWeb, artifact: event.artifact, lastTool: undefined,
        process: turn.process?.map(step => step.kind === 'lookup' ? { ...step, status: finishLookup(step.status) } : step),
        research: turn.research?.map(search => ({ ...search, status: finishLookup(search.status) })),
      })
    }
  }
}

type SSEFrame = { type: string; id?: string; data: string }

// Decode incrementally so a transport chunk may end inside a UTF-8 code point
// or between the two bytes of a CRLF. Only complete frames reach the reducer.
export async function readExplorationSSE(
  body: ReadableStream<Uint8Array>,
  receive: (frame: SSEFrame) => boolean,
  activity: () => void = () => {},
) {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let line = ''
  let skipLF = false
  let frame: SSEFrame = { type: 'message', data: '' }
  function endLine() {
    if (!line) {
      const completed = frame
      frame = { type: 'message', data: '' }
      return !completed.data || receive({ ...completed, data: completed.data.slice(0, -1) })
    }
    if (line.length + frame.data.length > 2_000_000) throw new Error('Exploration stream frame too large')
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
    if (field === 'event') frame.type = value
    if (field === 'id') frame.id = value
    if (field === 'data') frame.data += value + '\n'
    line = ''
    return true
  }
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) {
        decoder.decode()
        return
      }
      activity()
      const chunk = decoder.decode(value, { stream: true })
      let start = 0
      for (const match of chunk.matchAll(/[\r\n]/g)) {
        const index = match.index
        if (!(skipLF && match[0] === '\n' && index === start)) {
          line += chunk.slice(start, index)
          if (!endLine()) return
        }
        skipLF = match[0] === '\r'
        start = index + 1
      }
      if (start < chunk.length) {
        line += chunk.slice(start)
        skipLF = false
      }
      if (line.length + frame.data.length > 2_000_000) throw new Error('Exploration stream frame too large')
    }
  } finally {
    try {
      await reader.cancel()
    } catch {
      // A fetch abort can error the reader before it is cancelled.
    } finally {
      reader.releaseLock()
    }
  }
}

const stages = new Set(['understand', 'gather', 'compose', 'check'])
const toolStatuses = new Set(['searching', 'completed', 'failed', 'interrupted'])
const terminals = { done: 'completed', interrupted: 'interrupted', failed: 'failed' } as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isAttempt(value: unknown): value is number {
  return isNonNegativeInteger(value) && value >= 1
}

function isMediaList(value: unknown) {
  return Array.isArray(value) && value.every(isExplorationMedia)
}

function parseEvent(frame: SSEFrame): ExplorationStreamEvent {
  const data: unknown = JSON.parse(frame.data)
  const type = frame.type
  function invalid(): never { throw new Error('Invalid exploration stream event') }
  if (!isRecord(data)) return invalid()
  if (type === 'delta') {
    if (frame.id !== undefined || typeof data.delta !== 'string' || !isAttempt(data.attempt) ||
        !isNonNegativeInteger(data.fromByte)) return invalid()
    return { type, delta: data.delta, attempt: data.attempt, fromByte: data.fromByte,
      response_locale: explorationResponseLocale(data.response_locale) }
  }
  const seq = data.seq
  if (!isExplorationSequence(seq) ||
      (frame.id !== seq && !(frame.id === undefined && 'turn' in data))) return invalid()

  if (type === 'stage') {
    if (typeof data.stage !== 'string' || !stages.has(data.stage) || typeof data.id !== 'string' ||
        !isAttempt(data.attempt)) return invalid()
  } else if (type === 'tool') {
    if (typeof data.tool !== 'string' || typeof data.id !== 'string' || typeof data.status !== 'string' ||
        !toolStatuses.has(data.status) || !isAttempt(data.attempt) ||
        !isNonNegativeInteger(data.count) || (data.cards !== undefined && !Array.isArray(data.cards))) return invalid()
  } else if (type === 'media') {
    if (!isMediaList(data.media)) return invalid()
  } else if (type === 'snapshot' || type === 'done' || type === 'interrupted' || type === 'failed') {
    if ('turn' in data) {
      if (!isRecord(data.turn) || typeof data.turn.id !== 'string' || data.turn.seq !== seq ||
          typeof data.turn.answer !== 'string' || !Array.isArray(data.turn.cards) ||
          (data.turn.media !== undefined && !isMediaList(data.turn.media)) ||
          !isOptionalArtifact(data.turn.artifact) || data.turn.status !== (type === 'snapshot' ? 'running' : terminals[type])) return invalid()
    } else if (type === 'snapshot' || data.status !== terminals[type] || !isCheckpoint(data) || !isOptionalArtifact(data.artifact)) {
      return invalid()
    }
  } else if (type !== 'checkpoint' || !isCheckpoint(data)) {
    return invalid()
  }
  return { ...data, type, seq } as ExplorationStreamEvent
}

function isCheckpoint(data: Record<string, unknown>) {
  return typeof data.answer === 'string' && Array.isArray(data.cards) && isMediaList(data.media) &&
    Array.isArray(data.bindings) && Array.isArray(data.followUps)
}

function isOptionalArtifact(artifact: unknown) {
  return artifact === undefined || (isRecord(artifact) && typeof artifact.title === 'string' &&
    ['answer', 'character', 'world', 'timeline'].includes(String(artifact.kind)) &&
    Array.isArray(artifact.items) && artifact.items.every(item => isRecord(item) &&
      typeof item.label === 'string' && typeof item.text === 'string' && Array.isArray(item.cardIds) &&
      item.cardIds.every(id => typeof id === 'string')))
}

type StreamOptions = {
  work: string
  sessionId: string
  readerId: string
  turn: ExplorationTurn
  signal: AbortSignal
  onTurn(turn: ExplorationTurn): void
  onConnection(connected: boolean, status?: number): void
  onTerminal(turn: ExplorationTurn): void
}

function isOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

function retryAfterMs(response: Response) {
  if (response.status !== 429 && response.status !== 503) return 0
  const value = response.headers.get('Retry-After')?.trim()
  if (!value) return 0
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(ms) ? Math.max(0, ms) : 0
}

export function openExplorationTurnStream(options: StreamOptions) {
  const { signal, readerId, sessionId, work, onTurn, onTerminal, onConnection } = options
  let state = explorationStreamState(options.turn)
  let connection: AbortController | undefined
  let wake: (() => void) | undefined
  let snapshotRecovery: { watermark?: SnapshotWatermark } | undefined
  const path = explorationSessionUrl(
    '/reader-auth/exploration/' + work + '/turns/' + state.turn.id + '/events', sessionId,
  )
  const cursorParam = (path.includes('?') ? '&' : '?') + 'after='
  const active = () => !signal.aborted && state.turn.status === 'running'

  function update(next: StreamState) {
    if (next === state || signal.aborted || state.turn.status !== 'running') return
    state = next
    onTurn(state.turn)
    if (state.turn.status !== 'running') {
      connection?.abort()
      wake?.()
      onTerminal(state.turn)
    }
  }

  function waitForRetry(ms?: number) {
    return new Promise<void>(resolve => {
      function finish() {
        clearTimeout(timeout)
        signal.removeEventListener('abort', finish)
        wake = undefined
        resolve()
      }
      const timeout = ms === undefined ? undefined : setTimeout(finish, Math.min(ms, 2_147_483_647))
      wake = finish
      signal.addEventListener('abort', finish, { once: true })
      if (!active()) finish()
    })
  }

  async function run() {
    let delay = 500
    let retryAt = 0
    while (active()) {
      if (isOffline() || snapshotRecovery) {
        await waitForRetry()
        continue
      }
      const remaining = retryAt - Date.now()
      if (remaining > 0) {
        await waitForRetry(remaining)
        continue
      }
      connection = new AbortController()
      const abort = () => connection?.abort()
      signal.addEventListener('abort', abort, { once: true })
      let timer: ReturnType<typeof setTimeout> | undefined
      const deadline = (ms: number) => {
        clearTimeout(timer)
        timer = setTimeout(abort, ms)
      }
      deadline(5000)
      let status: number | undefined
      try {
        const seq = state.turn.seq ?? '0'
        const response = await fetch(path + cursorParam + seq, {
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { Accept: 'text/event-stream', 'Last-Event-ID': seq, 'X-Reader-ID': readerId },
          signal: connection.signal,
        })
        if ([400, 401, 403, 404, 409].includes(response.status)) {
          if (active()) onConnection(false, response.status)
          return
        }
        if (response.status !== 200) {
          status = response.status
          retryAt = Date.now() + retryAfterMs(response)
          throw new Error('Exploration stream unavailable')
        }
        if (!response.body ||
            response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/event-stream') {
          throw new Error('Exploration stream unavailable')
        }
        deadline(35000)
        onConnection(true)
        await readExplorationSSE(response.body, frame => {
          if (signal.aborted || state.turn.status !== 'running') return false
          update(applyExplorationStreamEvent(state, parseEvent(frame)))
          delay = 500
          return state.turn.status === 'running'
        }, () => deadline(35000))
      } catch (error) {
        if (error instanceof ResponseLocaleConflict) {
          snapshotRecovery = { watermark: error.watermark }
        }
        // Network failure and malformed or truncated streams take the same
        // snapshot fallback. Only durable terminal events settle a turn.
      } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        connection.abort()
        connection = undefined
      }
      if (!active()) return
      if (state.previewSuffix) update(explorationStreamState({ ...state.turn, answer: state.authoritativeAnswer }))
      onConnection(false, status)
      if (snapshotRecovery) continue
      if (!isOffline()) await waitForRetry(Math.max(retryAt - Date.now(), delay * (0.5 + Math.random() * 0.5)))
      delay = Math.min(delay * 2, 5000)
    }
  }
  void run()
  return {
    acceptSnapshot(turn: ExplorationTurn) {
      if (!active() || !isExplorationSequence(turn.seq)) return
      const snapshot = authoritativeExplorationTurn(state.turn, turn, snapshotRecovery?.watermark)
      if (!snapshot) return
      if (!snapshotRecovery && turn.status === 'running' && turn.seq === state.turn.seq &&
          snapshot.streamAttempt === state.turn.streamAttempt && (state.previewSuffix || turn.answer === state.authoritativeAnswer)) {
        if (snapshot.response_locale === state.turn.response_locale) return true
        if (!state.turn.response_locale) {
          update({ ...state, turn: { ...state.turn, response_locale: snapshot.response_locale } })
          return true
        }
      }
      const resume = Boolean(snapshotRecovery)
      snapshotRecovery = undefined
      update(explorationStreamState(snapshot))
      if (resume) wake?.()
      return true
    },
    reconnect() { wake?.() },
  }
}
