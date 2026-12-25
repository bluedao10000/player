import { describe, expect, it } from 'vitest'
import maomaoPkgRaw from '../../../public/characters/maomao/character.json'
import alioPkgRaw from '../../../public/characters/alio-mock/character.json'
import maomaoAtlasRaw from '../../../public/characters/maomao/atlas.json'
import {
  createInitialCompanionState,
  dispatchCompanionIntent,
  resolveIntentAction,
  stepCompanionState,
  type BoundsPx,
} from '../companionScheduler'
import { createInitialMemory, evaluateLocalDialogueTurn } from '../dialogueEngine'
import {
  normalizeRoleplayReply,
  type AsepriteAtlas,
  type CharacterPackageConfig,
} from '../../types/companion'

const maomaoPkg = maomaoPkgRaw as unknown as CharacterPackageConfig
const alioPkg = alioPkgRaw as unknown as CharacterPackageConfig
const maomaoAtlas = maomaoAtlasRaw as unknown as AsepriteAtlas

const BOUNDS: BoundsPx = { minX: 40, maxX: 340, bodyWidthPx: 48 }

describe('normalizeRoleplayReply protocol', () => {
  it('normalizes both line and answer fields and falls back on invalid mood', () => {
    const fromModel = normalizeRoleplayReply(
      { mood: 'flustered', cue: '低头理了理衣袖', line: '你刚才说的那包种子呢？' },
      { workId: 'w1', characterId: 'maomao', sessionId: 's1', turnId: 't1', requestId: 'r1' },
    )
    expect(fromModel.mood).toBe('flustered')
    expect(fromModel.answer).toBe('你刚才说的那包种子呢？')
    expect(fromModel.moodWasFallback).toBe(false)

    const fromInvalid = normalizeRoleplayReply(
      { mood: 'berserk_invalid', cue: '', answer: '测试文本' },
      { workId: 'w1', characterId: 'maomao', sessionId: 's1', turnId: 't2', requestId: 'r2' },
    )
    expect(fromInvalid.mood).toBe('calm')
    expect(fromInvalid.moodWasFallback).toBe(true)
  })
})

