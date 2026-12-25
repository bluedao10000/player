import type { CompanionTurnCandidate } from './types'

export const PENDING_EVENT_TTL_MS = 3500

export interface ConversationIdentityInput {
  accountId: string | undefined
  guestId: string | undefined
  work: string
  chapter: string
  revision: number | undefined
  sceneId: string | undefined
  rawSceneCharacter: string | undefined
  sessionId: string | undefined
  initialTurnCount: number
}

export interface ConversationSnapshot {
  localConversationId: string
  scopeKey: string
  skipEntrance: boolean
  boundSessionId: string | undefined
}

/**
 * Lives above `<SceneChat key={storage} />` inside `EpisodeRoleplayPanel` so that first-time
 * guest promotion (`guest` -> `<guest-uuid>`) binds the newly created session in place without
 * replaying entrance or losing turn dedup state, while true account switches, scene changes,
 * session switches, and explicit restarts strictly isolate and reset all playback state.
 */
export class CompanionConversationTracker {
  private seq = 0
  private localConversationId = ''
  private accountId: string | undefined = undefined
  private guestId: string | undefined = undefined
  private sceneKey = ''
  private boundSessionId: string | undefined = undefined
  private entered = false
  private skipEntrance = false
  private seenEventKeys = new Set<string>()
  private pendingEvent: { candidate: CompanionTurnCandidate; expiresAt: number } | null = null

  private buildSceneKey(input: Pick<ConversationIdentityInput, 'work' | 'chapter' | 'revision' | 'sceneId' | 'rawSceneCharacter'>): string {
    return `${input.work}|${input.chapter}|${input.revision ?? ''}|${input.sceneId ?? ''}|${input.rawSceneCharacter ?? ''}`
  }

  private buildScopeKey(): string {
    const reader = this.accountId ? `acct:${this.accountId}` : this.guestId ? `guest:${this.guestId}` : 'guest:anon'
    return `${reader}|${this.sceneKey}`
  }

  private reset(
    accountId: string | undefined,
    guestId: string | undefined,
    sceneKey: string,
    sessionId: string | undefined,
    skipEntrance: boolean,
  ): void {
    this.seq += 1
    this.localConversationId = `conv-${this.seq}`
    this.accountId = accountId
    this.guestId = guestId
    this.sceneKey = sceneKey
    this.boundSessionId = sessionId
    this.entered = skipEntrance
    this.skipEntrance = skipEntrance
    this.seenEventKeys.clear()
    this.pendingEvent = null
  }

  /** Synchronizes tracker with current render state; returns active conversation snapshot. */
  sync(input: ConversationIdentityInput): ConversationSnapshot {
    const nextSceneKey = this.buildSceneKey(input)

    if (!input.sceneId) {
      if (this.sceneKey !== '' || this.localConversationId === '') {
        this.reset(input.accountId, input.guestId, '', undefined, false)
      }
      return this.snapshot()
    }

    const accountChanged = input.accountId !== this.accountId
    // Guest promotion: anonymous guest (no accountId, no guestId) acquires a guestId for the same scene.
    const isGuestPromotion =
      !accountChanged &&
      !input.accountId &&
      this.guestId === undefined &&
      Boolean(input.guestId) &&
      nextSceneKey === this.sceneKey
    const guestChanged = !accountChanged && !isGuestPromotion && input.guestId !== this.guestId
    const sceneChanged = nextSceneKey !== this.sceneKey

    if (!this.localConversationId || accountChanged || guestChanged || sceneChanged) {
      const skip = Boolean(input.sessionId) || input.initialTurnCount > 0
      this.reset(input.accountId, input.guestId, nextSceneKey, input.sessionId, skip)
      return this.snapshot()
    }

    if (isGuestPromotion) {
      this.guestId = input.guestId
    }

    // Session binding transitions within the same scene & reader
    if (input.sessionId && !this.boundSessionId) {
      // First session created in place (same conversation) vs restored existing session with turns
      this.boundSessionId = input.sessionId
      if (input.initialTurnCount > 0 && !this.entered) {
        this.skipEntrance = true
        this.entered = true
      }
    } else if (input.sessionId && this.boundSessionId && input.sessionId !== this.boundSessionId) {
      // Switched to a different session in the same scene
      this.reset(input.accountId, input.guestId, nextSceneKey, input.sessionId, true)
    } else if (!input.sessionId && this.boundSessionId) {
      // Returned to pre-session state (e.g. new chat on same scene)
      this.reset(input.accountId, input.guestId, nextSceneKey, undefined, false)
    }

    return this.snapshot()
  }

  /** Called right when a new session is created during first `send()` so it binds in place without re-entering. */
  bindCreatedSessionInPlace(sessionId: string, guestId?: string): void {
    if (!this.accountId && guestId && !this.guestId) {
      this.guestId = guestId
    }
    if (!this.boundSessionId) {
      this.boundSessionId = sessionId
    }
  }

  /** Called on explicit "开始新对话" even if targeting the exact same scene. */
  restartScene(): void {
    this.reset(this.accountId, this.guestId, this.sceneKey, undefined, false)
  }

  /** Called on explicit "接着上次聊" so resuming an existing session never re-enters or replays old turns. */
  prepareResume(sessionId: string): void {
    this.reset(this.accountId, this.guestId, this.sceneKey, sessionId, true)
  }

  /** Called when leaving the active scene ("返回 / 换一幕"). */
  leaveScene(): void {
    this.reset(this.accountId, this.guestId, '', undefined, false)
  }

  markEntered(conversationId: string): void {
    if (conversationId === this.localConversationId) {
      this.entered = true
      this.skipEntrance = true
    }
  }

  hasEntered(conversationId: string): boolean {
    return conversationId === this.localConversationId && this.entered
  }

  hasSeenEvent(dedupKey: string): boolean {
    return this.seenEventKeys.has(dedupKey)
  }

  markEventSeen(dedupKey: string): void {
    this.seenEventKeys.add(dedupKey)
  }

  getSeenEventKeys(): Set<string> {
    return this.seenEventKeys
  }

  enqueueCandidate(candidate: CompanionTurnCandidate, now = Date.now()): boolean {
    if (this.seenEventKeys.has(candidate.dedupKey)) return false
    // Keep only the latest pending candidate with a short TTL.
    this.pendingEvent = { candidate, expiresAt: now + PENDING_EVENT_TTL_MS }
    return true
  }

  consumePendingCandidate(conversationId: string, now = Date.now()): CompanionTurnCandidate | null {
    if (conversationId !== this.localConversationId) return null
    const pending = this.pendingEvent
    if (!pending) return null
    this.pendingEvent = null
    if (now > pending.expiresAt) return null
    if (this.seenEventKeys.has(pending.candidate.dedupKey)) return null
    return pending.candidate
  }

  clearPending(): void {
    this.pendingEvent = null
  }

  snapshot(): ConversationSnapshot {
    return {
      localConversationId: this.localConversationId,
      scopeKey: this.buildScopeKey(),
      skipEntrance: this.skipEntrance || this.entered,
      boundSessionId: this.boundSessionId,
    }
  }
}
