import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { SpriteCanvas } from './components/SpriteCanvas'
import { DemoToolsDrawer, type DemoFaultFlags } from './components/DemoToolsDrawer'
import {
  createInitialCompanionState,
  dispatchCompanionIntent,
  getTagRange,
  stepCompanionState,
  type BoundsPx,
  type CompanionRuntimeState,
} from './engine/companionScheduler'
import {
  createInitialMemory,
  evaluateLocalDialogueTurn,
  MAOMAO_OPENING_LINE,
  STARTER_PROMPTS,
  type ConversationMemory,
} from './engine/dialogueEngine'
import {
  MOOD_LABELS,
  type AsepriteAtlas,
  type CharacterPackageConfig,
  type ChatTurn,
  type MaomaoActionTag,
  type PerformanceIntent,
} from './types/companion'

const STORAGE_KEY = 'folio.maomao.demo.session.v1'

interface PersistedSession {
  sessionId: string
  turns: ChatTurn[]
  memory: ConversationMemory
  seenEventKeys: string[]
}

const DEFAULT_FALLBACK_PKG: CharacterPackageConfig = {
  schemaVersion: 1,
  workId: 'kusuriya-demo',
  workTitle: '药屋少女的呢喃',
  characterId: 'maomao',
  displayName: '猫猫',
  subtitle: '药师 · 绿衣常服',
  assetVersion: 'boot',
  atlasImage: '/characters/maomao/atlas.png',
  atlasJson: '/characters/maomao/atlas.json',
  fallbackImage: '/characters/maomao/fallback.png',
  baseFacing: 'right',
  defaultAction: 'idle',
  display: {
    targetHeightPx: 84,
    minHeightPx: 72,
    maxHeightPx: 96,
    narrowCompactAvatarPx: 38,
    footPadPx: 8,
    frameHeightPx: 256,
  },
  actions: {
    idle: { tag: 'idle', loop: true, frameDurationsMs: [1050, 720, 90, 860], travelBodyWidths: 0 },
    walk: { tag: 'walk', loop: true, frameDurationsMs: [100, 100, 100, 100, 100, 100, 100, 100], travelBodyWidths: 0.96 },
    shy: { tag: 'shy', loop: false, then: 'idle', holdLastMs: 220, frameDurationsMs: [220, 260, 440, 260], travelBodyWidths: 0 },
    roll: { tag: 'roll', loop: false, then: 'idle', frameDurationsMs: [110, 110, 115, 120, 120, 125, 130, 130], travelBodyWidths: 1.25 },
  },
  intentMap: {
    enter_stage: { action: 'walk', fallbackAction: 'idle', description: '步入停稳' },
    idle_rest: { action: 'idle', fallbackAction: 'idle', description: '轻呼吸待机' },
    quiet_companion: { action: 'idle', fallbackAction: 'idle', suppressRandomIdle: true, description: '安静陪伴' },
    curious_step: { action: 'walk', fallbackAction: 'idle', stepDistanceBodyWidths: 0.72, description: '好奇靠近' },
    bashful_react: { action: 'shy', fallbackAction: 'idle', description: '害羞理袖' },
    playful_tumble: { action: 'roll', fallbackAction: 'idle', description: '软垫翻滚' },
    tap_react: { action: 'shy', fallbackAction: 'idle', description: '轻点回应' },
  },
  moodMap: {
    calm: { label: '', defaultIntent: 'idle_rest', hasDedicatedFrames: true },
    warm: { label: '柔和', defaultIntent: 'curious_step', hasDedicatedFrames: true },
    flustered: { label: '微慌', defaultIntent: 'bashful_react', hasDedicatedFrames: true },
    sharp: { label: '锋利', defaultIntent: 'idle_rest', hasDedicatedFrames: false },
    guarded: { label: '戒备', defaultIntent: 'idle_rest', hasDedicatedFrames: false },
    wavering: { label: '动摇', defaultIntent: 'idle_rest', hasDedicatedFrames: false },
  },
  fallback: { unknownAction: 'idle', missingAssetMode: 'static_or_hide' },
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function loadPersistedSession(): PersistedSession | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as PersistedSession
    if (parsed && typeof parsed.sessionId === 'string' && Array.isArray(parsed.turns) && parsed.memory) {
      return parsed
    }
    return null
  } catch {
    return null
  }
}

function savePersistedSession(data: PersistedSession): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(data))
  } catch {
    // Ignore private browsing quota errors
  }
}

