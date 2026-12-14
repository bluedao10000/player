export type ExplorationContextKind = 'work' | 'chapter' | 'scene'

export type ExplorationPosition = {
  chapter: string
  scene: string
  contextKind?: ExplorationContextKind
  allowSpoilers?: boolean
}

export function explorationPosition(chapter = '', scene = '', kind?: ExplorationContextKind): ExplorationPosition {
  return { chapter, scene, contextKind: kind ?? (scene ? 'scene' : chapter ? 'chapter' : 'work') }
}

export type ExplorationCard = {
  subject?: string
  object?: string
  knowledgeScope?: 'character' | 'reader_assessment'
  perspective?: string
  links?: {kind: 'cause' | 'effect' | 'trigger' | 'setup' | 'payoff'; targetId: string; evidenceId: string}[]

  assertionType?: 'fact' | 'interpretation'
  predicate?: string
  domain?: string
  evidenceIds?: string[]
  confidence?: number
  storyFrom?: number
  storyTo?: number
  narrativeOrder?: number
  releaseOrder?: number
  image?: string
  publishedAt?: string
  retrievedAt?: string
  position?: number
  id: string
  kind: string
  title: string
  text: string
  href: string
  source: string
}

export type ExplorationQuestion = ExplorationPosition & {
  id: string
  question: string
}

export type ExplorationArtifact = {
  kind: 'answer' | 'character' | 'world' | 'timeline'
  title: string
  items: { label: string; text: string; cardIds: string[] }[]
}

export type ExplorationResearch = {
  id?: string
  tool: string
  query: string
  status: 'searching' | 'completed' | 'failed' | 'interrupted'
  cards: ExplorationCard[]
}

export type ExplorationStage = 'understand' | 'gather' | 'compose' | 'check'

export type ExplorationProcess =
  | { kind: 'stage'; name: ExplorationStage; id?: string }
  | { kind: 'lookup'; name: string; count?: number; status?: ExplorationResearch['status']; id?: string }

export type MediaPerson = { slug: string; name: string; portrait: string; href: string }

export type MediaSourceKind = 'official_still' | 'official_art' | 'editorial' | 'ai_guide'
export type MediaArt = { assetId: string; image: string; sourceKind: MediaSourceKind; credit: string }
export type MediaIdentity = { slug: string; name: string; href: string; art: MediaArt }

type MediaBase = { id: string; afterParagraph: number; cardIds: string[] }

export type ExplorationMedia = MediaBase & (
  | { kind: 'person'; sourceHref: string; person: MediaIdentity; line: string }
  | { kind: 'relation'; sourceHref: string; people: [MediaIdentity, MediaIdentity]; phase: string; line: string }
  | { kind: 'scene'; sourceHref: string; chapter: string; scene?: string; block?: string; quote: string; art?: MediaArt }
  | { kind: 'character_card'; person: MediaPerson; line?: string }
  | { kind: 'cast_strip'; people: MediaPerson[] }
  | { kind: 'still'; origin: 'scene' | 'pick' | 'chapter'; image: string;
      chapter: string; scene?: string; block?: string; href: string; caption: string; credit?: string }
)

function nonEmptyString(value: unknown) {
  return typeof value === 'string' && value.length > 0
}

function mediaPersonValid(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const person = value as Partial<MediaPerson>
  return nonEmptyString(person.name) && nonEmptyString(person.href) &&
    typeof person.slug === 'string' && typeof person.portrait === 'string'
}

function mediaArtValid(value: unknown): value is MediaArt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const art = value as Partial<MediaArt>
  return nonEmptyString(art.assetId) && typeof art.image === 'string' &&
    /^\/art\/[a-zA-Z0-9_./~-]+$/.test(art.image) && !art.image.includes('..') &&
    (art.sourceKind === 'official_still' || art.sourceKind === 'official_art' ||
      art.sourceKind === 'editorial' || art.sourceKind === 'ai_guide') && nonEmptyString(art.credit)
}

function mediaIdentityValid(value: unknown): value is MediaIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const person = value as Partial<MediaIdentity>
  return nonEmptyString(person.slug) && nonEmptyString(person.name) && typeof person.href === 'string' &&
    /^\/(?:work\/[a-z0-9-]+\/)?character\/[a-z0-9-]+$/.test(person.href) && person.href.endsWith('/' + person.slug) &&
    mediaArtValid(person.art) && person.art.sourceKind !== 'official_still'
}

