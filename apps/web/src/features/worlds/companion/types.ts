import type { Mood } from '../roleplay-mood'

export type PerformanceIntent =
  | 'enter_stage'
  | 'idle_rest'
  | 'quiet_companion'
  | 'curious_step'
  | 'bashful_react'
  | 'playful_tumble'
  | 'tap_react'

export type Facing = 'right' | 'left'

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
    app?: string
    version?: string
    image?: string
    format?: string
    size: { w: number; h: number }
    scale?: string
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
  description?: string
}

export interface CharacterMoodConfig {
  label: string
  defaultIntent: PerformanceIntent
  hasDedicatedFrames: boolean
  note?: string
}

export interface CharacterDisplayConfig {
  targetHeightPx: number
  minHeightPx: number
  maxHeightPx: number
  narrowCompactAvatarPx: number
  footPadPx: number
  frameHeightPx: number
  frameWidthPx?: number
  standingHeightPx?: number
}

export interface CharacterPackageConfig {
  schemaVersion: number
  workId: string
  workTitle: string
  characterId: string
  displayName: string
  subtitle?: string
  assetVersion: string
  baseFacing: Facing
  defaultAction: string
  display: CharacterDisplayConfig
  actions: Record<string, CharacterActionConfig>
  intentMap: Partial<Record<PerformanceIntent, CharacterIntentMapping>>
  moodMap: Record<Mood, CharacterMoodConfig>
  fallback: {
    unknownAction: string
    missingAssetMode: string
  }
}

export interface LoadedCompanionPack {
  assetKey: string
  config: CharacterPackageConfig
  atlas: AsepriteAtlas
  atlasUrl: string
  fallbackUrl: string
}

export interface CompanionIdentity {
  workSlug: string
  canonicalSlug: string
  assetKey: string
  rawSceneCharacter: string
}

export interface CompanionTurnRecord {
  id: string
  text?: string
  answer?: string
  mode: string
  mood?: Mood
  cue?: string
  stage?: 'guarded' | 'wavering' | 'open'
  rerollId?: string
}

export interface CompanionTurnCandidate {
  action: 'speak' | 'reroll'
  sessionId: string
  requestId: string
  targetId?: string
  userText: string
  turn: CompanionTurnRecord
  priorTurns: CompanionTurnRecord[]
  dedupKey: string
  createdAt: number
}

export interface CompanionRemoteManifestPackEntry {
  workId: string
  characterId: string
  displayName: string
  assetVersion: string
  packSha256: string
  packUrl: string
  atlasUrl: string
  fallbackUrl: string
  atlasSha256?: string
  fallbackSha256?: string
  atlasBytes?: number
  fallbackBytes?: number
  frameCount?: number
  publishedAt?: string
}

export interface CompanionRemoteManifestV1 {
  schemaVersion: 1
  manifestVersion: number
  updatedAt: string
  enabled: boolean
  packs: Record<string, CompanionRemoteManifestPackEntry>
}

export interface CompanionRemoteBundleV1 {
  schemaVersion: 1
  assetKey: string
  assetVersion: string
  packSha256?: string
  atlasSha256?: string
  fallbackSha256?: string
  atlasUrl: string
  fallbackUrl: string
  config: CharacterPackageConfig
  atlas: AsepriteAtlas
}

export interface CompanionTestOverrides {
  enabled?: boolean
  allowlist?: string[]
  manifestUrl?: string | null
  manifestData?: CompanionRemoteManifestV1 | null
  extraPacks?: Record<string, () => Promise<LoadedCompanionPack>>
  decodeDelayMs?: Record<string, number>
  forceAtlasFail?: boolean | string[]
  forceConfigInvalid?: boolean | string[]
  disabledActions?: string[]
  speedScale?: number
}

export interface CompanionRuntimeMetrics {
  activeClocks: number
  renderedFrames: number
  packLoads: number
  decodedPacks: string[]
  lastEventKey: string | null
  lastIntent: PerformanceIntent | null
  lastAction: string | null
  lastReason: string | null
  eventHistory: Array<{
    key: string
    intent: PerformanceIntent
    action: string
    characterKey: string
    conversationId: string
  }>
}
