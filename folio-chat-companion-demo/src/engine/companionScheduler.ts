import type {
  AsepriteAtlas,
  CharacterActionConfig,
  CharacterPackageConfig,
  PerformanceIntent,
} from '../types/companion'

export type Facing = 'right' | 'left'

export type SchedulerPhase =
  | 'entrance'
  | 'idle'
  | 'curious_step'
  | 'shy'
  | 'roll'
  | 'roll_fast_landing'
  | 'dragging'
  | 'manual_preview'

export interface BoundsPx {
  minX: number
  maxX: number
  bodyWidthPx: number
}

export interface CompanionRuntimeState {
  sessionId: string
  characterId: string
  phase: SchedulerPhase
  action: string
  frameIndex: number // local index within current action tag
  globalFrameIndex: number // 0..23 index within atlas
  frameElapsedMs: number
  facing: Facing
  x: number
  targetX: number | null
  rollStartX: number
  rollTotalDx: number
  quietMode: boolean
  userReadingHistory: boolean
  reducedMotion: boolean
  triggerReason: string
  lastEventKey: string | null
  playNonce: number
  idleCycleCount: number
  blinkCountdownCycles: number
  holdRemainingMs: number
  /** Incremented whenever a new explicit command starts so stale completions never win */
  commandGeneration: number
}

export interface ResolvedActionResult {
  action: string
  usedFallback: boolean
  note: string
}

export function getAtlasAvailableTags(atlas: AsepriteAtlas | null): Set<string> {
  if (!atlas?.meta?.frameTags) return new Set()
  return new Set(atlas.meta.frameTags.map((t) => t.name))
}

export function getTagRange(atlas: AsepriteAtlas | null, action: string): { from: number; to: number } {
  const tag = atlas?.meta?.frameTags?.find((t) => t.name === action)
  if (tag) return { from: tag.from, to: tag.to }
  const idle = atlas?.meta?.frameTags?.find((t) => t.name === 'idle')
  if (idle) return { from: idle.from, to: idle.to }
  return { from: 0, to: 0 }
}

/**
 * Decoupled 3-step pipeline:
 * PerformanceIntent -> CharacterPackageConfig.intentMap -> available atlas tag (or safe fallback).
 */
export function resolveIntentAction(
  pkg: CharacterPackageConfig,
  intent: PerformanceIntent,
  availableTags: Set<string>,
  disabledActions?: Set<string>,
): ResolvedActionResult {
  const mapping = pkg.intentMap[intent] ?? pkg.intentMap.idle_rest
  const preferred = mapping?.action ?? pkg.defaultAction
  const fallback = mapping?.fallbackAction ?? pkg.fallback.unknownAction ?? 'idle'

  const isPlayable = (tag: string) =>
    Boolean(pkg.actions[tag]) && availableTags.has(tag) && !(disabledActions?.has(tag) ?? false)

  if (isPlayable(preferred)) {
    return { action: preferred, usedFallback: false, note: mapping?.description ?? preferred }
  }
  if (isPlayable(fallback)) {
    return {
      action: fallback,
      usedFallback: true,
      note: `动作 "${preferred}" 不可用，已安全回退到 "${fallback}"`,
    }
  }
  return {
    action: pkg.defaultAction || 'idle',
    usedFallback: true,
    note: `动作 "${preferred}" 与回退 "${fallback}" 均不可用，保持默认静止`,
  }
}

export function createInitialCompanionState(params: {
  sessionId: string
  characterId: string
  bounds: BoundsPx
  skipEntrance?: boolean
  reducedMotion?: boolean
  atlas: AsepriteAtlas | null
}): CompanionRuntimeState {
  const { sessionId, characterId, bounds, skipEntrance = false, reducedMotion = false, atlas } = params
  const centerX = Math.round((bounds.minX + bounds.maxX) / 2)
  const startLeftX = Math.max(bounds.minX, Math.min(bounds.maxX, bounds.minX + 12))
  const shouldWalkIn = !skipEntrance && !reducedMotion && bounds.maxX - bounds.minX > bounds.bodyWidthPx * 1.4
  const initialAction = shouldWalkIn ? 'walk' : 'idle'
  const range = getTagRange(atlas, initialAction)

  return {
    sessionId,
    characterId,
    phase: shouldWalkIn ? 'entrance' : 'idle',
    action: initialAction,
    frameIndex: 0,
    globalFrameIndex: range.from,
    frameElapsedMs: 0,
    facing: 'right',
    x: shouldWalkIn ? startLeftX : centerX,
    targetX: shouldWalkIn ? centerX : null,
    rollStartX: centerX,
    rollTotalDx: 0,
    quietMode: false,
    userReadingHistory: false,
    reducedMotion,
    triggerReason: shouldWalkIn ? '首次进入：从输入框一侧走到中间停稳' : '恢复会话/减少动效：直接停稳待机',
    lastEventKey: null,
    playNonce: 1,
    idleCycleCount: 0,
    blinkCountdownCycles: 1,
    holdRemainingMs: 0,
    commandGeneration: 1,
  }
}

