import type {
  AsepriteAtlas,
  CharacterActionConfig,
  CharacterDisplayConfig,
  CharacterPackageConfig,
  Facing,
  PerformanceIntent,
} from './types'

export type SchedulerPhase =
  | 'entrance'
  | 'idle'
  | 'move_step'
  | 'one_shot'
  | 'tumble'
  | 'tumble_fast_landing'
  | 'dragging'

export interface BoundsPx {
  minX: number
  maxX: number
  bodyWidthPx: number
}

export interface CompanionRuntimeState {
  conversationId: string
  characterKey: string
  phase: SchedulerPhase
  action: string
  frameIndex: number
  globalFrameIndex: number
  frameElapsedMs: number
  facing: Facing
  x: number
  targetX: number | null
  tumbleStartX: number
  tumbleTotalDx: number
  quietMode: boolean
  userReadingHistory: boolean
  reducedMotion: boolean
  triggerReason: string
  lastEventKey: string | null
  playNonce: number
  idleCycleCount: number
  blinkCountdownCycles: number
  holdRemainingMs: number
  commandGeneration: number
}

export interface ResolvedActionResult {
  action: string
  usedFallback: boolean
  note: string
}

export function resolveStandingHeightPx(display: CharacterDisplayConfig): number {
  if (typeof display.standingHeightPx === 'number' && display.standingHeightPx > 0) {
    return display.standingHeightPx
  }
  const derived = display.frameHeightPx - display.footPadPx * 2
  return derived > 0 ? derived : display.frameHeightPx
}

export function computeFrameCssSize(
  display: CharacterDisplayConfig,
  displayHeightPx: number,
): { widthPx: number; heightPx: number; scale: number } {
  const standing = resolveStandingHeightPx(display)
  const scale = displayHeightPx / standing
  const frameW = display.frameWidthPx ?? display.frameHeightPx
  const frameH = display.frameHeightPx
  return {
    widthPx: Math.max(1, Math.round(frameW * scale)),
    heightPx: Math.max(1, Math.round(frameH * scale)),
    scale,
  }
}

export function clampCompanionX(x: number, bounds: BoundsPx): number {
  return Math.max(bounds.minX, Math.min(bounds.maxX, x))
}

export function getAtlasAvailableTags(atlas: AsepriteAtlas | null): Set<string> {
  if (!atlas?.meta?.frameTags) return new Set()
  return new Set(atlas.meta.frameTags.map(tag => tag.name))
}

export function getTagRange(
  atlas: AsepriteAtlas | null,
  action: string,
  defaultAction = 'idle',
): { from: number; to: number } {
  const tag = atlas?.meta?.frameTags?.find(item => item.name === action)
  if (tag) return { from: tag.from, to: tag.to }
  const fallback = atlas?.meta?.frameTags?.find(item => item.name === defaultAction)
  if (fallback) return { from: fallback.from, to: fallback.to }
  const first = atlas?.meta?.frameTags?.[0]
  if (first) return { from: first.from, to: first.to }
  return { from: 0, to: 0 }
}

export function isActionPlayable(
  pkg: CharacterPackageConfig,
  action: string,
  availableTags: Set<string>,
  disabledActions?: Set<string>,
): boolean {
  return Boolean(action) && Boolean(pkg.actions[action]) && availableTags.has(action) && !(disabledActions?.has(action) ?? false)
}

