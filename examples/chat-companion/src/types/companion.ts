export const MOOD_LABELS = {
  calm: '',
  guarded: '戒备',
  wavering: '动摇',
  flustered: '微慌',
  warm: '柔和',
  sharp: '锋利',
} as const

export type Mood = keyof typeof MOOD_LABELS

export function isMood(value: unknown): value is Mood {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(MOOD_LABELS, value)
}

export type MaomaoActionTag = 'idle' | 'walk' | 'shy' | 'roll'

export type PerformanceIntent =
  | 'enter_stage'
  | 'idle_rest'
  | 'quiet_companion'
  | 'curious_step'
  | 'bashful_react'
  | 'playful_tumble'
  | 'tap_react'

export interface RawRoleplayModelOutput {
  mood?: unknown
  cue?: unknown
  line?: unknown
  answer?: unknown
}

export interface CompanionTurnReply {
  workId: string
  characterId: string
  sessionId: string
  turnId: string
  requestId: string
  mood: Mood
  rawMood: string
  moodWasFallback: boolean
  cue: string
  answer: string
  isReroll?: boolean
}

export interface ChatTurn {
  id: string
  requestId: string
  userText: string
  reply?: CompanionTurnReply
  intent?: PerformanceIntent
  triggerReason?: string
  status: 'pending' | 'completed' | 'stopped' | 'error'
  errorText?: string
  rerollCount: number
  timestamp: number
}

export interface AsepriteRect {
  x: number
  y: number
  w: number
  h: number
}

export interface AsepriteFrameEntry {
  filename: string
  frame: AsepriteRect
  rotated: boolean
  trimmed: boolean
  spriteSourceSize: AsepriteRect
  sourceSize: { w: number; h: number }
  duration: number
}

export interface AsepriteFrameTag {
  name: string
  from: number
  to: number
  direction: 'forward' | 'reverse' | 'pingpong'
}

export interface AsepriteAtlas {
  frames: AsepriteFrameEntry[]
  meta: {
    app: string
    version: string
    image: string
    format: string
    size: { w: number; h: number }
    scale: string
    frameTags: AsepriteFrameTag[]
  }
}

export interface CharacterActionConfig {
  tag: string
  loop: boolean
  then?: string
  holdLastMs?: number
  frameDurationsMs: number[]
  blinkFrameIndex?: number
  organicBlinkMinMs?: number
  organicBlinkMaxMs?: number
  travelBodyWidths: number
  stridePhaseWeights?: number[]
  travelPhaseWeights?: number[]
  anchorOffsets?: [number, number][]
}

export interface CharacterIntentMapping {
  action: string
  fallbackAction: string
  suppressRandomIdle?: boolean
  stepDistanceBodyWidths?: number
  description: string
}

export interface CharacterPackageConfig {
  schemaVersion: number
  workId: string
  workTitle: string
  characterId: string
  displayName: string
  subtitle: string
  assetVersion: string
  atlasImage: string | null
  atlasJson: string | null
  fallbackImage: string | null
  baseFacing: 'right' | 'left'
  defaultAction: string
  display: {
    targetHeightPx: number
    minHeightPx: number
    maxHeightPx: number
    narrowCompactAvatarPx: number
    footPadPx: number
    frameHeightPx: number
  }
  actions: Record<string, CharacterActionConfig>
  intentMap: Record<PerformanceIntent, CharacterIntentMapping>
  moodMap: Record<
    Mood,
    {
      label: string
      defaultIntent: PerformanceIntent
      hasDedicatedFrames: boolean
      note?: string
    }
  >
  fallback: {
    unknownAction: string
    missingAssetMode: string
  }
}

/**
 * Normalizes either model output (`mood / cue / line`) or stored turn (`mood / cue / answer`)
 * into a single canonical CompanionTurnReply. Unknown moods safely fall back to `calm`.
 */
export function normalizeRoleplayReply(
  raw: RawRoleplayModelOutput,
  envelope: {
    workId: string
    characterId: string
    sessionId: string
    turnId: string
    requestId: string
    isReroll?: boolean
  },
): CompanionTurnReply {
  const rawMoodStr = typeof raw.mood === 'string' ? raw.mood.trim() : ''
  const validMood = isMood(rawMoodStr)
  const mood: Mood = validMood ? rawMoodStr : 'calm'
  const answerRaw = typeof raw.answer === 'string' ? raw.answer : typeof raw.line === 'string' ? raw.line : ''
  const cueRaw = typeof raw.cue === 'string' ? raw.cue.trim() : ''

  return {
    workId: envelope.workId,
    characterId: envelope.characterId,
    sessionId: envelope.sessionId,
    turnId: envelope.turnId,
    requestId: envelope.requestId,
    mood,
    rawMood: rawMoodStr || 'calm',
    moodWasFallback: !validMood && rawMoodStr !== '',
    cue: cueRaw,
    answer: answerRaw.trim() || '……嗯，我在听。',
    isReroll: envelope.isReroll,
  }
}