export function getFrameDurationMs(
  pkg: CharacterPackageConfig,
  atlas: AsepriteAtlas | null,
  action: string,
  localFrameIndex: number,
  phase: SchedulerPhase,
): number {
  if (phase === 'roll_fast_landing') {
    return 55
  }
  const cfg: CharacterActionConfig | undefined = pkg.actions[action]
  if (cfg?.frameDurationsMs?.[localFrameIndex]) {
    return cfg.frameDurationsMs[localFrameIndex]
  }
  const range = getTagRange(atlas, action)
  const entry = atlas?.frames?.[range.from + localFrameIndex]
  return entry?.duration ?? 150
}

export function getActionFrameCount(atlas: AsepriteAtlas | null, pkg: CharacterPackageConfig, action: string): number {
  const tag = atlas?.meta?.frameTags?.find((t) => t.name === action)
  if (tag) return Math.max(1, tag.to - tag.from + 1)
  return Math.max(1, pkg.actions[action]?.frameDurationsMs?.length ?? 1)
}

export interface DispatchIntentInput {
  state: CompanionRuntimeState
  pkg: CharacterPackageConfig
  atlas: AsepriteAtlas | null
  bounds: BoundsPx
  intent: PerformanceIntent
  eventKey: string | null // null for non-deduped UI triggers like tap/preview
  seenEventKeys: Set<string>
  triggerReason: string
  disabledActions?: Set<string>
  forceReplay?: boolean
}

