import {
  explorationSessionUrl,
  isExplorationMedia,
  isExplorationSequence,
  type ExplorationProcess,
  type ExplorationResearch,
  type ExplorationStreamDeltaEvent,
  type ExplorationStreamEvent,
  type ExplorationTurn,
} from '@anime/shared/exploration'

type StreamState = {
  turn: ExplorationTurn
  authoritativeAnswer: string
  previewSuffix: string
}

export function explorationStreamState(turn: ExplorationTurn): StreamState {
  return { turn, authoritativeAnswer: turn.answer, previewSuffix: '' }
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
    turn: { ...state.turn, streamAttempt: event.attempt, answer: state.turn.answer + suffix },
    previewSuffix: state.previewSuffix + suffix,
  }
}

export function applyExplorationStreamEvent(state: StreamState, event: ExplorationStreamEvent): StreamState {
  if (state.turn.status !== 'running') return state
  if (event.type === 'delta') return applyPreview(state, event)
  // A snapshot can reset a cursor from a truncated or expired event history.
  if ('turn' in event) {
    if (event.turn.id !== state.turn.id) throw new Error('Exploration snapshot belongs to another turn')
    return explorationStreamState(event.turn)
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

function compatibleMedia(value: unknown) {
  if (!Array.isArray(value)) return undefined
  // Unknown future variants can coexist with cards understood by this reader.
  // A malformed payload for a known variant still signals a corrupted frame.
  const known = value.filter(item => !isRecord(item) || typeof item.kind !== 'string' ||
    ['still', 'character_card', 'cast_strip', 'person', 'relation', 'scene'].includes(item.kind))
  return known.every(isExplorationMedia) ? known : undefined
}

function parseEvent(frame: SSEFrame): ExplorationStreamEvent {
  const data: unknown = JSON.parse(frame.data)
  const type = frame.type
  function invalid(): never { throw new Error('Invalid exploration stream event') }
  if (!isRecord(data)) return invalid()
  if (type === 'delta') {
    if (frame.id !== undefined || typeof data.delta !== 'string' || !isAttempt(data.attempt) ||
        !isNonNegativeInteger(data.fromByte)) return invalid()
    return { type, delta: data.delta, attempt: data.attempt, fromByte: data.fromByte }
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
    data.media = compatibleMedia(data.media) ?? invalid()
  } else if (type === 'snapshot' || type === 'done' || type === 'interrupted' || type === 'failed') {
    if ('turn' in data) {
      if (!isRecord(data.turn) || typeof data.turn.id !== 'string' || data.turn.seq !== seq ||
          typeof data.turn.answer !== 'string' || !Array.isArray(data.turn.cards) ||
          !isOptionalArtifact(data.turn.artifact) || data.turn.status !== (type === 'snapshot' ? 'running' : terminals[type])) return invalid()
      if (data.turn.media !== undefined) data.turn.media = compatibleMedia(data.turn.media) ?? invalid()
    } else if (type === 'snapshot' || data.status !== terminals[type] || !isCheckpoint(data) || !isOptionalArtifact(data.artifact)) {
      return invalid()
    }
  } else if (type !== 'checkpoint' || !isCheckpoint(data)) {
    return invalid()
  }
  if (type === 'checkpoint' || type in terminals && !('turn' in data)) {
    data.media = compatibleMedia(data.media) ?? invalid()
  }
  return { ...data, type, seq } as ExplorationStreamEvent
}

function isCheckpoint(data: Record<string, unknown>) {
  return typeof data.answer === 'string' && Array.isArray(data.cards) && Array.isArray(data.media) &&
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
  measureLiveMedia?: boolean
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
    let firstConnection = true
    let delay = 500
    let retryAt = 0
    while (active()) {
      if (isOffline()) {
        await waitForRetry()
        continue
      }
      const remaining = retryAt - Date.now()
      if (remaining > 0) {
        await waitForRetry(remaining)
        continue
      }
      connection = new AbortController()
      const measure = firstConnection && options.measureLiveMedia
      firstConnection = false
      let sawProse = false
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
          const event = parseEvent(frame)
          const next = applyExplorationStreamEvent(state, event)
          if (measure && event.type === 'delta' && next !== state && event.delta.trim()) sawProse = true
          if (measure && sawProse && event.type === 'media' && next !== state) {
            next.turn.liveMediaExposure = event.media.flatMap(item => {
              if (item.kind === 'person') return [item.person.art.assetId]
              if (item.kind === 'relation') return item.people.map(person => person.art.assetId)
              return item.kind === 'scene' && item.art ? [item.art.assetId] : []
            })
          }
          update(next)
          delay = 500
          return state.turn.status === 'running'
        }, () => deadline(35000))
      } catch {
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
      if (!isOffline()) await waitForRetry(Math.max(retryAt - Date.now(), delay * (0.5 + Math.random() * 0.5)))
      delay = Math.min(delay * 2, 5000)
    }
  }
  void run()
  return {
    acceptSnapshot(turn: ExplorationTurn) {
      if (turn.id !== state.turn.id || !isExplorationSequence(turn.seq)) return
      const currentSeq = isExplorationSequence(state.turn.seq) ? state.turn.seq : '0'
      if (BigInt(turn.seq) < BigInt(currentSeq)) return
      if (turn.status === 'running' && turn.seq === state.turn.seq) {
        if ((turn.streamAttempt ?? 0) < (state.turn.streamAttempt ?? 0)) return
        if (turn.streamAttempt === state.turn.streamAttempt &&
            (state.previewSuffix || turn.answer === state.authoritativeAnswer)) return
      }
      update(explorationStreamState(turn))
    },
    reconnect() { wake?.() },
  }
}