function mediaSourceValid(value: unknown) {
  return typeof value === 'string' && /^\/(?:work\/[a-z0-9-]+\/scene\/[a-z0-9-]+|(?:work\/[a-z0-9-]+\/chapter|story)\/[a-z0-9-]+#[a-zA-Z0-9_-]+)$/.test(value)
}

export function isExplorationMedia(value: unknown): value is ExplorationMedia {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Partial<ExplorationMedia>
  if (!nonEmptyString(item.id) || typeof item.afterParagraph !== 'number' ||
      !Number.isSafeInteger(item.afterParagraph) || item.afterParagraph < 1 ||
      !Array.isArray(item.cardIds) || !item.cardIds.length || !item.cardIds.every(nonEmptyString)) return false
  switch (item.kind) {
    case 'person':
      return mediaSourceValid(item.sourceHref) && mediaIdentityValid(item.person) && nonEmptyString(item.line)
    case 'relation':
      return mediaSourceValid(item.sourceHref) && nonEmptyString(item.line) && nonEmptyString(item.phase) &&
        Array.isArray(item.people) && item.people.length === 2 && item.people.every(mediaIdentityValid) &&
        item.people[0].slug !== item.people[1].slug && item.people[0].art.assetId !== item.people[1].art.assetId
    case 'scene':
      return mediaSourceValid(item.sourceHref) && nonEmptyString(item.chapter) && nonEmptyString(item.quote) &&
        (nonEmptyString(item.scene) || nonEmptyString(item.block)) &&
        (item.scene === undefined || typeof item.scene === 'string') &&
        (item.block === undefined || typeof item.block === 'string') &&
        (item.art === undefined || mediaArtValid(item.art) && item.art.sourceKind !== 'official_art')
    case 'character_card':
      return mediaPersonValid(item.person) && (item.line === undefined || typeof item.line === 'string')
    case 'cast_strip':
      return Array.isArray(item.people) && item.people.length > 0 && item.people.every(mediaPersonValid)
    case 'still':
      return (item.origin === 'scene' || item.origin === 'pick' || item.origin === 'chapter') &&
        nonEmptyString(item.chapter) && nonEmptyString(item.image) && nonEmptyString(item.href) && nonEmptyString(item.caption) &&
        (item.scene === undefined || typeof item.scene === 'string') &&
        (item.block === undefined || typeof item.block === 'string') &&
        (item.credit === undefined || typeof item.credit === 'string')
    default:
      return false
  }
}

export type AnswerBinding = { paragraph: number; cardIds: string[] }

export type CompanionPresentation = {
  media: ExplorationMedia[]
  bindings: AnswerBinding[]
  followUps: string[]
}

export type ExplorationTurn = ExplorationQuestion & {
  artifact?: ExplorationArtifact
  research?: ExplorationResearch[]
  process?: ExplorationProcess[]
  revision?: number
  lastTool?: string
  status: 'running' | 'completed' | 'interrupted' | 'failed'
  outcome?: 'local_answer' | 'spoiler_blocked' | 'scope_consent_required' | 'web_fallback' | 'no_evidence' | 'runtime_error'
  errorCode?: string
  usedWeb?: boolean
  seq?: string
  streamVersion?: 1
  streamAttempt?: number
  media?: ExplorationMedia[]
  // Client-only and set by the first live SSE connection for a local submission.
  liveMediaExposure?: string[]
  bindings?: AnswerBinding[]
  followUps?: string[]
  answerStatus?: 'full' | 'limited' | 'gap'
  answer: string
  cards: ExplorationCard[]
}

export function latestCompletedExplorationTurn(turns: readonly ExplorationTurn[]) {
  for (let index = turns.length - 1; index >= 0; index--) {
    if (turns[index].status === 'completed') return turns[index]
  }
  return undefined
}

export type ExplorationStreamDeltaEvent = { type: 'delta'; delta: string; attempt: number; fromByte: number }
export type ExplorationStreamStageEvent = {
  type: 'stage'; seq: string; id: string; stage: ExplorationStage; attempt: number
}
export type ExplorationStreamToolEvent = {
  type: 'tool'; seq: string; id: string; tool: string; status: ExplorationResearch['status'];
  count: number; attempt: number; query?: string; cards?: ExplorationCard[]
}
export type ExplorationStreamCheckpointEvent = CompanionPresentation & {
  type: 'checkpoint'; seq: string; answer: string; cards: ExplorationCard[]
}
export type ExplorationStreamMediaEvent = { type: 'media'; seq: string; media: ExplorationMedia[] }
type TerminalTurn = ExplorationTurn & { status: Exclude<ExplorationTurn['status'], 'running'> }
export type ExplorationStreamTerminalEvent = { type: 'done' | 'interrupted' | 'failed'; seq: string } & (
  | { turn: TerminalTurn }
  | (Omit<ExplorationStreamCheckpointEvent, 'type' | 'seq'> &
    Pick<TerminalTurn, 'status' | 'outcome' | 'errorCode' | 'answerStatus' | 'usedWeb' | 'artifact'>)
)
export type ExplorationStreamEvent =
  | ExplorationStreamDeltaEvent | ExplorationStreamStageEvent | ExplorationStreamToolEvent
  | ExplorationStreamCheckpointEvent | ExplorationStreamMediaEvent | ExplorationStreamTerminalEvent
  | { type: 'snapshot'; seq: string; turn: ExplorationTurn }

export type ExplorationSession = ExplorationPosition & {
  storyBranchesEnabled?: boolean
  work: string
  sessionId: string
  turns: ExplorationTurn[]
}

const turnRoute = /^exploration\/[a-z0-9]+(?:-[a-z0-9]+)*\/turns\/([0-9a-fA-F-]+)(\/events)?$/

export function explorationTurnEventsPath(path: string) {
  const match = turnRoute.exec(path)
  return Boolean(match?.[2] && explorationSessionId(match[1]))
}

export function isExplorationSequence(value: unknown): value is string {
  if (typeof value !== 'string' || !value || /[^0-9]/.test(value)) return false
  const digits = value.replace(/^0+/, '')
  return digits.length < 19 || (digits.length === 19 && digits <= '9223372036854775807')
}

export function roleplayRequest(path: string, post: boolean): 'status' | 'turn' | 'reader' | 'account' | undefined {
  const route = /^roleplay\/([a-z0-9][a-z0-9_-]{0,159})\/([a-z0-9][a-z0-9_-]{0,159})(?:\/(status|confirm|sessions|guess|reveal)(?:\/([0-9a-f-]+))?)?$/.exec(path)
  if (!route) return
  const [, , , action, session] = route
  if (session) {
    if (action === 'sessions' && explorationSessionId(session)) return post ? 'turn' : 'reader'
    return
  }
  if (action === 'guess') return 'account'
  if (action === 'reveal') return post ? undefined : 'account'
  if (action === 'status') return post ? undefined : 'status'
  if (action === 'confirm' || action === 'sessions') return post ? 'reader' : undefined
  return post ? undefined : 'reader'
}

export function explorationRequestAllowed(path: string, post: boolean) {
  const turn = turnRoute.exec(path)
  if (turn) return !post && Boolean(explorationSessionId(turn[1]))
  const match = /^exploration\/[a-z0-9]+(?:-[a-z0-9]+)*(?:\/(interrupt|position|sessions))?$/.exec(path)
  if (match) return post || !match[1] || match[1] === 'sessions'
  const history = /^exploration\/[a-z0-9]+(?:-[a-z0-9]+)*\/branches\/([0-9a-f-]+)\/memories\/[\p{L}\p{N}._-]{1,96}\/history$/u.exec(path)
  if (history) return !post && Boolean(explorationSessionId(history[1]))
  const branch = /^exploration\/[a-z0-9]+(?:-[a-z0-9]+)*\/branches(?:\/([0-9a-f-]+)(?:\/(turns|compare|rollback|memories))?)?$/.exec(path)
  if (!branch) return false
  if (!branch[1]) return true
  if (!explorationSessionId(branch[1])) return false
  return post ? branch[2] === 'turns' || branch[2] === 'rollback' || branch[2] === 'memories' : branch[2] !== 'rollback'
}

export function explorationContentHref(href: string) {
  const path = /^\/(work\/[a-z0-9-]+(?:\/(?:scene|chapter|character)\/[a-z0-9-]+)?|character\/[a-z0-9-]+|story\/[a-z0-9-]+)(#[a-zA-Z0-9_-]+)?$/.exec(href)
  if (!path) return undefined
  return '/' + path[1] + '?explore=1' + (path[2] ?? '')
}

export type ExplorationSessionList = {
  sessions: (ExplorationPosition & { id: string; title: string })[]
}

export function explorationSessionId(value: string | null | undefined) {
  return value && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value)
    ? value
    : undefined
}

export function explorationSessionUrl(path: string, sessionId: string | undefined) {
  if (!sessionId) return path
  const [base, hash] = path.split('#', 2)
  return base + (base.includes('?') ? '&' : '?') + 'session=' + sessionId + (hash ? '#' + hash : '')
}

export function explorationUpstream(path: string, requestUrl: string, origin: string) {
  const url = new URL('/api/v1/reader/' + path, origin)
  if (roleplayRequest(path, false) === 'status') {
    for (const character of new URL(requestUrl).searchParams.getAll('character')) url.searchParams.append('character', character)
  }
  if ((explorationRequestAllowed(path, true) || explorationRequestAllowed(path, false)) && !path.endsWith('/sessions')) {
    const params = new URL(requestUrl).searchParams
    if (path.endsWith('/compare')) {
      const other = explorationSessionId(params.get('other'))
      if (other) url.searchParams.set('other', other)
    }
    if (path.endsWith('/memories')) {
      for (const key of ['q', 'scope', 'subject']) {
        const value = params.get(key)
        if (value) url.searchParams.set(key, value)
      }
    }
    if (explorationTurnEventsPath(path)) {
      const after = params.get('after')
      if (isExplorationSequence(after)) url.searchParams.set('after', after)
    }
    const session = explorationSessionId(params.get('session'))
    if (session) url.searchParams.set('session', session)
  }
  return url
}

export function assertionLabel(card: ExplorationCard) {
  if (card.kind !== 'assertion') return undefined
  if (card.assertionType === 'interpretation') return '延伸理解'
  if (card.assertionType === 'fact') return '剧情片段'
  return '相关内容'
}