export function dispatchCompanionIntent(input: DispatchIntentInput): CompanionRuntimeState {
  const { state, pkg, atlas, bounds, intent, eventKey, seenEventKeys, triggerReason, disabledActions, forceReplay } =
    input

  // Deduplicate identical (sessionId, characterId, requestId) events
  if (eventKey && !forceReplay && seenEventKeys.has(eventKey)) {
    return state
  }
  if (eventKey) {
    seenEventKeys.add(eventKey)
  }

  const available = getAtlasAvailableTags(atlas)
  const resolved = resolveIntentAction(pkg, intent, available, disabledActions)
  const nextQuiet = intent === 'quiet_companion' ? true : intent === 'playful_tumble' || intent === 'curious_step' ? false : state.quietMode

  // Reduced motion: reflect state/reason cleanly without playing locomotion/tumble cycles
  if (state.reducedMotion && intent !== 'idle_rest') {
    const idleRange = getTagRange(atlas, 'idle')
    return {
      ...state,
      phase: 'idle',
      action: 'idle',
      frameIndex: 0,
      globalFrameIndex: idleRange.from,
      frameElapsedMs: 0,
      targetX: null,
      quietMode: nextQuiet,
      triggerReason: `${triggerReason}（已开启减少动效，保持静帧）`,
      lastEventKey: eventKey ?? state.lastEventKey,
      playNonce: state.playNonce + 1,
      commandGeneration: state.commandGeneration + 1,
    }
  }

  // CRITICAL: If currently mid-roll and a serious/quiet/calm interrupt arrives, land smoothly first!
  if (
    (state.phase === 'roll' || state.phase === 'roll_fast_landing') &&
    (intent === 'quiet_companion' || intent === 'idle_rest') &&
    state.frameIndex >= 2 &&
    state.frameIndex <= 5
  ) {
    const rollRange = getTagRange(atlas, 'roll')
    const landingFrame = Math.max(5, state.frameIndex)
    return {
      ...state,
      phase: 'roll_fast_landing',
      action: 'roll',
      frameIndex: landingFrame,
      globalFrameIndex: rollRange.from + landingFrame,
      frameElapsedMs: 0,
      quietMode: nextQuiet,
      rollStartX: state.x,
      rollTotalDx: (state.facing === 'right' ? 1 : -1) * Math.min(10, Math.abs(state.rollTotalDx) * 0.15),
      triggerReason: `${triggerReason}（翻滚中先快速落稳再回安静待机）`,
      lastEventKey: eventKey ?? state.lastEventKey,
      commandGeneration: state.commandGeneration + 1,
    }
  }

  const targetAction = resolved.action
  const range = getTagRange(atlas, targetAction)
  const nextGen = state.commandGeneration + 1

  // Handle roll with strict boundary clearance check
  if (targetAction === 'roll' && intent === 'playful_tumble') {
    const cfg = pkg.actions.roll
    const desiredDist = Math.round((cfg?.travelBodyWidths ?? 1.25) * bounds.bodyWidthPx)
    const spaceRight = bounds.maxX - state.x
    const spaceLeft = state.x - bounds.minX

    let rollFacing: Facing = state.facing
    if (rollFacing === 'right' && spaceRight < desiredDist && spaceLeft > spaceRight) {
      rollFacing = 'left'
    } else if (rollFacing === 'left' && spaceLeft < desiredDist && spaceRight > spaceLeft) {
      rollFacing = 'right'
    }

    const availSpace = rollFacing === 'right' ? bounds.maxX - state.x : state.x - bounds.minX
    const actualDist = Math.max(0, Math.min(desiredDist, availSpace))
    const signedDx = rollFacing === 'right' ? actualDist : -actualDist

    return {
      ...state,
      phase: 'roll',
      action: 'roll',
      frameIndex: 0,
      globalFrameIndex: range.from,
      frameElapsedMs: 0,
      facing: rollFacing,
      targetX: null,
      rollStartX: state.x,
      rollTotalDx: signedDx,
      quietMode: false,
      triggerReason: resolved.usedFallback ? resolved.note : triggerReason,
      lastEventKey: eventKey ?? state.lastEventKey,
      playNonce: state.playNonce + 1,
      holdRemainingMs: 0,
      commandGeneration: nextGen,
    }
  }

  // Handle curious short step (walk toward center / available room, then settle to idle)
  if (targetAction === 'walk' && intent === 'curious_step') {
    const stepPx = Math.round((pkg.intentMap.curious_step?.stepDistanceBodyWidths ?? 0.72) * bounds.bodyWidthPx)
    const center = (bounds.minX + bounds.maxX) / 2
    let dir: Facing = state.x <= center ? 'right' : 'left'
    let dest = state.x + (dir === 'right' ? stepPx : -stepPx)
    if (dest > bounds.maxX || dest < bounds.minX) {
      dir = dir === 'right' ? 'left' : 'right'
      dest = Math.max(bounds.minX, Math.min(bounds.maxX, state.x + (dir === 'right' ? stepPx : -stepPx)))
    }
    const moveDist = Math.abs(dest - state.x)
    if (moveDist < 8) {
      const idleRange = getTagRange(atlas, 'idle')
      return {
        ...state,
        phase: 'idle',
        action: 'idle',
        frameIndex: 0,
        globalFrameIndex: idleRange.from,
        frameElapsedMs: 0,
        targetX: null,
        quietMode: false,
        triggerReason: `${triggerReason}（当前空间已贴近，原地待机）`,
        lastEventKey: eventKey ?? state.lastEventKey,
        playNonce: state.playNonce + 1,
        commandGeneration: nextGen,
      }
    }

    return {
      ...state,
      phase: 'curious_step',
      action: 'walk',
      frameIndex: 0,
      globalFrameIndex: range.from,
      frameElapsedMs: 0,
      facing: dir,
      targetX: dest,
      quietMode: false,
      triggerReason: resolved.usedFallback ? resolved.note : triggerReason,
      lastEventKey: eventKey ?? state.lastEventKey,
      playNonce: state.playNonce + 1,
      holdRemainingMs: 0,
      commandGeneration: nextGen,
    }
  }

  // Handle shy (play once, subtle hold on last frame, return cleanly to idle)
  if (targetAction === 'shy') {
    return {
      ...state,
      phase: 'shy',
      action: 'shy',
      frameIndex: 0,
      globalFrameIndex: range.from,
      frameElapsedMs: 0,
      targetX: null,
      quietMode: nextQuiet,
      triggerReason: resolved.usedFallback ? resolved.note : triggerReason,
      lastEventKey: eventKey ?? state.lastEventKey,
      playNonce: state.playNonce + 1,
      holdRemainingMs: 0,
      commandGeneration: nextGen,
    }
  }

  // Default / quiet_companion / idle_rest / fallback
  const idleRange = getTagRange(atlas, targetAction)
  return {
    ...state,
    phase: 'idle',
    action: targetAction,
    frameIndex: 0,
    globalFrameIndex: idleRange.from,
    frameElapsedMs: 0,
    targetX: null,
    quietMode: nextQuiet,
    triggerReason: resolved.usedFallback ? resolved.note : triggerReason,
    lastEventKey: eventKey ?? state.lastEventKey,
    playNonce: state.playNonce + 1,
    holdRemainingMs: 0,
    commandGeneration: nextGen,
  }
}

