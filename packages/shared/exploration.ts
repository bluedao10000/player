export type ExplorationPosition = {
  chapter: string
  scene: string
  allowSpoilers?: boolean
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
  tool: string
  query: string
  status: 'searching' | 'completed' | 'failed' | 'interrupted'
  cards: ExplorationCard[]
}

export type ExplorationStage = 'understand' | 'gather' | 'compose' | 'check'

export type ExplorationProcess =
  | { kind: 'stage'; name: ExplorationStage }
  | { kind: 'lookup'; name: string; count?: number; status?: ExplorationResearch['status'] }

export type MediaPerson = { slug: string; name: string; portrait: string; href: string }

type MediaBase = { id: string; afterParagraph: number; cardIds: string[] }

export type ExplorationMedia = MediaBase & (
  | { kind: 'character_card'; person: MediaPerson; line?: string }
  | { kind: 'cast_strip'; people: MediaPerson[] }
  | { kind: 'still'; origin: 'scene' | 'pick' | 'chapter'; image: string;
      chapter: string; scene?: string; block?: string; href: string; caption: string; credit?: string }
)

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
  media?: ExplorationMedia[]
  bindings?: AnswerBinding[]
  followUps?: string[]
  answerStatus?: 'full' | 'limited' | 'gap'
  answer: string
  cards: ExplorationCard[]
}

export type ExplorationSession = ExplorationPosition & {
  storyBranchesEnabled?: boolean
  work: string
  sessionId: string
  turns: ExplorationTurn[]
}

export function explorationRequestAllowed(path: string, post: boolean) {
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
