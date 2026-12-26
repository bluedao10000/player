import { useEffect, useRef, useState } from 'react'
import type { CharacterCard } from '@anime/shared/knowledge'
import {
  getCompanionTestOverrides,
  isCompanionAllowed,
  isLoopbackHost,
  isManifestDrivenAllowlist,
  readCompanionFeatureConfig,
  readCompanionHidden,
  writeCompanionHidden,
} from './config'
import type { CompanionConversationTracker } from './controller'
import { resolveCompanionIdentity } from './identity'
import { fetchCompanionManifest, getCachedCompanionManifest } from './manifest'
import {
  hasCompanionPack,
  hasTestOverridePack,
  loadAndDecodeCompanionPack,
  type DecodedCompanionAssets,
} from './registry'
import {
  clampCompanionX,
  computeFrameCssSize,
  createInitialCompanionState,
  dispatchCompanionIntent,
  getTagRange,
  stepCompanionState,
  type BoundsPx,
  type CompanionRuntimeState,
} from './scheduler'
import { decideCompanionIntent } from './turn-adapter'
import type { CompanionRemoteManifestV1, CompanionRuntimeMetrics, PerformanceIntent } from './types'
import './chat-companion.css'

declare global {
  interface Window {
    __FOLIO_COMPANION_METRICS__?: CompanionRuntimeMetrics
  }
}

const activeClockTokens = new Set<symbol>()

function getMetrics(): CompanionRuntimeMetrics | null {
  if (!isLoopbackHost()) return null
  if (!window.__FOLIO_COMPANION_METRICS__) {
    window.__FOLIO_COMPANION_METRICS__ = {
      activeClocks: 0,
      renderedFrames: 0,
      packLoads: 0,
      decodedPacks: [],
      lastEventKey: null,
      lastIntent: null,
      lastAction: null,
      lastReason: null,
      eventHistory: [],
    }
  }
  return window.__FOLIO_COMPANION_METRICS__
}

function syncActiveClockMetric() {
  const m = getMetrics()
  if (m) m.activeClocks = activeClockTokens.size
}

function recordMetricEvent(entry: {
  key: string
  intent: PerformanceIntent
  action: string
  reason: string
  characterKey: string
  conversationId: string
}) {
  const m = getMetrics()
  if (!m) return
  m.lastEventKey = entry.key
  m.lastIntent = entry.intent
  m.lastAction = entry.action
  m.lastReason = entry.reason
  m.eventHistory.push({
    key: entry.key,
    intent: entry.intent,
    action: entry.action,
    characterKey: entry.characterKey,
    conversationId: entry.conversationId,
  })
  if (m.eventHistory.length > 50) m.eventHistory.shift()
}

export interface ChatCompanionProps {
  work: string
  sceneCharacter: string | undefined
  cast: Pick<CharacterCard, 'slug' | 'name'>[] | undefined
  visible: boolean
  readingHistory: boolean
  keyboardOpen: boolean
  conversationId: string
  skipEntrance: boolean
  tracker: CompanionConversationTracker
  eventTick: number
  onStageActiveChange?: (active: boolean) => void
  onTap?: () => void
}

function computeDisplayHeight(stageWidth: number, pkgMin: number, pkgTarget: number, pkgMax: number): number {
  if (stageWidth > 0 && stageWidth < 340) return Math.max(pkgMin, Math.min(pkgTarget, 74))
  if (stageWidth > 0 && stageWidth < 400) return Math.max(pkgMin, Math.min(pkgMax, pkgTarget))
  if (stageWidth >= 680) return Math.min(pkgMax, Math.max(pkgTarget, 90))
  return Math.max(pkgMin, Math.min(pkgMax, pkgTarget))
}

function computeBounds(stageWidth: number, frameWidthPx: number, displayHeightPx: number): BoundsPx {
  const bodyWidthPx = Math.max(36, Math.round(displayHeightPx * 0.62))
  const pad = Math.max(4, Math.round((frameWidthPx - bodyWidthPx) * 0.25))
  const maxX = Math.max(pad, Math.round(stageWidth - frameWidthPx - pad))
  const minX = Math.min(pad, maxX)
  return { minX, maxX, bodyWidthPx }
}