export function resolveIntentAction(
  pkg: CharacterPackageConfig,
  intent: PerformanceIntent,
  availableTags: Set<string>,
  disabledActions?: Set<string>,
): ResolvedActionResult {
  const mapping = pkg.intentMap[intent] ?? pkg.intentMap.idle_rest
  const preferred = mapping?.action ?? pkg.defaultAction
  const fallback = mapping?.fallbackAction ?? pkg.fallback.unknownAction ?? pkg.defaultAction

  if (isActionPlayable(pkg, preferred, availableTags, disabledActions)) {
    return { action: preferred, usedFallback: false, note: mapping?.description ?? preferred }
  }
  if (isActionPlayable(pkg, fallback, availableTags, disabledActions)) {
    return {
      action: fallback,
      usedFallback: true,
      note: `动作 "${preferred}" 不可用，已安全回退到 "${fallback}"`,
    }
  }
  return {
    action: pkg.defaultAction,
    usedFallback: true,
    note: `动作 "${preferred}" 不可用，保持默认待机 "${pkg.defaultAction}"`,
  }
}

export function getActionFrameCount(
  atlas: AsepriteAtlas | null,
  pkg: CharacterPackageConfig,
  action: string,
): number {
  const tag = atlas?.meta?.frameTags?.find(item => item.name === action)
  if (tag) return Math.max(1, tag.to - tag.from + 1)
  return Math.max(1, pkg.actions[action]?.frameDurationsMs?.length ?? 1)
}

export function getFrameDurationMs(
  pkg: CharacterPackageConfig,
  atlas: AsepriteAtlas | null,
  action: string,
  localFrameIndex: number,
  phase: SchedulerPhase,
): number {
  if (phase === 'tumble_fast_landing') {
    return 55
  }
  const cfg: CharacterActionConfig | undefined = pkg.actions[action]
  if (cfg?.frameDurationsMs?.[localFrameIndex]) {
    return cfg.frameDurationsMs[localFrameIndex]
  }
  const range = getTagRange(atlas, action, pkg.defaultAction)
  const entry = atlas?.frames?.[range.from + localFrameIndex]
  return entry?.duration ?? 150
}

export function createInitialCompanionState(params: {
  conversationId: string
  characterKey: string
  pkg: CharacterPackageConfig
  atlas: AsepriteAtlas | null
  bounds: BoundsPx
  skipEntrance?: boolean
  reducedMotion?: boolean
  disabledActions?: Set<string>
}): CompanionRuntimeState {
  const {
    conversationId,
    characterKey,
    pkg,
    atlas,
    bounds,
    skipEntrance = false,
    reducedMotion = false,
    disabledActions,
  } = params

  const available = getAtlasAvailableTags(atlas)
  const enterResolved = resolveIntentAction(pkg, 'enter_stage', available, disabledActions)
  const enterAction = enterResolved.action
  const enterCfg = pkg.actions[enterAction]
  const canWalkIn =
    !skipEntrance &&
    !reducedMotion &&
    bounds.maxX - bounds.minX > bounds.bodyWidthPx * 1.4 &&
    enterAction !== pkg.defaultAction &&
    (enterCfg?.travelBodyWidths ?? 0) > 0 &&
    isActionPlayable(pkg, enterAction, available, disabledActions)

  const centerX = Math.round((bounds.minX + bounds.maxX) / 2)
  const startLeftX = clampCompanionX(bounds.minX + 12, bounds)
  const initialAction = canWalkIn ? enterAction : pkg.defaultAction
  const range = getTagRange(atlas, initialAction, pkg.defaultAction)

  return {
    conversationId,
    characterKey,
    phase: canWalkIn ? 'entrance' : 'idle',
    action: initialAction,
    frameIndex: 0,
    globalFrameIndex: range.from,
    frameElapsedMs: 0,
    facing: pkg.baseFacing,
    x: canWalkIn ? startLeftX : centerX,
    targetX: canWalkIn ? centerX : null,
    tumbleStartX: centerX,
    tumbleTotalDx: 0,
    quietMode: false,
    userReadingHistory: false,
    reducedMotion,
    triggerReason: canWalkIn ? '首次进入：从输入框一侧步入停稳' : '原地停稳待机',
    lastEventKey: null,
    playNonce: 1,
    idleCycleCount: 0,
    blinkCountdownCycles: 1,
    holdRemainingMs: 0,
    commandGeneration: 1,
  }
}