describe('dialogueEngine contextual understanding (Section 8)', () => {
  it('handles identical sentence differently based on prior context (seed vs hurtful note)', () => {
    // Context A: rare seed
    let memA = createInitialMemory(42)
    const a1 = evaluateLocalDialogueTurn({
      userText: '上次你找的稀有种子，我拿到了',
      memory: memA,
      workId: 'w',
      characterId: 'maomao',
      sessionId: 'sA',
      turnId: 't1',
      requestId: 'r1',
    })
    memA = a1.nextMemory
    const a2 = evaluateLocalDialogueTurn({
      userText: '你想看看吗？',
      memory: memA,
      workId: 'w',
      characterId: 'maomao',
      sessionId: 'sA',
      turnId: 't2',
      requestId: 'r2',
    })
    const a2Alt = evaluateLocalDialogueTurn({
      userText: '要给你看一眼吗',
      memory: memA,
      workId: 'w',
      characterId: 'maomao',
      sessionId: 'sA',
      turnId: 't3',
      requestId: 'r3',
    })
    expect(a2.intent).toBe('curious_step')
    expect(a2Alt.intent).toBe('curious_step')

    // Context B: hurtful note
    let memB = createInitialMemory(42)
    const b1 = evaluateLocalDialogueTurn({
      userText: '有人把嘲笑我的话写在纸上，我很难受',
      memory: memB,
      workId: 'w',
      characterId: 'maomao',
      sessionId: 'sB',
      turnId: 't1',
      requestId: 'r1',
    })
    memB = b1.nextMemory
    const b2 = evaluateLocalDialogueTurn({
      userText: '你想看看吗？',
      memory: memB,
      workId: 'w',
      characterId: 'maomao',
      sessionId: 'sB',
      turnId: 't2',
      requestId: 'r2',
    })
    const b2Alt = evaluateLocalDialogueTurn({
      userText: '要给你看一眼吗',
      memory: memB,
      workId: 'w',
      characterId: 'maomao',
      sessionId: 'sB',
      turnId: 't3',
      requestId: 'r3',
    })
    expect(b2.intent).toBe('quiet_companion')
    expect(b2Alt.intent).toBe('quiet_companion')
  })

  it('avoids keyword misfires on emotional reversal and quiet request', () => {
    let mem = createInitialMemory(7)
    const r1 = evaluateLocalDialogueTurn({
      userText: '我好开心',
      memory: mem,
      workId: 'w',
      characterId: 'maomao',
      sessionId: 's1',
      turnId: 't1',
      requestId: 'r1',
    })
    expect(r1.reply.mood).toBe('warm')
    mem = r1.nextMemory

    const r2 = evaluateLocalDialogueTurn({
      userText: '我装得很开心，其实很难过',
      memory: mem,
      workId: 'w',
      characterId: 'maomao',
      sessionId: 's1',
      turnId: 't2',
      requestId: 'r2',
    })
    expect(r2.intent).toBe('quiet_companion')
    mem = r2.nextMemory

    const r3 = evaluateLocalDialogueTurn({
      userText: '先别逗我，坐一会儿吧',
      memory: mem,
      workId: 'w',
      characterId: 'maomao',
      sessionId: 's1',
      turnId: 't3',
      requestId: 'r3',
    })
    expect(r3.intent).toBe('quiet_companion')
  })

  it('distinguishes character shyness from user self-attribution', () => {
    const mem = createInitialMemory(42)
    const tease = evaluateLocalDialogueTurn({
      userText: '你刚才是不是脸红了？',
      memory: mem,
      workId: 'w',
      characterId: 'maomao',
      sessionId: 's1',
      turnId: 't1',
      requestId: 'r1',
    })
    expect(tease.reply.mood).toBe('flustered')
    expect(tease.intent).toBe('bashful_react')

    const running = evaluateLocalDialogueTurn({
      userText: '我脸红是因为跑步，和你没关系',
      memory: mem,
      workId: 'w',
      characterId: 'maomao',
      sessionId: 's1',
      turnId: 't2',
      requestId: 'r2',
    })
    expect(running.reply.mood).toBe('calm')
    expect(running.intent).toBe('idle_rest')
  })

  it('gates roll by relaxed vs sad/quiet context and negation', () => {
    const fresh = createInitialMemory(42)
    const okRoll = evaluateLocalDialogueTurn({
      userText: '这儿有块软垫，你能打个滚吗？',
      memory: fresh,
      workId: 'w',
      characterId: 'maomao',
      sessionId: 's1',
      turnId: 't1',
      requestId: 'r1',
    })
    expect(okRoll.intent).toBe('playful_tumble')

    const sad = evaluateLocalDialogueTurn({
      userText: '今天我很难过，先安静陪我吧',
      memory: fresh,
      workId: 'w',
      characterId: 'maomao',
      sessionId: 's2',
      turnId: 't1',
      requestId: 'r1',
    })
    const blockedRoll = evaluateLocalDialogueTurn({
      userText: '这儿有块软垫，你能打个滚吗？',
      memory: sad.nextMemory,
      workId: 'w',
      characterId: 'maomao',
      sessionId: 's2',
      turnId: 't2',
      requestId: 'r2',
    })
    expect(blockedRoll.intent).toBe('quiet_companion')

    const negatedRoll = evaluateLocalDialogueTurn({
      userText: '别打滚',
      memory: fresh,
      workId: 'w',
      characterId: 'maomao',
      sessionId: 's3',
      turnId: 't1',
      requestId: 'r1',
    })
    expect(negatedRoll.intent).toBe('idle_rest')
  })
})