/**
 * Advances sprite animation and horizontal displacement from ONE unified delta clock.
 * Guarantees foot-to-ground coupling during walk and exact 1~1.5 body-width roll travel.
 */
export function stepCompanionState(params: {
  state: CompanionRuntimeState
  dtMs: number
  pkg: CharacterPackageConfig
  atlas: AsepriteAtlas | null
  bounds: BoundsPx
  speedScale?: number
}): CompanionRuntimeState {
  const { state, pkg, atlas, bounds, speedScale = 1 } = params
  // Guard against background tab huge dt spikes (never fast-forward backlog!)
  const clampedDt = Math.max(0, Math.min(params.dtMs, 100)) * speedScale
  if (clampedDt <= 0 || state.phase === 'dragging' || state.reducedMotion) {
    return state
  }

  const next = { ...state }
  const actionCfg = pkg.actions[next.action]
  const frameCount = getActionFrameCount(atlas, pkg, next.action)
  const range = getTagRange(atlas, next.action)

  // If user scrolled up to read history while idle, quietly park near edge
  if (next.userReadingHistory && next.phase === 'idle') {
    const edgeTarget = next.x < (bounds.minX + bounds.maxX) / 2 ? bounds.minX + 14 : bounds.maxX - 14
    if (Math.abs(next.x - edgeTarget) > 4) {
      const dir: Facing = edgeTarget > next.x ? 'right' : 'left'
      const step = Math.min(Math.abs(edgeTarget - next.x), (bounds.bodyWidthPx * 0.9 * clampedDt) / 800)
      next.x = Math.max(bounds.minX, Math.min(bounds.maxX, next.x + (dir === 'right' ? step : -step)))
      next.facing = dir
    }
  }

  // Handle hold at end of one-shot shy before settling back into idle
  if (next.holdRemainingMs > 0) {
    next.holdRemainingMs -= clampedDt
    if (next.holdRemainingMs <= 0) {
      const idleRange = getTagRange(atlas, 'idle')
      next.phase = 'idle'
      next.action = 'idle'
      next.frameIndex = 0
      next.globalFrameIndex = idleRange.from
      next.frameElapsedMs = 0
      next.holdRemainingMs = 0
    }
    return next
  }

  // Sync horizontal locomotion with frame progress using the same clock
  if ((next.phase === 'entrance' || next.phase === 'curious_step') && next.targetX !== null && next.action === 'walk') {
    const cycleMs = (actionCfg?.frameDurationsMs ?? [100]).reduce((a, b) => a + b, 0) || 800
    const cycleDist = (actionCfg?.travelBodyWidths ?? 0.96) * bounds.bodyWidthPx
    const weights = actionCfg?.stridePhaseWeights
    const frameDur = getFrameDurationMs(pkg, atlas, 'walk', next.frameIndex, next.phase)
    const frameFrac = weights?.[next.frameIndex] ?? 1 / frameCount
    const frameSpeedPxPerMs = (cycleDist * frameFrac) / Math.max(1, frameDur)
    const fallbackSpeed = cycleDist / cycleMs
    const speed = Number.isFinite(frameSpeedPxPerMs) ? frameSpeedPxPerMs : fallbackSpeed

    const deltaToTarget = next.targetX - next.x
    const stepDist = speed * clampedDt
    if (Math.abs(deltaToTarget) <= stepDist) {
      next.x = Math.max(bounds.minX, Math.min(bounds.maxX, next.targetX))
      next.targetX = null
      const idleRange = getTagRange(atlas, 'idle')
      next.phase = 'idle'
      next.action = 'idle'
      next.frameIndex = 0
      next.globalFrameIndex = idleRange.from
      next.frameElapsedMs = 0
      next.facing = 'right'
      return next
    }
    next.facing = deltaToTarget >= 0 ? 'right' : 'left'
    next.x = Math.max(bounds.minX, Math.min(bounds.maxX, next.x + (deltaToTarget >= 0 ? stepDist : -stepDist)))
  }

  // Advance frame elapsed timer
  next.frameElapsedMs += clampedDt
  const currentDur = getFrameDurationMs(pkg, atlas, next.action, next.frameIndex, next.phase)

  // Continuous horizontal roll displacement synchronized to roll frames (single clock)
  if ((next.phase === 'roll' || next.phase === 'roll_fast_landing') && next.action === 'roll') {
    const weights = actionCfg?.travelPhaseWeights ?? [0.02, 0.08, 0.18, 0.24, 0.24, 0.16, 0.06, 0.02]
    let cumBefore = 0
    for (let i = 0; i < next.frameIndex; i++) cumBefore += weights[i] ?? 0
    const curW = weights[next.frameIndex] ?? 0
    const inFrameFrac = Math.min(1, next.frameElapsedMs / Math.max(1, currentDur))
    const totalProgress = Math.min(1, cumBefore + curW * inFrameFrac)
    const desiredX = next.rollStartX + next.rollTotalDx * totalProgress
    next.x = Math.max(bounds.minX, Math.min(bounds.maxX, desiredX))
  }

  if (next.frameElapsedMs >= currentDur) {
    next.frameElapsedMs -= currentDur

    if (next.action === 'idle') {
      // Organic breathing & non-robotic blink sequence:
      // Normally 0 -> 1 -> 3 -> 0 (gentle breath), inserting blink frame 2 (~90ms) every 2-3 breath cycles
      if (next.frameIndex === 0) {
        next.frameIndex = 1
      } else if (next.frameIndex === 1) {
        if (next.blinkCountdownCycles <= 0) {
          next.frameIndex = Math.min(2, frameCount - 1)
          // Alternate between 2 and 3 breath cycles (~3.2s - 4.8s) so blinking feels alive, not mechanical
          next.idleCycleCount += 1
          next.blinkCountdownCycles = next.idleCycleCount % 2 === 0 ? 2 : 1
        } else {
          next.blinkCountdownCycles -= 1
          next.frameIndex = Math.min(3, frameCount - 1)
        }
      } else if (next.frameIndex === 2) {
        next.frameIndex = Math.min(3, frameCount - 1)
      } else {
        next.frameIndex = 0
      }
      next.globalFrameIndex = range.from + next.frameIndex
      return next
    }

    const nextLocal = next.frameIndex + 1
    if (nextLocal < frameCount) {
      next.frameIndex = nextLocal
      next.globalFrameIndex = range.from + nextLocal
      return next
    }

    // Reached end of action sequence
    const shouldLoop = actionCfg?.loop ?? true
    if (shouldLoop) {
      next.frameIndex = 0
      next.globalFrameIndex = range.from
      return next
    }

    // One-shot action finished (shy or roll or roll_fast_landing)
    if (next.phase === 'shy' && (actionCfg?.holdLastMs ?? 0) > 0) {
      next.frameIndex = frameCount - 1
      next.globalFrameIndex = range.from + next.frameIndex
      next.holdRemainingMs = actionCfg?.holdLastMs ?? 200
      return next
    }

    // Return cleanly to idle
    const idleRange = getTagRange(atlas, 'idle')
    next.phase = 'idle'
    next.action = 'idle'
    next.frameIndex = 0
    next.globalFrameIndex = idleRange.from
    next.frameElapsedMs = 0
    next.targetX = null
    return next
  }

  return next
}