interface LoadedSlot {
  assetKey: string
  conversationId: string
  assets: DecodedCompanionAssets
}

export function ChatCompanion({
  work,
  sceneCharacter,
  cast,
  visible,
  readingHistory,
  keyboardOpen,
  conversationId,
  skipEntrance,
  tracker,
  eventTick,
  onStageActiveChange,
  onTap,
}: ChatCompanionProps) {
  const [hydrated, setHydrated] = useState(false)
  const [hiddenByUser, setHiddenByUser] = useState(false)
  const [reducedMotion, setReducedMotion] = useState(false)
  const [docHidden, setDocHidden] = useState(false)
  const [stageWidth, setStageWidth] = useState(0)
  const [viewportCompact, setViewportCompact] = useState(false)
  const [loaded, setLoaded] = useState<LoadedSlot | null>(null)
  const [loadFailedKey, setLoadFailedKey] = useState<string | null>(null)
  const [remoteManifest, setRemoteManifest] = useState<{ url: string; data: CompanionRemoteManifestV1 | null } | null>(null)

  const stageRef = useRef<HTMLDivElement | null>(null)
  const actorRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const runtimeRef = useRef<CompanionRuntimeState | null>(null)
  const loadGenRef = useRef(0)
  const clockTokenRef = useRef<symbol | null>(null)
  const dragRef = useRef<{
    pointerId: number
    startClientX: number
    startClientY: number
    startActorX: number
    dragging: boolean
    prevPhase: CompanionRuntimeState['phase']
  } | null>(null)
  const readingHistoryRef = useRef(readingHistory)
  readingHistoryRef.current = readingHistory

  useEffect(() => {
    setHydrated(true)
    setHiddenByUser(readCompanionHidden())
    setDocHidden(typeof document !== 'undefined' ? document.hidden : false)

    const mq = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null
    if (mq) {
      setReducedMotion(mq.matches)
      const onMotionChange = () => setReducedMotion(mq.matches)
      mq.addEventListener?.('change', onMotionChange)
      const onVis = () => setDocHidden(document.hidden)
      document.addEventListener('visibilitychange', onVis)
      return () => {
        mq.removeEventListener?.('change', onMotionChange)
        document.removeEventListener('visibilitychange', onVis)
      }
    }
    const onVis = () => setDocHidden(document.hidden)
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  // Monitor visualViewport height to auto-collapse on soft keyboard or landscape cramped viewports.
  useEffect(() => {
    if (!hydrated || typeof window === 'undefined') return
    const checkViewport = () => {
      const vv = window.visualViewport
      const vh = vv && vv.scale === 1 ? vv.height : window.innerHeight
      const kb = Boolean(vv && vv.scale === 1 && vv.height < window.innerHeight * 0.76)
      setViewportCompact(kb || vh < 460)
    }
    checkViewport()
    window.addEventListener('resize', checkViewport)
    window.visualViewport?.addEventListener('resize', checkViewport)
    return () => {
      window.removeEventListener('resize', checkViewport)
      window.visualViewport?.removeEventListener('resize', checkViewport)
    }
  }, [hydrated])

  // Synchronous feature + identity check so switching A -> B never renders A on the same frame.
  const featureConfig = hydrated
    ? readCompanionFeatureConfig()
    : { enabled: false, allowlist: [], manifestUrl: null, source: 'default-off' as const }
  const identity = hydrated && featureConfig.enabled
    ? resolveCompanionIdentity({ workSlug: work, sceneCharacter, cast })
    : null
  const assetKey = identity?.assetKey ?? ''
  const allowedByConfig = Boolean(hydrated && featureConfig.enabled && identity && isCompanionAllowed(assetKey, featureConfig))
  const hasOverridePack = Boolean(assetKey && hasTestOverridePack(assetKey))

  // Lazily fetch the Ops CDN companion manifest ONLY when feature is enabled, visible, and not hidden.
  const manifestUrl = featureConfig.manifestUrl
  const cachedManifest = manifestUrl ? getCachedCompanionManifest(manifestUrl) : null
  const activeManifest = cachedManifest !== undefined
    ? cachedManifest
    : (remoteManifest && remoteManifest.url === manifestUrl ? remoteManifest.data : undefined)

  useEffect(() => {
    if (!allowedByConfig || !visible || hiddenByUser || !manifestUrl || hasOverridePack) return
    if (getCachedCompanionManifest(manifestUrl) !== undefined) return
    const controller = new AbortController()
    void fetchCompanionManifest(manifestUrl, controller.signal).then(data => {
      if (controller.signal.aborted) return
      setRemoteManifest({ url: manifestUrl, data })
    })
    return () => controller.abort()
  }, [allowedByConfig, visible, hiddenByUser, manifestUrl, hasOverridePack])

  const remoteEntry = activeManifest?.enabled ? activeManifest.packs[assetKey] : undefined
  const blockedByRemoteKillSwitch = Boolean(!hasOverridePack && activeManifest && !activeManifest.enabled)
  const fallbackBuiltInAllowed = Boolean(
    !blockedByRemoteKillSwitch &&
    !isManifestDrivenAllowlist(featureConfig) &&
    hasCompanionPack(assetKey),
  )
  const eligible = Boolean(
    allowedByConfig &&
    (hasOverridePack || Boolean(remoteEntry) || fallbackBuiltInAllowed),
  )

  // Synchronously drop stale assets if character or conversation changed!
  const activeAssets =
    eligible && loaded && loaded.assetKey === assetKey && loaded.conversationId === conversationId
      ? loaded.assets
      : null
  const activeFailed = loadFailedKey === `${assetKey}|${conversationId}`
  const collapsed = keyboardOpen || viewportCompact || (stageWidth > 0 && stageWidth < 230)
  const showFullStage = Boolean(eligible && visible && !hiddenByUser && activeAssets && !collapsed)
  const showCompactAvatar = Boolean(eligible && visible && !hiddenByUser && activeAssets && collapsed)

  useEffect(() => {
    onStageActiveChange?.(showFullStage)
    return () => onStageActiveChange?.(false)
  }, [showFullStage, onStageActiveChange])

  // Clear pending transient events immediately whenever hidden by mode/user/tab
  // (never during the pre-hydration mount tick when guest promotion remounts SceneChat).
  useEffect(() => {
    if (!hydrated) return
    if (!visible || hiddenByUser || docHidden) {
      tracker.clearPending()
    }
  }, [hydrated, visible, hiddenByUser, docHidden, tracker])

  // Measure companion stage width without causing layout thrashing.
  useEffect(() => {
    const el = stageRef.current
    if (!el || !eligible || !visible || hiddenByUser) return
    const updateWidth = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0) setStageWidth(Math.round(rect.width))
    }
    updateWidth()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(updateWidth)
    observer.observe(el)
    return () => observer.disconnect()
  }, [eligible, visible, hiddenByUser, activeAssets])

  // Lazy load & decode character pack ONLY when visible, eligible, and not hidden by user.
  useEffect(() => {
    const gen = ++loadGenRef.current
    runtimeRef.current = null
    dragRef.current = null
    const canvas = canvasRef.current
    if (canvas) {
      const ctx = canvas.getContext('2d')
      ctx?.clearRect(0, 0, canvas.width, canvas.height)
    }

    if (!eligible || !visible || hiddenByUser || !assetKey || !conversationId) {
      setLoaded(null)
      setLoadFailedKey(null)
      return
    }

    const controller = new AbortController()
    const metrics = getMetrics()
    if (metrics) metrics.packLoads += 1

    void loadAndDecodeCompanionPack(
      assetKey,
      controller.signal,
      remoteEntry ? { entry: remoteEntry, manifestBaseUrl: manifestUrl } : undefined,
    )
      .then(assets => {
        if (controller.signal.aborted || loadGenRef.current !== gen) return
        const m = getMetrics()
        if (m) m.decodedPacks.push(`${assetKey}@${assets.pack.config.assetVersion}`)
        setLoadFailedKey(null)
        setLoaded({ assetKey, conversationId, assets })
      })
      .catch(err => {
        if (controller.signal.aborted || loadGenRef.current !== gen) return
        if (err instanceof DOMException && err.name === 'AbortError') return
        setLoaded(null)
        setLoadFailedKey(`${assetKey}|${conversationId}`)
      })

    return () => {
      controller.abort()
    }
  }, [eligible, visible, hiddenByUser, assetKey, conversationId, remoteEntry?.packSha256, manifestUrl])

  // Draw helper (pure Canvas 2D, zero React state updates!)
  function drawFrame(state: CompanionRuntimeState, assets: DecodedCompanionAssets, displayHeightPx: number) {
    try {
      const canvas = canvasRef.current
      if (!canvas) return
      const ctx = canvas.getContext('2d')
      if (!ctx) return

      const { config: pkg, atlas } = assets.pack
      const { widthPx, heightPx } = computeFrameCssSize(pkg.display, displayHeightPx)
      const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 3))
      const pxW = Math.round(widthPx * dpr)
      const pxH = Math.round(heightPx * dpr)
      if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW
        canvas.height = pxH
      }
      if (canvas.style.width !== `${widthPx}px`) canvas.style.width = `${widthPx}px`
      if (canvas.style.height !== `${heightPx}px`) canvas.style.height = `${heightPx}px`

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, widthPx, heightPx)
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'

      if (assets.atlasFailed || !assets.atlasImage) {
        const fb = assets.fallbackImage
        if (fb && fb.complete && fb.naturalWidth > 0) {
          ctx.save()
          if (state.facing !== pkg.baseFacing) {
            ctx.translate(widthPx, 0)
            ctx.scale(-1, 1)
          }
          ctx.drawImage(fb, 0, 0, widthPx, heightPx)
          ctx.restore()
        }
      } else {
        const frameEntry = atlas.frames[state.globalFrameIndex] ?? atlas.frames[0]
        if (frameEntry) {
          const { x, y, w, h } = frameEntry.frame
          const offset = pkg.actions[state.action]?.anchorOffsets?.[state.frameIndex] ?? [0, 0]
          const scaleToCss = heightPx / pkg.display.frameHeightPx
          const dx = offset[0] * scaleToCss
          const dy = offset[1] * scaleToCss
          ctx.save()
          if (state.facing !== pkg.baseFacing) {
            ctx.translate(widthPx, 0)
            ctx.scale(-1, 1)
          }
          ctx.drawImage(assets.atlasImage, x, y, w, h, dx, dy, widthPx, heightPx)
          ctx.restore()
        }
      }

      const actorEl = actorRef.current
      if (actorEl) {
        actorEl.style.transform = `translate3d(${Math.round(state.x)}px, 0, 0)`
      }
      const stageEl = stageRef.current
      if (stageEl) {
        stageEl.dataset.character = state.characterKey
        stageEl.dataset.conversation = state.conversationId
        stageEl.dataset.action = state.action
        stageEl.dataset.phase = state.phase
        stageEl.dataset.x = String(Math.round(state.x))
        stageEl.dataset.fallback = assets.atlasFailed ? '1' : '0'
      }
      const m = getMetrics()
      if (m) m.renderedFrames += 1
    } catch {
      /* Never let a canvas rendering exception break the chat composer. */
    }
  }

  // Initialize runtime state + single internal RAF clock (zero React re-renders per frame!).
  useEffect(() => {
    if (!showFullStage || !activeAssets) {
      if (clockTokenRef.current) {
        activeClockTokens.delete(clockTokenRef.current)
        clockTokenRef.current = null
        syncActiveClockMetric()
      }
      return
    }

    const pkg = activeAssets.pack.config
    const atlas = activeAssets.atlasFailed ? null : activeAssets.pack.atlas
    const measuredWidth = stageWidth || stageRef.current?.getBoundingClientRect().width || 340
    const displayHeightPx = computeDisplayHeight(
      measuredWidth,
      pkg.display.minHeightPx,
      pkg.display.targetHeightPx,
      pkg.display.maxHeightPx,
    )
    const { widthPx } = computeFrameCssSize(pkg.display, displayHeightPx)
    const bounds = computeBounds(measuredWidth, widthPx, displayHeightPx)
    const overrides = getCompanionTestOverrides()
    const disabledActions = overrides?.disabledActions ? new Set(overrides.disabledActions) : undefined

    let state = runtimeRef.current
    if (!state || state.conversationId !== conversationId || state.characterKey !== assetKey) {
      const effectiveSkip = skipEntrance || tracker.hasEntered(conversationId) || activeAssets.atlasFailed
      state = createInitialCompanionState({
        conversationId,
        characterKey: assetKey,
        pkg,
        atlas,
        bounds,
        skipEntrance: effectiveSkip,
        reducedMotion,
        disabledActions,
      })
      runtimeRef.current = state
      tracker.markEntered(conversationId)
    } else {
      state = {
        ...state,
        x: clampCompanionX(state.x, bounds),
        reducedMotion,
        userReadingHistory: readingHistoryRef.current,
      }
      if (reducedMotion && state.phase !== 'idle') {
        const defaultRange = getTagRange(atlas, pkg.defaultAction, pkg.defaultAction)
        state = {
          ...state,
          phase: 'idle',
          action: pkg.defaultAction,
          frameIndex: 0,
          globalFrameIndex: defaultRange.from,
          frameElapsedMs: 0,
          targetX: null,
        }
      }
      runtimeRef.current = state
    }

    drawFrame(state, activeAssets, displayHeightPx)

    // Static modes (docHidden, reducedMotion, atlasFailed): draw once and run ZERO RAF timers!
    if (docHidden || reducedMotion || activeAssets.atlasFailed) {
      if (clockTokenRef.current) {
        activeClockTokens.delete(clockTokenRef.current)
        clockTokenRef.current = null
        syncActiveClockMetric()
      }
      return
    }

    const token = Symbol('companion-raf')
    clockTokenRef.current = token
    activeClockTokens.add(token)
    syncActiveClockMetric()

    let rafId = 0
    let lastTs: number | null = null
    let disposed = false

    const tick = (ts: number) => {
      if (disposed) return
      if (lastTs === null) {
        lastTs = ts
      } else {
        const dt = ts - lastTs
        lastTs = ts
        const current = runtimeRef.current
        if (current) {
          const liveWidth = stageRef.current?.getBoundingClientRect().width || measuredWidth
          const liveHeight = computeDisplayHeight(
            liveWidth,
            pkg.display.minHeightPx,
            pkg.display.targetHeightPx,
            pkg.display.maxHeightPx,
          )
          const { widthPx: liveFrameW } = computeFrameCssSize(pkg.display, liveHeight)
          const liveBounds = computeBounds(liveWidth, liveFrameW, liveHeight)
          const withHistory =
            current.userReadingHistory === readingHistoryRef.current
              ? current
              : { ...current, userReadingHistory: readingHistoryRef.current }
          const next = stepCompanionState({
            state: withHistory,
            dtMs: dt,
            pkg,
            atlas,
            bounds: liveBounds,
            speedScale: overrides?.speedScale ?? 1,
          })
          runtimeRef.current = next
          drawFrame(next, activeAssets, liveHeight)
        }
      }
      rafId = window.requestAnimationFrame(tick)
    }

    rafId = window.requestAnimationFrame(tick)

    return () => {
      disposed = true
      if (rafId) window.cancelAnimationFrame(rafId)
      activeClockTokens.delete(token)
      if (clockTokenRef.current === token) clockTokenRef.current = null
      syncActiveClockMetric()
    }
  }, [showFullStage, activeAssets, conversationId, assetKey, skipEntrance, reducedMotion, docHidden, stageWidth, tracker])

  // Consume at most ONE verified pending turn event when visible & pack is ready.
  useEffect(() => {
    if (!showFullStage || !activeAssets || docHidden) return
    const current = runtimeRef.current
    if (!current || current.conversationId !== conversationId || current.characterKey !== assetKey) return

    const candidate = tracker.consumePendingCandidate(conversationId)
    if (!candidate) return

    const pkg = activeAssets.pack.config
    const atlas = activeAssets.atlasFailed ? null : activeAssets.pack.atlas
    const overrides = getCompanionTestOverrides()
    const disabledActions = overrides?.disabledActions ? new Set(overrides.disabledActions) : undefined

    const decision = decideCompanionIntent({
      turn: candidate.turn,
      userText: candidate.userText,
      priorTurns: candidate.priorTurns,
      pkg,
      atlas,
      disabledActions,
    })

    // While user is reading older history, pause proactive performances (steps/tumbles) and keep quiet.
    let effectiveIntent: PerformanceIntent = decision.intent
    let effectiveReason = decision.reason
    if (readingHistoryRef.current && (effectiveIntent === 'curious_step' || effectiveIntent === 'playful_tumble')) {
      effectiveIntent = 'quiet_companion'
      effectiveReason = '正在上滑阅读历史消息，暂停主动表演'
    }

    const liveWidth = stageRef.current?.getBoundingClientRect().width || stageWidth || 340
    const liveHeight = computeDisplayHeight(
      liveWidth,
      pkg.display.minHeightPx,
      pkg.display.targetHeightPx,
      pkg.display.maxHeightPx,
    )
    const { widthPx } = computeFrameCssSize(pkg.display, liveHeight)
    const bounds = computeBounds(liveWidth, widthPx, liveHeight)

    const next = dispatchCompanionIntent({
      state: current,
      pkg,
      atlas,
      bounds,
      intent: effectiveIntent,
      eventKey: candidate.dedupKey,
      seenEventKeys: tracker.getSeenEventKeys(),
      triggerReason: effectiveReason,
      disabledActions,
    })
    runtimeRef.current = next
    drawFrame(next, activeAssets, liveHeight)
    recordMetricEvent({
      key: candidate.dedupKey,
      intent: effectiveIntent,
      action: next.action,
      reason: next.triggerReason,
      characterKey: assetKey,
      conversationId,
    })
  }, [eventTick, showFullStage, activeAssets, docHidden, conversationId, assetKey, stageWidth, tracker])

  if (!eligible || !visible || activeFailed) return null

  if (hiddenByUser) {
    return (
      <div className="chat-companion-hidden-bar" data-companion-hidden="1">
        <button
          type="button"
          className="chat-companion-toggle"
          onMouseDown={e => e.preventDefault()}
          onClick={() => {
            writeCompanionHidden(false)
            setHiddenByUser(false)
          }}
        >
          显示小人
        </button>
      </div>
    )
  }

  if (!activeAssets) return null

  const pkg = activeAssets.pack.config

  // Keyboard / narrow / landscape collapse -> compact static fallback avatar, zero RAF clock, never steals focus.
  if (showCompactAvatar) {
    const compactSize = pkg.display.narrowCompactAvatarPx || 38
    return (
      <div
        className="chat-companion-compact"
        data-companion-compact="1"
        data-character={assetKey}
        data-conversation={conversationId}
      >
        <img
          src={activeAssets.pack.fallbackUrl}
          alt=""
          aria-hidden="true"
          width={compactSize}
          height={compactSize}
          draggable={false}
        />
        <button
          type="button"
          className="chat-companion-toggle"
          aria-label="隐藏小人"
          onMouseDown={e => e.preventDefault()}
          onClick={() => {
            writeCompanionHidden(true)
            setHiddenByUser(true)
          }}
        >
          隐藏
        </button>
      </div>
    )
  }

  const displayHeightPx = computeDisplayHeight(
    stageWidth || 340,
    pkg.display.minHeightPx,
    pkg.display.targetHeightPx,
    pkg.display.maxHeightPx,
  )
  const { widthPx, heightPx } = computeFrameCssSize(pkg.display, displayHeightPx)
  const footPadCss = Math.round((pkg.display.footPadPx / pkg.display.frameHeightPx) * heightPx)
  const stageHeightPx = Math.max(displayHeightPx + 4, heightPx - footPadCss)

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (!activeAssets || !runtimeRef.current) return
    if (event.button !== 0 && event.pointerType === 'mouse') return
    event.stopPropagation()
    const current = runtimeRef.current
    dragRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startActorX: current.x,
      dragging: false,
      prevPhase: current.phase,
    }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      /* Synthetic pointer events may not have active capture. */
    }
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId || !activeAssets || !runtimeRef.current) return
    const dx = event.clientX - drag.startClientX
    const dy = event.clientY - drag.startClientY

    if (!drag.dragging) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        // Yield cleanly to vertical scrolling.
        dragRef.current = null
        return
      }
      if (Math.abs(dx) <= 6) return
      drag.dragging = true
      runtimeRef.current = { ...runtimeRef.current, phase: 'dragging', targetX: null }
    }

    const liveWidth = stageRef.current?.getBoundingClientRect().width || stageWidth || 340
    const bounds = computeBounds(liveWidth, widthPx, displayHeightPx)
    const nextX = clampCompanionX(drag.startActorX + dx, bounds)
    const nextFacing = dx > 2 ? 'right' : dx < -2 ? 'left' : runtimeRef.current.facing
    runtimeRef.current = { ...runtimeRef.current, x: nextX, facing: nextFacing }
    drawFrame(runtimeRef.current, activeAssets, displayHeightPx)
  }

  function handlePointerEnd(event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    } catch {
      /* Ignore release errors. */
    }
    const current = runtimeRef.current
    if (!current || !activeAssets) return

    if (drag.dragging || cancelled) {
      const atlas = activeAssets.atlasFailed ? null : activeAssets.pack.atlas
      const range = getTagRange(atlas, pkg.defaultAction, pkg.defaultAction)
      runtimeRef.current = {
        ...current,
        phase: 'idle',
        action: pkg.defaultAction,
        frameIndex: 0,
        globalFrameIndex: range.from,
        frameElapsedMs: 0,
        targetX: null,
      }
      drawFrame(runtimeRef.current, activeAssets, displayHeightPx)
      return
    }

    // Light tap on character hitbox -> polite tap_react (unless quietMode or reducedMotion)
    // and optional host callback (never triggered on drag, scroll, cancel, or redraw).
    if (!current.quietMode) {
      if (!reducedMotion && !activeAssets.atlasFailed) {
        const liveWidth = stageRef.current?.getBoundingClientRect().width || stageWidth || 340
        const bounds = computeBounds(liveWidth, widthPx, displayHeightPx)
        const overrides = getCompanionTestOverrides()
        const disabledActions = overrides?.disabledActions ? new Set(overrides.disabledActions) : undefined
        const next = dispatchCompanionIntent({
          state: current,
          pkg,
          atlas: activeAssets.pack.atlas,
          bounds,
          intent: 'tap_react',
          eventKey: null,
          seenEventKeys: tracker.getSeenEventKeys(),
          triggerReason: '轻点小人互动',
          disabledActions,
        })
        runtimeRef.current = next
        drawFrame(next, activeAssets, displayHeightPx)
      }
      onTap?.()
    }
  }

  return (
    <div
      ref={stageRef}
      className="chat-companion-stage"
      style={{ height: `${stageHeightPx}px` }}
      data-companion-stage="1"
      data-character={assetKey}
      data-conversation={conversationId}
      data-fallback={activeAssets.atlasFailed ? '1' : '0'}
    >
      <div
        ref={actorRef}
        className="chat-companion-actor"
        style={{ width: `${widthPx}px`, height: `${heightPx}px`, bottom: `${-footPadCss}px` }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={e => handlePointerEnd(e, false)}
        onPointerCancel={e => handlePointerEnd(e, true)}
      >
        <canvas
          ref={canvasRef}
          className="chat-companion-canvas"
          width={widthPx}
          height={heightPx}
          aria-hidden="true"
        />
      </div>
      <button
        type="button"
        className="chat-companion-toggle chat-companion-hide-btn"
        aria-label="隐藏小人"
        title="隐藏小人"
        onMouseDown={e => e.preventDefault()}
        onClick={() => {
          writeCompanionHidden(true)
          setHiddenByUser(true)
        }}
      >
        隐藏
      </button>
    </div>
  )
}