describe('companionScheduler state machine, interrupts, bounds & config isolation', () => {
  it('deduplicates identical requestId yet replays consecutive identical actions on new requestId', () => {
    const seen = new Set<string>()
    let state = createInitialCompanionState({
      sessionId: 's1',
      characterId: 'maomao',
      bounds: BOUNDS,
      skipEntrance: true,
      atlas: maomaoAtlas,
    })

    state = dispatchCompanionIntent({
      state,
      pkg: maomaoPkg,
      atlas: maomaoAtlas,
      bounds: BOUNDS,
      intent: 'bashful_react',
      eventKey: 's1:maomao:req-1',
      seenEventKeys: seen,
      triggerReason: 'first shy',
    })
    expect(state.action).toBe('shy')
    const nonce1 = state.playNonce

    // Advance 320ms in realistic frames into frame 1 of shy (frame 0 is 220ms)
    for (let i = 0; i < 4; i++) {
      state = stepCompanionState({ state, dtMs: 80, pkg: maomaoPkg, atlas: maomaoAtlas, bounds: BOUNDS })
    }
    expect(state.frameIndex).toBeGreaterThan(0)

    // Huge single dt spike (simulating background tab resume) must clamp and never burst through the whole animation
    const spiked = stepCompanionState({ state, dtMs: 5000, pkg: maomaoPkg, atlas: maomaoAtlas, bounds: BOUNDS })
    expect(spiked.action).toBe('shy')

    // Duplicate event key must NOT replay
    const dupState = dispatchCompanionIntent({
      state,
      pkg: maomaoPkg,
      atlas: maomaoAtlas,
      bounds: BOUNDS,
      intent: 'bashful_react',
      eventKey: 's1:maomao:req-1',
      seenEventKeys: seen,
      triggerReason: 'duplicate shy',
    })
    expect(dupState.playNonce).toBe(nonce1)

    // New requestId (e.g. reroll or consecutive turn) MUST restart from frame 0
    const replayState = dispatchCompanionIntent({
      state,
      pkg: maomaoPkg,
      atlas: maomaoAtlas,
      bounds: BOUNDS,
      intent: 'bashful_react',
      eventKey: 's1:maomao:req-2',
      seenEventKeys: seen,
      triggerReason: 'second consecutive shy',
    })
    expect(replayState.action).toBe('shy')
    expect(replayState.frameIndex).toBe(0)
    expect(replayState.playNonce).toBe(nonce1 + 1)
  })

  it('safely lands mid-roll when interrupted by serious reply without freezing inverted', () => {
    const seen = new Set<string>()
    let state = createInitialCompanionState({
      sessionId: 's1',
      characterId: 'maomao',
      bounds: BOUNDS,
      skipEntrance: true,
      atlas: maomaoAtlas,
    })

    state = dispatchCompanionIntent({
      state,
      pkg: maomaoPkg,
      atlas: maomaoAtlas,
      bounds: BOUNDS,
      intent: 'playful_tumble',
      eventKey: 's1:maomao:r1',
      seenEventKeys: seen,
      triggerReason: 'roll',
    })
    // Advance into inverted frame (frame 3)
    for (let i = 0; i < 4; i++) {
      state = stepCompanionState({ state, dtMs: 115, pkg: maomaoPkg, atlas: maomaoAtlas, bounds: BOUNDS })
    }
    expect(state.action).toBe('roll')
    expect(state.frameIndex).toBeGreaterThanOrEqual(2)
    expect(state.frameIndex).toBeLessThanOrEqual(5)

    // Serious quiet interrupt arrives mid-roll!
    state = dispatchCompanionIntent({
      state,
      pkg: maomaoPkg,
      atlas: maomaoAtlas,
      bounds: BOUNDS,
      intent: 'quiet_companion',
      eventKey: 's1:maomao:r2',
      seenEventKeys: seen,
      triggerReason: 'serious interrupt',
    })
    expect(state.phase).toBe('roll_fast_landing')
    expect(state.frameIndex).toBeGreaterThanOrEqual(5)

    // Step forward ~300ms -> lands cleanly back into idle
    for (let i = 0; i < 8; i++) {
      state = stepCompanionState({ state, dtMs: 55, pkg: maomaoPkg, atlas: maomaoAtlas, bounds: BOUNDS })
    }
    expect(state.phase).toBe('idle')
    expect(state.action).toBe('idle')
    expect(state.quietMode).toBe(true)
  })

  it('keeps roll strictly inside left and right bounds by flipping direction near edges', () => {
    const seen = new Set<string>()
    let state = createInitialCompanionState({
      sessionId: 's1',
      characterId: 'maomao',
      bounds: BOUNDS,
      skipEntrance: true,
      atlas: maomaoAtlas,
    })
    // Park right at the right boundary facing right
    state = { ...state, x: BOUNDS.maxX - 2, facing: 'right' }

    state = dispatchCompanionIntent({
      state,
      pkg: maomaoPkg,
      atlas: maomaoAtlas,
      bounds: BOUNDS,
      intent: 'playful_tumble',
      eventKey: 's1:maomao:edge-r',
      seenEventKeys: seen,
      triggerReason: 'roll near right wall',
    })
    expect(state.facing).toBe('left')
    for (let i = 0; i < 16; i++) {
      state = stepCompanionState({ state, dtMs: 80, pkg: maomaoPkg, atlas: maomaoAtlas, bounds: BOUNDS })
      expect(state.x).toBeGreaterThanOrEqual(BOUNDS.minX)
      expect(state.x).toBeLessThanOrEqual(BOUNDS.maxX)
    }
  })

  it('verifies swappable character packages (maomao vs alio-mock) and missing-action fallback', () => {
    const maomaoTags = new Set(maomaoAtlas.meta.frameTags.map((t) => t.name))
    const maomaoShy = resolveIntentAction(maomaoPkg, 'bashful_react', maomaoTags)
    expect(maomaoShy.action).toBe('shy')
    expect(maomaoShy.usedFallback).toBe(false)

    // Simulate missing roll asset -> safe fallback to idle
    const missingRoll = resolveIntentAction(maomaoPkg, 'playful_tumble', maomaoTags, new Set(['roll']))
    expect(missingRoll.action).toBe('idle')
    expect(missingRoll.usedFallback).toBe(true)

    // Alio mock config maps bashful_react -> hat_pull when available, falls back to idle when absent
    const alioWithArt = resolveIntentAction(alioPkg, 'bashful_react', new Set(['idle', 'hat_pull']))
    expect(alioWithArt.action).toBe('hat_pull')
    const alioNoArt = resolveIntentAction(alioPkg, 'bashful_react', new Set(['idle']))
    expect(alioNoArt.action).toBe('idle')
    expect(alioNoArt.usedFallback).toBe(true)
  })
})