export interface DispatchIntentInput {
  state: CompanionRuntimeState
  pkg: CharacterPackageConfig
  atlas: AsepriteAtlas | null
  bounds: BoundsPx
  intent: PerformanceIntent
  eventKey: string | null
  seenEventKeys: Set<string>
  triggerReason: string
  disabledActions?: Set<string>
  forceReplay?: boolean
}

function transitionToDefaultIdle(
  state: CompanionRuntimeState,
  pkg: CharacterPackageConfig,
  atlas: AsepriteAtlas | null,
): CompanionRuntimeState {
  const defaultRange = getTagRange(atlas, pkg.defaultAction, pkg.defaultAction)
  return {
    ...state,
    phase: 'idle',
    action: pkg.defaultAction,
    frameIndex: 0,
    globalFrameIndex: defaultRange.from,
    frameElapsedMs: 0,
    targetX: null,
    holdRemainingMs: 0,
  }
}

export function dispatchCompanionIntent(input: DispatchIntentInput): CompanionRuntimeState {
  const { state, pkg, atlas, bounds, intent, eventKey, seenEventKeys, triggerReason, disabledActions, forceReplay } = input

  if (eventKey && !forceReplay && seenEventKeys.has(eventKey)) {
    return state
  }
  if (eventKey) {
    seenEventKeys.add(eventKey)
  }

  const available = getAtlasAvailableTags(atlas)
  const resolved = resolveIntentAction(pkg, intent, available, disabledActions)
  const nextQuiet =
    intent === 'quiet_companion'
      ? true
      : intent === 'playful_tumble' || intent === 'curious_step'
        ? false
        : state.quietMode
  const nextGen = state.commandGeneration + 1

  if (state.reducedMotion && intent !== 'idle_rest') {
    const idleRange = getTagRange(atlas, pkg.defaultAction, pkg.defaultAction)
    return {
      ...state,
      phase: 'idle',
      action: pkg.defaultAction,
      frameIndex: 0,
      globalFrameIndex: idleRange.from,
      frameElapsedMs: 0,
      targetX: null,
      quietMode: nextQuiet,
      triggerReason: `${triggerReason}（已开启减少动效，保持静帧）`,
      lastEventKey: eventKey ?? state.lastEventKey,
      playNonce: state.playNonce + 1,
      holdRemainingMs: 0,
      commandGeneration: nextGen,
    }
  }

  // Mid-tumble serious/quiet interrupt: land cleanly on remaining frames before settling to idle.
  if ((state.phase === 'tumble' || state.phase === 'tumble_fast_landing') &&
      (intent === 'quiet_companion' || intent === 'idle_rest')) {
    const tumbleCount = getActionFrameCount(atlas, pkg, state.action)
    const minMid = Math.max(1, Math.floor(tumbleCount * 0.25))
    const landingFrame = Math.min(tumbleCount - 1, Math.max(state.frameIndex, tumbleCount - 3))
    if (state.frameIndex >= minMid && state.frameIndex < tumbleCount - 1) {
      const tumbleRange = getTagRange(atlas, state.action, pkg.defaultAction)
      return {
        ...state,
        phase: 'tumble_fast_landing',
        frameIndex: landingFrame,
        globalFrameIndex: tumbleRange.from + landingFrame,
        frameElapsedMs: 0,
        quietMode: nextQuiet,
        tumbleStartX: state.x,
        tumbleTotalDx: (state.facing === 'right' ? 1 : -1) * Math.min(10, Math.abs(state.tumbleTotalDx) * 0.15),
        triggerReason: `${triggerReason}（翻滚中先快速落稳再回安静待机）`,
        lastEventKey: eventKey ?? state.lastEventKey,
        commandGeneration: nextGen,
      }
    }
  }

  const targetAction = resolved.action
  const cfg = pkg.actions[targetAction]
  const range = getTagRange(atlas, targetAction, pkg.defaultAction)
  const isTumble =
    intent === 'playful_tumble' &&
    cfg &&
    !cfg.loop &&
    (cfg.travelBodyWidths > 0 || Boolean(cfg.travelPhaseWeights?.length))

  if (isTumble && cfg) {
    const desiredDist = Math.round((cfg.travelBodyWidths || 1.25) * bounds.bodyWidthPx)
    const spaceRight = bounds.maxX - state.x
    const spaceLeft = state.x - bounds.minX
    let rollFacing: Facing = state.facing
    if (rollFacing === 'right' && spaceRight < desiredDist && spaceLeft > spaceRight) {
      rollFacing = 'left'
    } else if (rollFacing === 'left' && spaceLeft < desiredDist && spaceRight > spaceLeft) {
      rollFacing = 'right'
    }
    const availSpace = rollFacing === 'right' ? bounds.maxX - state.x : state.x - bounds.minX
    const minNeeded = Math.round(bounds.bodyWidthPx * 0.65)
    if (availSpace < minNeeded) {
      const idleRange = getTagRange(atlas, pkg.defaultAction, pkg.defaultAction)
      return {
        ...state,
        phase: 'idle',
        action: pkg.defaultAction,
        frameIndex: 0,
        globalFrameIndex: idleRange.from,
        frameElapsedMs: 0,
        targetX: null,
        quietMode: nextQuiet,
        triggerReason: `${triggerReason}（空间不足，原地待机）`,
        lastEventKey: eventKey ?? state.lastEventKey,
        playNonce: state.playNonce + 1,
        holdRemainingMs: 0,
        commandGeneration: nextGen,
      }
    }

    const actualDist = Math.max(0, Math.min(desiredDist, availSpace))
    const signedDx = rollFacing === 'right' ? actualDist : -actualDist
    return {
      ...state,
      phase: 'tumble',
      action: targetAction,
      frameIndex: 0,
      globalFrameIndex: range.from,
      frameElapsedMs: 0,
      facing: rollFacing,
      targetX: null,
      tumbleStartX: state.x,
      tumbleTotalDx: signedDx,
      quietMode: false,
      triggerReason: resolved.usedFallback ? resolved.note : triggerReason,
      lastEventKey: eventKey ?? state.lastEventKey,
      playNonce: state.playNonce + 1,
      holdRemainingMs: 0,
      commandGeneration: nextGen,
    }
  }

  // Moving step (e.g. curious_step with any looping locomotion action configured by the pack)
  if (intent === 'curious_step' && cfg && cfg.loop && cfg.travelBodyWidths > 0) {
    const stepPx = Math.round((pkg.intentMap.curious_step?.stepDistanceBodyWidths ?? 0.72) * bounds.bodyWidthPx)
    const center = (bounds.minX + bounds.maxX) / 2
    let dir: Facing = state.x <= center ? 'right' : 'left'
    let dest = state.x + (dir === 'right' ? stepPx : -stepPx)
    if (dest > bounds.maxX || dest < bounds.minX) {
      dir = dir === 'right' ? 'left' : 'right'
      dest = clampCompanionX(state.x + (dir === 'right' ? stepPx : -stepPx), bounds)
    }
    const moveDist = Math.abs(dest - state.x)
    if (moveDist < 8) {
      const idleRange = getTagRange(atlas, pkg.defaultAction, pkg.defaultAction)
      return {
        ...state,
        phase: 'idle',
        action: pkg.defaultAction,
        frameIndex: 0,
        globalFrameIndex: idleRange.from,
        frameElapsedMs: 0,
        targetX: null,
        quietMode: false,
        triggerReason: `${triggerReason}（当前空间已贴近，原地待机）`,
        lastEventKey: eventKey ?? state.lastEventKey,
        playNonce: state.playNonce + 1,
        holdRemainingMs: 0,
        commandGeneration: nextGen,
      }
    }
    return {
      ...state,
      phase: 'move_step',
      action: targetAction,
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

  // Generic one-shot action (works for `shy`, `bow`, `nod`, or any character-defined one-shot!)
  if (cfg && !cfg.loop) {
    return {
      ...state,
      phase: 'one_shot',
      action: targetAction,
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

  // Looping idle / quiet / fallback
  return {
    ...state,
    phase: 'idle',
    action: targetAction,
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

/**
 * Advances sprite frame and horizontal displacement from a single delta clock.
 * Clamps dtMs <= 100ms so returning from background never replays a backlog.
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
  const clampedDt = Math.max(0, Math.min(params.dtMs, 100)) * speedScale
  if (clampedDt <= 0 || state.phase === 'dragging' || state.reducedMotion) {
    return state
  }

  const next: CompanionRuntimeState = { ...state }
  const actionCfg = pkg.actions[next.action]
  const frameCount = getActionFrameCount(atlas, pkg, next.action)
  const range = getTagRange(atlas, next.action, pkg.defaultAction)

  // When reader scrolls up to read history, quietly park near the closer edge and pause proactive performances.
  if (next.userReadingHistory && next.phase === 'idle') {
    const edgeTarget = next.x < (bounds.minX + bounds.maxX) / 2 ? bounds.minX + 14 : bounds.maxX - 14
    if (Math.abs(next.x - edgeTarget) > 4) {
      const dir: Facing = edgeTarget > next.x ? 'right' : 'left'
      const step = Math.min(Math.abs(edgeTarget - next.x), (bounds.bodyWidthPx * 0.9 * clampedDt) / 800)
      next.x = clampCompanionX(next.x + (dir === 'right' ? step : -step), bounds)
      next.facing = dir
    }
  }

  // Hold at final frame for any one-shot action that configures holdLastMs
  if (next.holdRemainingMs > 0) {
    next.holdRemainingMs -= clampedDt
    if (next.holdRemainingMs <= 0) {
      const followUp = actionCfg?.then
      const available = getAtlasAvailableTags(atlas)
      const nextAction = followUp && isActionPlayable(pkg, followUp, available) ? followUp : pkg.defaultAction
      const nextRange = getTagRange(atlas, nextAction, pkg.defaultAction)
      next.phase = 'idle'
      next.action = nextAction
      next.frameIndex = 0
      next.globalFrameIndex = nextRange.from
      next.frameElapsedMs = 0
      next.holdRemainingMs = 0
      next.targetX = null
    }
    return next
  }

  // Horizontal locomotion coupled to frame timings (entrance or move_step)
  if ((next.phase === 'entrance' || next.phase === 'move_step') && next.targetX !== null && (actionCfg?.travelBodyWidths ?? 0) > 0) {
    const cycleMs = (actionCfg?.frameDurationsMs ?? [100]).reduce((acc, v) => acc + v, 0) || 800
    const cycleDist = (actionCfg?.travelBodyWidths ?? 0.96) * bounds.bodyWidthPx
    const weights = actionCfg?.stridePhaseWeights
    const frameDur = getFrameDurationMs(pkg, atlas, next.action, next.frameIndex, next.phase)
    const frameFrac = weights?.[next.frameIndex] ?? 1 / frameCount
    const frameSpeedPxPerMs = (cycleDist * frameFrac) / Math.max(1, frameDur)
    const fallbackSpeed = cycleDist / cycleMs
    const speed = Number.isFinite(frameSpeedPxPerMs) ? frameSpeedPxPerMs : fallbackSpeed

    const deltaToTarget = next.targetX - next.x
    const stepDist = speed * clampedDt
    if (Math.abs(deltaToTarget) <= stepDist) {
      next.x = clampCompanionX(next.targetX, bounds)
      next.facing = pkg.baseFacing
      return transitionToDefaultIdle(next, pkg, atlas)
    }
    next.facing = deltaToTarget >= 0 ? 'right' : 'left'
    next.x = clampCompanionX(next.x + (deltaToTarget >= 0 ? stepDist : -stepDist), bounds)
  }

  // Advance frame elapsed timer
  next.frameElapsedMs += clampedDt
  const currentDur = getFrameDurationMs(pkg, atlas, next.action, next.frameIndex, next.phase)

  // Continuous horizontal displacement synchronized to tumble frames
  if (next.phase === 'tumble' || next.phase === 'tumble_fast_landing') {
    const weights = actionCfg?.travelPhaseWeights
    let totalProgress: number
    if (weights && weights.length >= frameCount) {
      let cumBefore = 0
      for (let i = 0; i < next.frameIndex; i++) cumBefore += weights[i] ?? 0
      const curW = weights[next.frameIndex] ?? 0
      const inFrameFrac = Math.min(1, next.frameElapsedMs / Math.max(1, currentDur))
      totalProgress = Math.min(1, cumBefore + curW * inFrameFrac)
    } else {
      const inFrameFrac = Math.min(1, next.frameElapsedMs / Math.max(1, currentDur))
      totalProgress = Math.min(1, (next.frameIndex + inFrameFrac) / Math.max(1, frameCount))
    }
    next.x = clampCompanionX(next.tumbleStartX + next.tumbleTotalDx * totalProgress, bounds)
  }

  if (next.frameElapsedMs >= currentDur) {
    next.frameElapsedMs -= currentDur

    // Generic idle progression: optional organic blink if configured and valid, else simple cycle.
    if (next.phase === 'idle' && next.action === pkg.defaultAction) {
      const blinkIdx = actionCfg?.blinkFrameIndex
      const hasOrganicBlink =
        typeof blinkIdx === 'number' &&
        Number.isInteger(blinkIdx) &&
        blinkIdx > 0 &&
        blinkIdx < frameCount &&
        frameCount >= 3

      if (hasOrganicBlink) {
        const preBlink = blinkIdx - 1
        const postBlink = blinkIdx + 1 < frameCount ? blinkIdx + 1 : 0
        if (next.frameIndex === preBlink) {
          if (next.blinkCountdownCycles <= 0) {
            next.frameIndex = blinkIdx
            next.idleCycleCount += 1
            next.blinkCountdownCycles = next.idleCycleCount % 2 === 0 ? 2 : 1
          } else {
            next.blinkCountdownCycles -= 1
            next.frameIndex = postBlink
          }
        } else if (next.frameIndex === blinkIdx) {
          next.frameIndex = postBlink
        } else {
          next.frameIndex = (next.frameIndex + 1) % frameCount
        }
      } else {
        next.frameIndex = (next.frameIndex + 1) % frameCount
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

    const shouldLoop = actionCfg?.loop ?? true
    if (shouldLoop) {
      next.frameIndex = 0
      next.globalFrameIndex = range.from
      return next
    }

    // Any one-shot action (not hardcoded to 'shy') supports holdLastMs before returning to `then` or defaultAction
    if (next.phase === 'one_shot' && (actionCfg?.holdLastMs ?? 0) > 0) {
      next.frameIndex = frameCount - 1
      next.globalFrameIndex = range.from + next.frameIndex
      next.holdRemainingMs = actionCfg?.holdLastMs ?? 0
      return next
    }

    const followUp = actionCfg?.then
    const available = getAtlasAvailableTags(atlas)
    if (followUp && followUp !== pkg.defaultAction && isActionPlayable(pkg, followUp, available)) {
      const followRange = getTagRange(atlas, followUp, pkg.defaultAction)
      next.phase = 'idle'
      next.action = followUp
      next.frameIndex = 0
      next.globalFrameIndex = followRange.from
      next.frameElapsedMs = 0
      next.targetX = null
      return next
    }
    return transitionToDefaultIdle(next, pkg, atlas)
  }

  return next
}