export function App() {
  const initialSaved = useMemo(() => loadPersistedSession(), [])
  const restoredWithHistory = Boolean(initialSaved && initialSaved.turns.length > 0)

  const [sessionId, setSessionId] = useState<string>(() => initialSaved?.sessionId ?? makeId('session'))
  const [turns, setTurns] = useState<ChatTurn[]>(() => initialSaved?.turns ?? [])
  const [memory, setMemory] = useState<ConversationMemory>(() => initialSaved?.memory ?? createInitialMemory(42))
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [seed, setSeed] = useState<number>(() => initialSaved?.memory?.seed ?? 42)
  const [delayMs, setDelayMs] = useState<number>(350)

  // UI controls
  const [demoToolsOpen, setDemoToolsOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [hideCompanion, setHideCompanion] = useState(false)
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  })
  const [activeConfigId, setActiveConfigId] = useState<'maomao' | 'alio-mock'>('maomao')
  const [faults, setFaults] = useState<DemoFaultFlags>({
    disconnectReply: false,
    missingRollAction: false,
    corruptAtlas: false,
    injectInvalidMood: false,
  })

  // Character package + atlas asset loading
  const [pkg, setPkg] = useState<CharacterPackageConfig>(DEFAULT_FALLBACK_PKG)
  const [atlas, setAtlas] = useState<AsepriteAtlas | null>(null)
  const [atlasImage, setAtlasImage] = useState<HTMLImageElement | null>(null)
  const [fallbackImage, setFallbackImage] = useState<HTMLImageElement | null>(null)
  const [assetError, setAssetError] = useState(false)

  // Responsive viewport & keyboard handling (mirrors Folio SceneStage)
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 390))
  const [viewportHeight, setViewportHeight] = useState(() => (typeof window !== 'undefined' ? window.innerHeight : 844))
  const [keyboardCompact, setKeyboardCompact] = useState(false)

  // Refs for scroll preservation, IME composition, in-flight request cancellation, and single-clock scheduler
  const shellRef = useRef<HTMLDivElement | null>(null)
  const threadRef = useRef<HTMLDivElement | null>(null)
  const ledgeRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const followBottomRef = useRef(true)
  const [showScrollLatest, setShowScrollLatest] = useState(false)
  const composingRef = useRef(false)
  const pendingTimerRef = useRef<number | null>(null)
  const scenarioTimersRef = useRef<number[]>([])
  const sessionEpochRef = useRef(1)
  const activeRequestIdRef = useRef<string | null>(null)
  const seenEventKeysRef = useRef<Set<string>>(new Set(initialSaved?.seenEventKeys ?? []))

  // Ledge geometry bounds
  const [bounds, setBounds] = useState<BoundsPx>({ minX: 44, maxX: 310, bodyWidthPx: 48 })

  const displayHeightPx = viewportWidth <= 340 ? 76 : 84
  const frameBoxSizePx = Math.round((displayHeightPx / 224) * pkg.display.frameHeightPx)
  const compactAvatarMode = keyboardCompact || viewportHeight < 430

  const [companion, setCompanion] = useState<CompanionRuntimeState>(() =>
    createInitialCompanionState({
      sessionId: initialSaved?.sessionId ?? 'boot',
      characterId: 'maomao',
      bounds: { minX: 44, maxX: 310, bodyWidthPx: 48 },
      skipEntrance: restoredWithHistory,
      reducedMotion: false,
      atlas: null,
    }),
  )
  const companionRef = useRef(companion)
  companionRef.current = companion

  const disabledActions = useMemo(() => {
    const set = new Set<string>()
    if (faults.missingRollAction) set.add('roll')
    return set
  }, [faults.missingRollAction])

  // Load active character package + atlas JSON + atlas PNG + fallback PNG
  useEffect(() => {
    let cancelled = false
    setAssetError(false)

    async function loadCharacterPackage() {
      try {
        const cfgRes = await fetch(`/characters/${activeConfigId}/character.json`)
        if (!cfgRes.ok) throw new Error(`Failed to load character.json for ${activeConfigId}`)
        const loadedPkg = (await cfgRes.json()) as CharacterPackageConfig
        if (cancelled) return
        setPkg(loadedPkg)

        if (!loadedPkg.atlasJson || !loadedPkg.atlasImage) {
          setAtlas(null)
          setAtlasImage(null)
          setFallbackImage(null)
          return
        }

        const atlasRes = await fetch(loadedPkg.atlasJson)
        if (!atlasRes.ok) throw new Error('Failed to load atlas.json')
        const loadedAtlas = (await atlasRes.json()) as AsepriteAtlas
        if (cancelled) return
        setAtlas(loadedAtlas)

        const img = new Image()
        img.decoding = 'async'
        img.src = loadedPkg.atlasImage
        img.onload = () => {
          if (!cancelled) setAtlasImage(img)
        }
        img.onerror = () => {
          if (!cancelled) {
            setAtlasImage(null)
            setAssetError(true)
          }
        }

        if (loadedPkg.fallbackImage) {
          const fb = new Image()
          fb.decoding = 'async'
          fb.src = loadedPkg.fallbackImage
          fb.onload = () => {
            if (!cancelled) setFallbackImage(fb)
          }
        }
      } catch {
        if (!cancelled) {
          setAssetError(true)
          setAtlas(null)
          setAtlasImage(null)
        }
      }
    }

    void loadCharacterPackage()
    return () => {
      cancelled = true
    }
  }, [activeConfigId])

  // Track prefers-reduced-motion media changes
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = () => setReducedMotion(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  // Sync reducedMotion into scheduler state
  useEffect(() => {
    setCompanion((prev) => {
      if (prev.reducedMotion === reducedMotion) return prev
      const idleRange = getTagRange(atlas, 'idle')
      return reducedMotion
        ? {
            ...prev,
            reducedMotion: true,
            phase: 'idle',
            action: 'idle',
            frameIndex: 0,
            globalFrameIndex: idleRange.from,
            frameElapsedMs: 0,
            targetX: null,
          }
        : { ...prev, reducedMotion: false }
    })
  }, [reducedMotion, atlas])

  // Sync visualViewport height & soft keyboard detection + recalculate ledge bounds
  useEffect(() => {
    const syncViewport = () => {
      const vv = window.visualViewport
      const h = vv && vv.scale === 1 ? vv.height : window.innerHeight
      const w = vv && vv.scale === 1 ? vv.width : window.innerWidth
      setViewportWidth(w)
      setViewportHeight(h)
      if (shellRef.current) {
        shellRef.current.style.setProperty('--viewport-height', `${h}px`)
      }
      const isKb = Boolean(vv && vv.height < window.innerHeight * 0.76)
      setKeyboardCompact(isKb)
    }

    syncViewport()
    window.addEventListener('resize', syncViewport)
    window.visualViewport?.addEventListener('resize', syncViewport)
    return () => {
      window.removeEventListener('resize', syncViewport)
      window.visualViewport?.removeEventListener('resize', syncViewport)
    }
  }, [])

  // Measure actual companion ledge width via ResizeObserver so bounds never overflow composer
  useEffect(() => {
    const el = ledgeRef.current
    if (!el) return
    const updateBounds = () => {
      const rect = el.getBoundingClientRect()
      const bodyW = Math.round(displayHeightPx * 0.56)
      const halfSprite = Math.ceil(bodyW * 0.65) + 6
      const minX = Math.max(24, halfSprite)
      const maxX = Math.max(minX + 10, Math.floor(rect.width - halfSprite))
      setBounds({ minX, maxX, bodyWidthPx: bodyW })
      setCompanion((prev) => ({
        ...prev,
        x: Math.max(minX, Math.min(maxX, prev.x)),
        targetX: prev.targetX !== null ? Math.max(minX, Math.min(maxX, prev.targetX)) : null,
      }))
    }
    updateBounds()
    const ro = new ResizeObserver(updateBounds)
    ro.observe(el)
    return () => ro.disconnect()
  }, [displayHeightPx, compactAvatarMode, hideCompanion])

  // Persist session to sessionStorage (history restore never replays animations)
  useEffect(() => {
    savePersistedSession({
      sessionId,
      turns,
      memory,
      seenEventKeys: Array.from(seenEventKeysRef.current),
    })
  }, [sessionId, turns, memory])

  // Unified single requestAnimationFrame clock for animation & horizontal movement + visibility pause
  useEffect(() => {
    let rafId = 0
    let lastTs: number | null = null

    const onVisibilityChange = () => {
      if (document.hidden) {
        lastTs = null
      } else {
        // Drop any background backlog cleanly on resume
        lastTs = performance.now()
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    const loop = (ts: number) => {
      if (!document.hidden && !hideCompanion && !compactAvatarMode) {
        if (lastTs === null) {
          lastTs = ts
        } else {
          const dt = ts - lastTs
          lastTs = ts
          if (dt > 0) {
            setCompanion((prev) =>
              stepCompanionState({
                state: prev,
                dtMs: dt,
                pkg,
                atlas,
                bounds,
                speedScale: 1,
              }),
            )
          }
        }
      } else {
        lastTs = null
      }
      rafId = requestAnimationFrame(loop)
    }

    rafId = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(rafId)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [pkg, atlas, bounds, hideCompanion, compactAvatarMode])

  // Smart scroll tracking: follow bottom ONLY when user was already at bottom; park companion when reading history
  useEffect(() => {
    const pane = threadRef.current
    if (!pane) return
    const onScroll = () => {
      const gap = pane.scrollHeight - pane.clientHeight - pane.scrollTop
      const nearBottom = gap < 64
      followBottomRef.current = nearBottom
      setShowScrollLatest(!nearBottom && gap > 120)
      setCompanion((prev) =>
        prev.userReadingHistory === !nearBottom ? prev : { ...prev, userReadingHistory: !nearBottom },
      )
    }
    pane.addEventListener('scroll', onScroll, { passive: true })
    return () => pane.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    const pane = threadRef.current
    if (pane && followBottomRef.current) {
      pane.scrollTop = pane.scrollHeight
    }
  }, [turns.length, busy, demoToolsOpen])

  const scrollToLatest = useCallback(() => {
    const pane = threadRef.current
    if (!pane) return
    pane.scrollTop = pane.scrollHeight
    followBottomRef.current = true
    setShowScrollLatest(false)
    setCompanion((prev) => ({ ...prev, userReadingHistory: false }))
  }, [])

  const clearPendingTimers = useCallback(() => {
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current)
      pendingTimerRef.current = null
    }
    for (const id of scenarioTimersRef.current) {
      window.clearTimeout(id)
    }
    scenarioTimersRef.current = []
  }, [])

  useEffect(() => () => clearPendingTimers(), [clearPendingTimers])

  // Stop waiting for current in-flight reply
  const stopWaiting = useCallback(() => {
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current)
      pendingTimerRef.current = null
    }
    const reqId = activeRequestIdRef.current
    activeRequestIdRef.current = null
    setBusy(false)
    if (reqId) {
      setTurns((prev) =>
        prev.map((t) =>
          t.requestId === reqId && t.status === 'pending'
            ? { ...t, status: 'stopped', errorText: '已停止等待本次回复' }
            : t,
        ),
      )
    }
    setCompanion((prev) =>
      dispatchCompanionIntent({
        state: prev,
        pkg,
        atlas,
        bounds,
        intent: 'idle_rest',
        eventKey: null,
        seenEventKeys: seenEventKeysRef.current,
        triggerReason: '用户停止等待，回到安静待机',
        disabledActions,
      }),
    )
  }, [pkg, atlas, bounds, disabledActions])

  // Send a user message (or reroll existing last turn with same turnId + new requestId)
  const executeTurn = useCallback(
    (opts: {
      userText: string
      existingTurnId?: string
      rerollVariant?: number
      memoryOverride?: ConversationMemory
      sessionIdOverride?: string
      epochOverride?: number
    }) => {
      const clean = opts.userText.trim()
      if (!clean) return

      const isReroll = Boolean(opts.existingTurnId)
      const turnId = opts.existingTurnId ?? makeId('turn')
      const requestId = makeId('req')
      const targetSessionId = opts.sessionIdOverride ?? sessionId
      const targetEpoch = opts.epochOverride ?? sessionEpochRef.current
      const baseMemory = opts.memoryOverride ?? memory

      if (pendingTimerRef.current !== null) {
        window.clearTimeout(pendingTimerRef.current)
        pendingTimerRef.current = null
      }
      activeRequestIdRef.current = requestId
      setBusy(true)

      if (!isReroll) {
        setTurns((prev) => [
          ...prev,
          {
            id: turnId,
            requestId,
            userText: clean,
            status: 'pending',
            rerollCount: 0,
            timestamp: Date.now(),
          },
        ])
      } else {
        setTurns((prev) =>
          prev.map((t) =>
            t.id === turnId ? { ...t, requestId, status: 'pending', errorText: undefined } : t,
          ),
        )
      }

      // While waiting for reply: calm breathing idle (unless mid-roll fast landing handles itself)
      setCompanion((prev) =>
        dispatchCompanionIntent({
          state: prev,
          pkg,
          atlas,
          bounds,
          intent: 'idle_rest',
          eventKey: null,
          seenEventKeys: seenEventKeysRef.current,
          triggerReason: '等待角色回复，停下轻呼吸',
          disabledActions,
        }),
      )

      const finish = () => {
        // Strict session & request isolation: drop stale replies after reset/cancel!
        if (sessionEpochRef.current !== targetEpoch || activeRequestIdRef.current !== requestId) {
          return
        }
        pendingTimerRef.current = null
        activeRequestIdRef.current = null
        setBusy(false)

        if (faults.disconnectReply) {
          setTurns((prev) =>
            prev.map((t) =>
              t.id === turnId
                ? { ...t, status: 'error', errorText: '本地模拟回复已断开，可重试或关闭故障注入。' }
                : t,
            ),
          )
          setCompanion((prev) =>
            dispatchCompanionIntent({
              state: prev,
              pkg,
              atlas,
              bounds,
              intent: 'idle_rest',
              eventKey: null,
              seenEventKeys: seenEventKeysRef.current,
              triggerReason: '回复请求失败，安全回到待机',
              disabledActions,
            }),
          )
          return
        }

        const decision = evaluateLocalDialogueTurn({
          userText: clean,
          memory: { ...baseMemory, seed },
          workId: pkg.workId,
          characterId: pkg.characterId,
          sessionId: targetSessionId,
          turnId,
          requestId,
          isReroll,
          rerollVariant: opts.rerollVariant ?? 0,
          forcedMoodOverride: faults.injectInvalidMood ? 'unknown_glitch' : undefined,
        })

        setMemory(decision.nextMemory)
        setTurns((prev) =>
          prev.map((t) =>
            t.id === turnId
              ? {
                  ...t,
                  requestId,
                  reply: decision.reply,
                  intent: decision.intent,
                  triggerReason: decision.triggerReason,
                  status: 'completed',
                  errorText: undefined,
                  rerollCount: isReroll ? t.rerollCount + 1 : t.rerollCount,
                }
              : t,
          ),
        )

        const eventKey = `${targetSessionId}:${pkg.characterId}:${requestId}`
        setCompanion((prev) =>
          dispatchCompanionIntent({
            state: prev,
            pkg,
            atlas,
            bounds,
            intent: decision.intent,
            eventKey,
            seenEventKeys: seenEventKeysRef.current,
            triggerReason: decision.triggerReason,
            disabledActions,
          }),
        )
      }

      if (delayMs <= 0) {
        finish()
      } else {
        pendingTimerRef.current = window.setTimeout(finish, delayMs)
      }
    },
    [sessionId, memory, pkg, atlas, bounds, disabledActions, faults.disconnectReply, faults.injectInvalidMood, seed, delayMs],
  )

  const handleResetSession = useCallback(
    (opts?: { skipEntrance?: boolean }) => {
      clearPendingTimers()
      sessionEpochRef.current += 1
      activeRequestIdRef.current = null
      const nextSessionId = makeId('session')
      const freshMemory = createInitialMemory(seed)
      seenEventKeysRef.current = new Set()

      setBusy(false)
      setSessionId(nextSessionId)
      setTurns([])
      setMemory(freshMemory)
      setDraft('')
      followBottomRef.current = true
      setShowScrollLatest(false)

      setCompanion(
        createInitialCompanionState({
          sessionId: nextSessionId,
          characterId: pkg.characterId,
          bounds,
          skipEntrance: opts?.skipEntrance ?? false,
          reducedMotion,
          atlas,
        }),
      )
      return { nextSessionId, freshMemory, nextEpoch: sessionEpochRef.current }
    },
    [clearPendingTimers, seed, pkg.characterId, bounds, reducedMotion, atlas],
  )

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (busy || !draft.trim()) return
    const text = draft.trim()
    setDraft('')
    followBottomRef.current = true
    executeTurn({ userText: text })
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Strictly guard Chinese IME candidate selection Enter
    if (composingRef.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (!busy && draft.trim()) {
        const text = draft.trim()
        setDraft('')
        followBottomRef.current = true
        executeTurn({ userText: text })
      }
    }
  }

  const handleTypingActivity = (value: string) => {
    setDraft(value)
    // While typing, gently settle from walk into calm idle (do not abort an active shy/roll finish)
    if (value.trim().length > 0 && companionRef.current.phase === 'entrance') {
      setCompanion((prev) =>
        dispatchCompanionIntent({
          state: prev,
          pkg,
          atlas,
          bounds,
          intent: 'idle_rest',
          eventKey: null,
          seenEventKeys: seenEventKeysRef.current,
          triggerReason: '正在打字，停下轻呼吸等待',
          disabledActions,
        }),
      )
    }
  }

  // Pointer drag & tap directly on Maomao herself (never blocks thread scroll/text selection)
  const dragRef = useRef<{
    pointerId: number
    startClientX: number
    startActorX: number
    moved: boolean
  } | null>(null)

  const handleActorPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startActorX: companionRef.current.x,
      moved: false,
    }
  }

  const handleActorPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    const dx = e.clientX - drag.startClientX
    if (Math.abs(dx) > 7) {
      drag.moved = true
      const nextX = Math.max(bounds.minX, Math.min(bounds.maxX, drag.startActorX + dx))
      setCompanion((prev) => ({
        ...prev,
        phase: 'dragging',
        x: nextX,
        facing: dx >= 0 ? 'right' : 'left',
        targetX: null,
        triggerReason: '手指拖动小人沿输入框上沿移动',
      }))
    }
  }

  const handleActorPointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    dragRef.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }

    if (drag.moved) {
      const idleRange = getTagRange(atlas, 'idle')
      setCompanion((prev) => ({
        ...prev,
        phase: 'idle',
        action: 'idle',
        frameIndex: 0,
        globalFrameIndex: idleRange.from,
        frameElapsedMs: 0,
        x: Math.max(bounds.minX, Math.min(bounds.maxX, prev.x)),
        triggerReason: '拖动松手，在有效范围内落稳待机',
      }))
    } else {
      // Gentle tap reaction using existing shy/idle sprite (no image generation, no chat entry)
      const tapIntent: PerformanceIntent = companionRef.current.quietMode ? 'idle_rest' : 'tap_react'
      setCompanion((prev) =>
        dispatchCompanionIntent({
          state: prev,
          pkg,
          atlas,
          bounds,
          intent: tapIntent,
          eventKey: null,
          seenEventKeys: seenEventKeysRef.current,
          triggerReason: companionRef.current.quietMode ? '安静陪伴中轻点，保持安稳不动' : '手指轻点小人，克制害羞回应',
          disabledActions,
        }),
      )
    }
  }

  // Demo tools live action preview (does NOT write to chat history)
  const handleTriggerLiveAction = useCallback(
    (action: MaomaoActionTag) => {
      const intentMap: Record<MaomaoActionTag, PerformanceIntent> = {
        idle: 'idle_rest',
        walk: 'curious_step',
        shy: 'bashful_react',
        roll: 'playful_tumble',
      }
      setCompanion((prev) =>
        dispatchCompanionIntent({
          state: prev,
          pkg,
          atlas,
          bounds,
          intent: intentMap[action],
          eventKey: null,
          seenEventKeys: seenEventKeysRef.current,
          triggerReason: `演示工具实景试播：${action}（不写入聊天记录）`,
          disabledActions,
          forceReplay: true,
        }),
      )
    },
    [pkg, atlas, bounds, disabledActions],
  )

  // Reproducible Section 8 scenario runner using exact same message pipeline
  const handleRunScenario = useCallback(
    (scenarioId: string) => {
      const { nextSessionId, freshMemory, nextEpoch } = handleResetSession({ skipEntrance: true })

      const scriptMap: Record<string, string[]> = {
        'seed-curious': ['上次你找的稀有种子，我拿到了', '你想看看吗？'],
        'hurtful-note': ['有人把嘲笑我的话写在纸上，我很难受', '你想看看吗？'],
        'shy-vs-run': ['你刚才是不是脸红了？', '我脸红是因为跑步，和你没关系'],
        'roll-light': ['这儿有块软垫，你能打个滚吗？'],
        'roll-sad': ['今天我很难过，先安静陪我吧', '这儿有块软垫，你能打个滚吗？'],
      }
      const lines = scriptMap[scenarioId]
      if (!lines) return

      let runningMemory = freshMemory
      lines.forEach((line, idx) => {
        const wait = idx * (delayMs + 1450)
        const tid = window.setTimeout(() => {
          if (sessionEpochRef.current !== nextEpoch) return
          const simDecision = evaluateLocalDialogueTurn({
            userText: line,
            memory: { ...runningMemory, seed },
            workId: pkg.workId,
            characterId: pkg.characterId,
            sessionId: nextSessionId,
            turnId: 'preview-memory',
            requestId: 'preview-memory',
          })
          const prevMem = runningMemory
          runningMemory = simDecision.nextMemory
          executeTurn({
            userText: line,
            memoryOverride: prevMem,
            sessionIdOverride: nextSessionId,
            epochOverride: nextEpoch,
          })
        }, wait)
        scenarioTimersRef.current.push(tid)
      })
    },
    [handleResetSession, delayMs, seed, pkg.workId, pkg.characterId, executeTurn],
  )

  // Dedicated test for mid-roll serious interrupt (Section 7 & 8)
  const handleSimulateMidRollInterrupt = useCallback(() => {
    setCompanion((prev) =>
      dispatchCompanionIntent({
        state: prev,
        pkg,
        atlas,
        bounds,
        intent: 'playful_tumble',
        eventKey: null,
        seenEventKeys: seenEventKeysRef.current,
        triggerReason: '启动翻滚以检验中途严肃打断',
        disabledActions,
        forceReplay: true,
      }),
    )
    const tid = window.setTimeout(() => {
      executeTurn({ userText: '今天我很难过，先安静陪我吧' })
    }, 340)
    scenarioTimersRef.current.push(tid)
  }, [pkg, atlas, bounds, disabledActions, executeTurn])

  const atlasUnavailable = faults.corruptAtlas || assetError || !atlasImage || !atlas
  const showLedgeCompanion = !hideCompanion && !compactAvatarMode && (!atlasUnavailable || Boolean(fallbackImage))
  const showHeaderMiniAvatar = !hideCompanion && (compactAvatarMode || (atlasUnavailable && Boolean(fallbackImage)))

  const lastCompletedTurn = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i].status === 'completed') return turns[i]
    }
    return null
  }, [turns])

  const actorLeftPx = Math.round(companion.x - frameBoxSizePx / 2)
  const footOffsetPx = Math.round((pkg.display.footPadPx / pkg.display.frameHeightPx) * frameBoxSizePx)

  return (
    <div
      className="chat-shell"
      ref={shellRef}
      data-keyboard={keyboardCompact || undefined}
      data-companion-action={companion.action}
      data-companion-phase={companion.phase}
      data-companion-frame={companion.globalFrameIndex}
      data-companion-x={Math.round(companion.x)}
    >
      <header className="chat-header">
        <div className="chat-identity">
          {showHeaderMiniAvatar && fallbackImage && (
            <span className="chat-mini-avatar" data-testid="compact-header-avatar">
              <img src={fallbackImage.src} alt={pkg.displayName} />
            </span>
          )}
          <div className="chat-title-group">
            <div className="chat-title-row">
              <h1>{pkg.displayName}</h1>
              <span className="chat-role-badge">试聊</span>
            </div>
            <p className="chat-subtitle">{pkg.workTitle} · {pkg.subtitle}</p>
          </div>
        </div>

        <div className="chat-header-actions">
          <button
            type="button"
            className="hdr-btn"
            data-testid="reset-session-btn"
            onClick={() => handleResetSession()}
          >
            重置
          </button>
          <button
            type="button"
            className={`hdr-btn ${settingsOpen ? 'is-active' : ''}`}
            data-testid="settings-toggle-btn"
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((o) => !o)}
          >
            设置
          </button>
          <button
            type="button"
            className={`hdr-btn ${demoToolsOpen ? 'is-active' : ''}`}
            data-testid="demo-tools-toggle-btn"
            aria-expanded={demoToolsOpen}
            onClick={() => {
              setSettingsOpen(false)
              setDemoToolsOpen((o) => !o)
            }}
          >
            演示工具
          </button>
        </div>

        {settingsOpen && (
          <div className="settings-popover" role="dialog" aria-label="聊天显示设置" data-testid="settings-popover">
            <label className="settings-toggle">
              <span>
                隐藏小人
                <small>仅保留纯净文字对话</small>
              </span>
              <input
                type="checkbox"
                data-testid="toggle-hide-companion"
                checked={hideCompanion}
                onChange={(e) => setHideCompanion(e.target.checked)}
              />
            </label>
            <label className="settings-toggle">
              <span>
                减少动效
                <small>遵循 prefers-reduced-motion</small>
              </span>
              <input
                type="checkbox"
                data-testid="toggle-reduced-motion"
                checked={reducedMotion}
                onChange={(e) => setReducedMotion(e.target.checked)}
              />
            </label>
          </div>
        )}
      </header>

      <DemoToolsDrawer
        open={demoToolsOpen}
        onClose={() => setDemoToolsOpen(false)}
        atlasImage={atlasImage}
        fallbackImage={fallbackImage}
        atlas={atlas}
        pkg={pkg}
        liveState={companion}
        delayMs={delayMs}
        onDelayChange={setDelayMs}
        seed={seed}
        onSeedChange={setSeed}
        faults={faults}
        onFaultsChange={setFaults}
        activeConfigId={activeConfigId}
        onSwitchConfig={setActiveConfigId}
        onRunScenario={handleRunScenario}
        onTriggerLiveAction={handleTriggerLiveAction}
        onSimulateMidRollInterrupt={handleSimulateMidRollInterrupt}
      />

      <main
        className={`chat-thread ${showLedgeCompanion ? 'has-ledge-companion' : ''}`}
        ref={threadRef}
        role="log"
        aria-live="polite"
        data-testid="chat-thread"
      >
        <div className="chat-thread-inner">
          <section className="opening-block" data-testid="opening-block">
            <div className="speaker-row">
              <span className="speaker-name">{pkg.displayName}</span>
            </div>
            <p className="opening-line">{MAOMAO_OPENING_LINE}</p>

            {turns.length === 0 && (
              <div className="starter-list" data-testid="starter-prompts">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="starter-chip"
                    disabled={busy}
                    onClick={() => {
                      followBottomRef.current = true
                      executeTurn({ userText: prompt })
                      textareaRef.current?.focus()
                    }}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}
          </section>

          {turns.map((turn) => {
            const moodLabel = turn.reply ? MOOD_LABELS[turn.reply.mood] : ''
            const isLatestCompleted = lastCompletedTurn?.id === turn.id
            return (
              <article key={turn.id} className="turn-group" data-testid="chat-turn">
                <p className="reader-bubble">{turn.userText}</p>

                {turn.status === 'pending' && (
                  <div className="pending-row" role="status" data-testid="pending-row">
                    <span>{pkg.displayName}正在回话…</span>
                    <button
                      type="button"
                      className="pending-stop-btn"
                      data-testid="stop-waiting-btn"
                      onClick={stopWaiting}
                    >
                      停止等待
                    </button>
                  </div>
                )}

                {turn.status === 'stopped' && (
                  <div className="error-notice" role="status">
                    <span>{turn.errorText ?? '已取消等待'}</span>
                    <button
                      type="button"
                      onClick={() =>
                        executeTurn({ userText: turn.userText, existingTurnId: turn.id, rerollVariant: turn.rerollCount })
                      }
                    >
                      重新发送
                    </button>
                  </div>
                )}

                {turn.status === 'error' && (
                  <div className="error-notice" role="alert" data-testid="reply-error-notice">
                    <span>{turn.errorText ?? '回复暂时不可用'}</span>
                    <button
                      type="button"
                      data-testid="retry-turn-btn"
                      onClick={() =>
                        executeTurn({ userText: turn.userText, existingTurnId: turn.id, rerollVariant: turn.rerollCount })
                      }
                    >
                      重试
                    </button>
                  </div>
                )}

                {turn.status === 'completed' && turn.reply && (
                  <div className="character-turn" data-testid="character-reply" data-mood={turn.reply.mood}>
                    <div className="speaker-row">
                      <span className="speaker-name">{pkg.displayName}</span>
                      {moodLabel && (
                        <span className={`mood-pill mood-${turn.reply.mood}`}>{moodLabel}</span>
                      )}
                    </div>
                    {turn.reply.cue && <p className="scene-cue">{turn.reply.cue}</p>}
                    <p className="character-answer">{turn.reply.answer}</p>
                    {isLatestCompleted && (
                      <div className="turn-actions">
                        <button
                          type="button"
                          className="inline-link-btn"
                          data-testid="reroll-btn"
                          disabled={busy}
                          onClick={() =>
                            executeTurn({
                              userText: turn.userText,
                              existingTurnId: turn.id,
                              rerollVariant: turn.rerollCount + 1,
                            })
                          }
                        >
                          换个回答
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </article>
            )
          })}
        </div>
      </main>

      <footer className="composer-dock" data-testid="composer-dock">
        {showScrollLatest && (
          <button
            type="button"
            className="scroll-latest-btn"
            data-testid="scroll-latest-btn"
            onClick={scrollToLatest}
          >
            回到底部 ↓
          </button>
        )}

        {showLedgeCompanion && (
          <div className="companion-ledge" ref={ledgeRef} data-testid="companion-ledge">
            <div
              className={`companion-actor ${companion.phase === 'dragging' ? 'is-dragging' : ''}`}
              data-testid="companion-actor"
              role="button"
              tabIndex={0}
              aria-label={`${pkg.displayName}（当前动作：${companion.action}，轻点或拖动互动）`}
              style={{
                width: `${frameBoxSizePx}px`,
                height: `${frameBoxSizePx}px`,
                transform: `translate3d(${actorLeftPx}px, ${footOffsetPx}px, 0)`,
              }}
              onPointerDown={handleActorPointerDown}
              onPointerMove={handleActorPointerMove}
              onPointerUp={handleActorPointerEnd}
              onPointerCancel={handleActorPointerEnd}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  handleTriggerLiveAction('shy')
                }
              }}
            >
              <SpriteCanvas
                atlasImage={atlasImage}
                fallbackImage={fallbackImage}
                atlas={atlas}
                pkg={pkg}
                action={companion.action}
                localFrameIndex={companion.frameIndex}
                globalFrameIndex={companion.globalFrameIndex}
                facing={companion.facing}
                displayHeightPx={displayHeightPx}
                showGuides={false}
                forceFallback={atlasUnavailable}
              />
            </div>
          </div>
        )}

        <form className="composer-form" onSubmit={handleSubmit}>
          <textarea
            ref={textareaRef}
            className="composer-textarea"
            data-testid="chat-input"
            rows={1}
            maxLength={1500}
            aria-label={`对${pkg.displayName}说`}
            placeholder={`对${pkg.displayName}说点什么…`}
            value={draft}
            disabled={busy}
            onChange={(e) => handleTypingActivity(e.target.value)}
            onCompositionStart={() => {
              composingRef.current = true
            }}
            onCompositionEnd={() => {
              composingRef.current = false
            }}
            onKeyDown={handleKeyDown}
          />
          <button
            type="submit"
            className="send-btn"
            data-testid="send-btn"
            aria-label="发送"
            disabled={busy || !draft.trim()}
          >
            ↑
          </button>
        </form>
      </footer>
    </div>
  )
}
