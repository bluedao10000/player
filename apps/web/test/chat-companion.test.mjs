import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const webRoot = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({
  root: webRoot,
  configFile: false,
  server: { middlewareMode: true, ws: false, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
})
test.after(() => vite.close())

const { sha256Hex, castAliasForName, buildCastIdMap } = await vite.ssrLoadModule('/src/features/worlds/roleplay-cast.ts')
const { resolveCompanionIdentity } = await vite.ssrLoadModule('/src/features/worlds/companion/identity.ts')
const { isCompanionAllowed, isManifestDrivenAllowlist } = await vite.ssrLoadModule('/src/features/worlds/companion/config.ts')
const { resolveApprovedCompanionUrl, parseCompanionManifest } = await vite.ssrLoadModule('/src/features/worlds/companion/manifest.ts')
const { listRegisteredProductionPackKeys, validateCompanionPackConfig } = await vite.ssrLoadModule('/src/features/worlds/companion/registry.ts')
const {
  computeFrameCssSize,
  createInitialCompanionState,
  dispatchCompanionIntent,
  stepCompanionState,
} = await vite.ssrLoadModule('/src/features/worlds/companion/scheduler.ts')
const { matchCompanionTurn, decideCompanionIntent } = await vite.ssrLoadModule('/src/features/worlds/companion/turn-adapter.ts')
const { CompanionConversationTracker } = await vite.ssrLoadModule('/src/features/worlds/companion/controller.ts')

const maomaoPkg = JSON.parse(
  readFileSync(new URL('../src/features/worlds/companion/packs/apothecary-diaries-s3-2026/maomao/character.json', import.meta.url), 'utf8'),
)
const maomaoAtlas = JSON.parse(
  readFileSync(new URL('../src/features/worlds/companion/packs/apothecary-diaries-s3-2026/maomao/atlas.json', import.meta.url), 'utf8'),
)
const mockPkg = JSON.parse(
  readFileSync(new URL('./fixtures/companion-mock-pack/character.json', import.meta.url), 'utf8'),
)
const mockAtlas = JSON.parse(
  readFileSync(new URL('./fixtures/companion-mock-pack/atlas.json', import.meta.url), 'utf8'),
)

const apothecaryCast = [
  { slug: 'maomao', name: '猫猫' },
  { slug: 'jinshi', name: '壬氏' },
  { slug: 'chou-u', name: '赵迂' },
]

test('given-name credits resolve only for the exact work and a unique cast member', () => {
  const workSlug = 'ranma-half-s3-2026'
  const sceneCharacter = castAliasForName('良牙')
  const cast = [{ slug: 'ryoga', name: '响良牙' }]
  assert.equal(resolveCompanionIdentity({ workSlug, sceneCharacter, cast })?.canonicalSlug, 'ryoga')
  assert.equal(resolveCompanionIdentity({ workSlug: 'other', sceneCharacter, cast }), null)
  assert.equal(buildCastIdMap([...cast, { slug: 'other', name: '良牙' }], workSlug).get(sceneCharacter), 'other')
  assert.equal(buildCastIdMap([...cast, ...cast], workSlug).has(sceneCharacter), false)
})

test('shared SHA-256 cast alias matches Node crypto and resolves cross-episode Maomao cleanly', () => {
  for (const name of ['猫猫', '壬氏', '赵迂', '小雪', '']) {
    const expected = createHash('sha256').update(name, 'utf8').digest('hex')
    assert.equal(sha256Hex(name), expected)
  }
  const maomaoAlias = castAliasForName('猫猫')
  assert.equal(maomaoAlias, 'cast-941326814856')

  // Episode 11 canonical slug and Episode 12 Ops cast-* alias resolve to the same assetKey
  const ep11 = resolveCompanionIdentity({
    workSlug: 'apothecary-diaries-s3-2026',
    sceneCharacter: 'maomao',
    cast: apothecaryCast,
  })
  const ep12 = resolveCompanionIdentity({
    workSlug: 'apothecary-diaries-s3-2026',
    sceneCharacter: maomaoAlias,
    cast: apothecaryCast,
  })
  assert.equal(ep11?.assetKey, 'apothecary-diaries-s3-2026/maomao')
  assert.equal(ep12?.assetKey, 'apothecary-diaries-s3-2026/maomao')
  assert.equal(ep12?.rawSceneCharacter, maomaoAlias)

  // Same slug in another work MUST NOT share assetKey
  const otherWork = resolveCompanionIdentity({
    workSlug: 'different-anime-2026',
    sceneCharacter: 'maomao',
    cast: [{ slug: 'maomao', name: '猫猫' }],
  })
  assert.equal(otherWork?.assetKey, 'different-anime-2026/maomao')
  assert.notEqual(otherWork?.assetKey, ep11?.assetKey)

  // Ambiguous duplicate names or missing cast return null
  const dupCast = [
    { slug: 'maomao-a', name: '猫猫' },
    { slug: 'maomao-b', name: '猫猫' },
  ]
  assert.equal(buildCastIdMap(dupCast).has(maomaoAlias), false)
  assert.equal(resolveCompanionIdentity({ workSlug: 'apothecary-diaries-s3-2026', sceneCharacter: maomaoAlias, cast: dupCast }), null)
  assert.equal(resolveCompanionIdentity({ workSlug: 'apothecary-diaries-s3-2026', sceneCharacter: 'maomao', cast: [] }), null)
  assert.equal(resolveCompanionIdentity({ workSlug: 'apothecary-diaries-s3-2026', sceneCharacter: undefined, cast: apothecaryCast }), null)
})

test('production registry only registers real production packs and allowlist defaults stay safe', () => {
  const keys = listRegisteredProductionPackKeys()
  assert.deepEqual(keys, ['apothecary-diaries-s3-2026/maomao'])
  assert.equal(keys.includes('apothecary-diaries-s3-2026/jinshi'), false)
  assert.equal(keys.some(k => k.includes('mock') || k.includes('kusuriya-demo')), false)

  // Feature off -> always blocked
  assert.equal(isCompanionAllowed('apothecary-diaries-s3-2026/maomao', { enabled: false, allowlist: ['*'], source: 'default-off' }), false)
  assert.equal(isCompanionAllowed('apothecary-diaries-s3-2026/maomao', { enabled: true, allowlist: ['apothecary-diaries-s3-2026/maomao'], source: 'build' }), true)
  assert.equal(isCompanionAllowed('other-work/maomao', { enabled: true, allowlist: ['apothecary-diaries-s3-2026/maomao'], source: 'build' }), false)
  assert.equal(isCompanionAllowed('apothecary-diaries-s3-2026/jinshi', { enabled: true, allowlist: ['apothecary-diaries-s3-2026/*'], source: 'build' }), true)

  // Runtime config validator accepts valid packs and rejects mismatched identity
  validateCompanionPackConfig(maomaoPkg, maomaoAtlas, 'apothecary-diaries-s3-2026/maomao')
  validateCompanionPackConfig(mockPkg, mockAtlas, 'apothecary-diaries-s3-2026/jinshi')
  assert.throws(() => validateCompanionPackConfig(maomaoPkg, maomaoAtlas, 'wrong-work/maomao'))
})

test('generalized scheduler runs Maomao 24f and non-Maomao 10f packs without hardcoded action names', () => {
  const bounds = { minX: 8, maxX: 280, bodyWidthPx: 52 }

  // 1. Standing height scaling uses pack display.standingHeightPx (224 vs 96)
  assert.equal(computeFrameCssSize(maomaoPkg.display, 84).heightPx, 96)
  assert.equal(computeFrameCssSize(mockPkg.display, 84).heightPx, 112)

  // 2. Non-Maomao pack: entrance uses `stride`, idle uses `stand` (2 frames, no blink), bashful uses `bow` with holdLastMs
  let s = createInitialCompanionState({
    conversationId: 'c1',
    characterKey: 'apothecary-diaries-s3-2026/jinshi',
    pkg: mockPkg,
    atlas: mockAtlas,
    bounds,
  })
  assert.equal(s.phase, 'entrance')
  assert.equal(s.action, 'stride')
  assert.equal(s.facing, 'left')

  // Walk to center -> settles to `stand`
  for (let i = 0; i < 60 && s.phase === 'entrance'; i++) {
    s = stepCompanionState({ state: s, dtMs: 50, pkg: mockPkg, atlas: mockAtlas, bounds })
  }
  assert.equal(s.phase, 'idle')
  assert.equal(s.action, 'stand')

  // Idle without blink loops 0 -> 1 -> 0 cleanly
  assert.equal(s.frameIndex, 0)
  for (let i = 0; i < 10; i++) s = stepCompanionState({ state: s, dtMs: 90, pkg: mockPkg, atlas: mockAtlas, bounds })
  assert.equal(s.frameIndex, 1)
  for (let i = 0; i < 10; i++) s = stepCompanionState({ state: s, dtMs: 90, pkg: mockPkg, atlas: mockAtlas, bounds })
  assert.equal(s.frameIndex, 0)

  // Same intent `bashful_react` plays `bow` on mock pack (and `shy` on Maomao)
  const seen = new Set()
  s = dispatchCompanionIntent({
    state: s,
    pkg: mockPkg,
    atlas: mockAtlas,
    bounds,
    intent: 'bashful_react',
    eventKey: 'evt-1',
    seenEventKeys: seen,
    triggerReason: 'flustered',
  })
  assert.equal(s.phase, 'one_shot')
  assert.equal(s.action, 'bow')
  // Step through all 4 frames (160+180+240+180 = 760ms) + holdLastMs (180ms) -> settles back to `stand`
  for (let i = 0; i < 20; i++) s = stepCompanionState({ state: s, dtMs: 60, pkg: mockPkg, atlas: mockAtlas, bounds })
  assert.equal(s.phase, 'idle')
  assert.equal(s.action, 'stand')

  // Pack without walking entrance appears immediately in place
  const noWalkPkg = {
    ...mockPkg,
    intentMap: { ...mockPkg.intentMap, enter_stage: { action: 'stand', fallbackAction: 'stand' } },
  }
  const instant = createInitialCompanionState({
    conversationId: 'c2',
    characterKey: 'apothecary-diaries-s3-2026/jinshi',
    pkg: noWalkPkg,
    atlas: mockAtlas,
    bounds,
  })
  assert.equal(instant.phase, 'idle')
  assert.equal(instant.action, 'stand')
  assert.equal(instant.x, Math.round((bounds.minX + bounds.maxX) / 2))

  // Background dt spike clamp (15s pause -> treated as <= 100ms, never catches up multiple actions)
  let maomaoState = createInitialCompanionState({
    conversationId: 'c3',
    characterKey: 'apothecary-diaries-s3-2026/maomao',
    pkg: maomaoPkg,
    atlas: maomaoAtlas,
    bounds,
    skipEntrance: true,
  })
  const mSeen = new Set()
  maomaoState = dispatchCompanionIntent({
    state: maomaoState,
    pkg: maomaoPkg,
    atlas: maomaoAtlas,
    bounds,
    intent: 'playful_tumble',
    eventKey: 'roll-1',
    seenEventKeys: mSeen,
    triggerReason: 'playful',
  })
  assert.equal(maomaoState.phase, 'tumble')
  assert.equal(maomaoState.action, 'roll')
  const afterSpike = stepCompanionState({ state: maomaoState, dtMs: 15000, pkg: maomaoPkg, atlas: maomaoAtlas, bounds })
  assert.equal(afterSpike.phase, 'tumble') // Did NOT fast-forward through entire roll!

  // Mid-roll quiet interrupt transitions smoothly into tumble_fast_landing
  let midRoll = maomaoState
  for (let i = 0; i < 5; i++) midRoll = stepCompanionState({ state: midRoll, dtMs: 70, pkg: maomaoPkg, atlas: maomaoAtlas, bounds })
  assert.ok(midRoll.frameIndex >= 2)
  const interrupted = dispatchCompanionIntent({
    state: midRoll,
    pkg: maomaoPkg,
    atlas: maomaoAtlas,
    bounds,
    intent: 'quiet_companion',
    eventKey: 'quiet-1',
    seenEventKeys: mSeen,
    triggerReason: 'quiet',
  })
  assert.equal(interrupted.phase, 'tumble_fast_landing')
  assert.equal(interrupted.quietMode, true)
})

test('turn matching rejects stale retry sessions and strictly verifies speak and reroll metadata', () => {
  const turns = [
    { id: 'turn-A', text: '第一句', answer: '回复A', mode: 'acting', mood: 'flustered' },
    { id: 'turn-B', text: '第二句', answer: '回复B', mode: 'acting', mood: 'calm' },
  ]
  // Stale request A finishes after wait-retry returns session containing newer turn B -> MUST return null
  assert.equal(
    matchCompanionTurn({ action: 'speak', requestId: 'turn-A', turns, scopeKey: 's', sessionId: 'sess-1' }),
    null,
  )
  // Latest turn B matches cleanly
  const matchedB = matchCompanionTurn({ action: 'speak', requestId: 'turn-B', turns, scopeKey: 's', sessionId: 'sess-1' })
  assert.equal(matchedB?.turn.id, 'turn-B')
  assert.equal(matchedB?.priorTurns.length, 1)

  // Reroll reuses turn.id and sets rerollId === requestId
  const rerolledTurns = [
    { id: 'turn-A', text: '第一句', answer: '换答后的新回复', mode: 'acting', mood: 'flustered', rerollId: 'reroll-req-2' },
  ]
  // Original speak must not match a turn already overwritten by rerollId
  assert.equal(
    matchCompanionTurn({ action: 'speak', requestId: 'turn-A', turns: rerolledTurns, scopeKey: 's', sessionId: 'sess-1' }),
    null,
  )
  // Missing rerollId or wrong rerollId -> safely discard
  assert.equal(
    matchCompanionTurn({
      action: 'reroll',
      requestId: 'reroll-req-999',
      targetId: 'turn-A',
      turns: rerolledTurns,
      scopeKey: 's',
      sessionId: 'sess-1',
    }),
    null,
  )
  const matchedReroll = matchCompanionTurn({
    action: 'reroll',
    requestId: 'reroll-req-2',
    targetId: 'turn-A',
    turns: rerolledTurns,
    scopeKey: 's',
    sessionId: 'sess-1',
  })
  assert.equal(matchedReroll?.turn.rerollId, 'reroll-req-2')
  assert.equal(matchedReroll?.dedupKey, 's|sess-1|reroll|turn-A|reroll-req-2')
})

test('context-aware intent decision handles same question under different priors, negations, and mood guards', () => {
  // Same question "你想看看吗" after "我找到了稀有种子" + warm curious reply -> curious_step
  const curious = decideCompanionIntent({
    turn: { id: 't2', text: '你想看看吗', answer: '稀有种子？快拿来看看是什么品种。', cue: '眼睛一亮凑近半步', mode: 'acting', mood: 'warm' },
    userText: '你想看看吗',
    priorTurns: [{ id: 't1', text: '我找到了稀有种子', answer: '哦？从哪儿寻来的？', mode: 'acting', mood: 'calm' }],
    pkg: maomaoPkg,
    atlas: maomaoAtlas,
  })
  assert.equal(curious.intent, 'curious_step')

  // Same question "你想看看吗" after "有人写纸条嘲笑我" -> quiet_companion (no stepping forward!)
  const distressed = decideCompanionIntent({
    turn: { id: 't2', text: '你想看看吗', answer: '拿给我看看吧，别把那些话放在心上。', mode: 'acting', mood: 'warm' },
    userText: '你想看看吗',
    priorTurns: [{ id: 't1', text: '有人写纸条嘲笑我', answer: '……写什么了？', mode: 'acting', mood: 'calm' }],
    pkg: maomaoPkg,
    atlas: maomaoAtlas,
  })
  assert.equal(distressed.intent, 'quiet_companion')

  // Pure gentle comfort with warm mood (no curiosity) -> stays idle
  const comfort = decideCompanionIntent({
    turn: { id: 't3', text: '今天有点累', answer: '辛苦了，我陪你坐一会儿就好。', mode: 'acting', mood: 'warm' },
    userText: '今天有点累',
    priorTurns: [],
    pkg: maomaoPkg,
    atlas: maomaoAtlas,
  })
  assert.equal(comfort.intent, 'idle_rest')

  // Negation "别打滚" -> quiet_companion, never playful_tumble
  const noRoll = decideCompanionIntent({
    turn: { id: 't4', text: '别打滚', answer: '好，我老实站着。', mode: 'acting', mood: 'calm' },
    userText: '别打滚',
    priorTurns: [],
    pkg: maomaoPkg,
    atlas: maomaoAtlas,
  })
  assert.equal(noRoll.intent, 'quiet_companion')

  // Explicit invitation + agreement -> playful_tumble on Maomao, idle_rest on pack without tumble
  const rollYes = decideCompanionIntent({
    turn: { id: 't5', text: '猫猫打个滚看看？', answer: '好吧，就这一次，看好了。', mode: 'acting', mood: 'warm' },
    userText: '猫猫打个滚看看？',
    priorTurns: [],
    pkg: maomaoPkg,
    atlas: maomaoAtlas,
  })
  assert.equal(rollYes.intent, 'playful_tumble')

  const rollUnsupported = decideCompanionIntent({
    turn: { id: 't5', text: '打个滚看看？', answer: '好吧，就这一次。', mode: 'acting', mood: 'warm' },
    userText: '打个滚看看？',
    priorTurns: [],
    pkg: mockPkg,
    atlas: mockAtlas,
  })
  assert.notEqual(rollUnsupported.intent, 'playful_tumble')

  // Explicit invitation + refusal -> NOT playful_tumble
  const rollRefused = decideCompanionIntent({
    turn: { id: 't6', text: '打个滚看看？', answer: '才不要，正经点说话。', mode: 'acting', mood: 'calm' },
    userText: '打个滚看看？',
    priorTurns: [],
    pkg: maomaoPkg,
    atlas: maomaoAtlas,
  })
  assert.notEqual(rollRefused.intent, 'playful_tumble')

  // Reader saying they are blushing does NOT trigger bashful_react unless character mood is flustered
  const readerBlush = decideCompanionIntent({
    turn: { id: 't7', text: '我脸红了', answer: '发烧了？让我把把脉。', mode: 'acting', mood: 'calm' },
    userText: '我脸红了',
    priorTurns: [],
    pkg: maomaoPkg,
    atlas: maomaoAtlas,
  })
  assert.equal(readerBlush.intent, 'idle_rest')

  // Ellipsis-only reply -> quiet_companion
  const silence = decideCompanionIntent({
    turn: { id: 't8', text: '你在想什么？', answer: '……', mode: 'acting', mood: 'flustered' },
    userText: '你在想什么？',
    priorTurns: [],
    pkg: maomaoPkg,
    atlas: maomaoAtlas,
  })
  assert.equal(silence.intent, 'quiet_companion')
})

test('conversation tracker survives guest promotion without re-entry and resets on account switch or restart', () => {
  const tracker = new CompanionConversationTracker()
  const base = {
    accountId: undefined,
    guestId: undefined,
    work: 'apothecary-diaries-s3-2026',
    chapter: 'episode-12',
    revision: 1,
    sceneId: 'after-banquet',
    rawSceneCharacter: 'cast-941326814856',
    sessionId: undefined,
    initialTurnCount: 0,
  }

  const s1 = tracker.sync(base)
  assert.equal(s1.skipEntrance, false)
  tracker.markEntered(s1.localConversationId)

  // First send creates guest ID + session in place -> SAME conversationId, skipEntrance stays true!
  tracker.bindCreatedSessionInPlace('sess-1', 'guest-uuid-1')
  const s2 = tracker.sync({ ...base, guestId: 'guest-uuid-1', sessionId: 'sess-1', initialTurnCount: 1 })
  assert.equal(s2.localConversationId, s1.localConversationId)
  assert.equal(s2.skipEntrance, true)

  // Account login changes reader identity -> NEW conversationId, skipEntrance true because session exists
  const s3 = tracker.sync({ ...base, accountId: 'acct-1', guestId: undefined, sessionId: 'sess-1', initialTurnCount: 1 })
  assert.notEqual(s3.localConversationId, s1.localConversationId)
  assert.equal(s3.skipEntrance, true)

  // Explicit restart on same scene -> NEW conversationId, fresh entrance allowed
  tracker.restartScene()
  const s4 = tracker.sync({ ...base, accountId: 'acct-1', guestId: undefined, sessionId: undefined, initialTurnCount: 0 })
  assert.notEqual(s4.localConversationId, s3.localConversationId)
  assert.equal(s4.skipEntrance, false)

  // Resume existing session -> skipEntrance true, clears pending
  tracker.prepareResume('sess-2')
  const s5 = tracker.sync({ ...base, accountId: 'acct-1', guestId: undefined, sessionId: 'sess-2', initialTurnCount: 2 })
  assert.equal(s5.skipEntrance, true)
})

test('remote CDN manifest URL validator enforces approved media/image origins and parses v1 manifests', () => {
  // Approved relative companion CDN path resolves against mediaOrigin
  assert.equal(
    resolveApprovedCompanionUrl('/published/v1/companions/packs/apothecary-diaries-s3-2026/jinshi/v1-abcdef012345/atlas.png'),
    'https://media.folio.example/published/v1/companions/packs/apothecary-diaries-s3-2026/jinshi/v1-abcdef012345/atlas.png',
  )
  // Approved /i/<sha256> resolves against imageOrigin
  const digest = 'a'.repeat(64)
  assert.equal(resolveApprovedCompanionUrl(`/i/${digest}`), `https://img.folio.example/i/${digest}`)
  // Rejects path traversal, query strings, third-party origins, and non-companion paths
  assert.equal(resolveApprovedCompanionUrl('/published/v1/companions/../secret.json'), null)
  assert.equal(resolveApprovedCompanionUrl('/published/v1/companions/manifest.json?foo=1'), null)
  assert.equal(resolveApprovedCompanionUrl('https://evil.example/published/v1/companions/atlas.png'), null)
  assert.equal(resolveApprovedCompanionUrl('https://media.folio.example/other/atlas.png'), null)
  assert.equal(resolveApprovedCompanionUrl('javascript:alert(1)'), null)

  // Manifest parsing keeps valid entries and drops tampered/unapproved entries
  const parsed = parseCompanionManifest({
    schemaVersion: 1,
    manifestVersion: 7,
    updatedAt: '2026-12-26T00:00:00Z',
    enabled: true,
    packs: {
      'apothecary-diaries-s3-2026/jinshi': {
        workId: 'apothecary-diaries-s3-2026',
        characterId: 'jinshi',
        displayName: '壬氏',
        assetVersion: '2026.12.26-v1',
        packSha256: 'b'.repeat(64),
        packUrl: '/published/v1/companions/packs/apothecary-diaries-s3-2026/jinshi/2026.12.26-v1-bbbbbbbbbbbb/pack.json',
        atlasUrl: '/published/v1/companions/packs/apothecary-diaries-s3-2026/jinshi/2026.12.26-v1-bbbbbbbbbbbb/atlas.png',
        fallbackUrl: '/published/v1/companions/packs/apothecary-diaries-s3-2026/jinshi/2026.12.26-v1-bbbbbbbbbbbb/fallback.png',
      },
      'apothecary-diaries-s3-2026/bad': {
        workId: 'apothecary-diaries-s3-2026',
        characterId: 'bad',
        displayName: 'Bad',
        assetVersion: 'v1',
        packSha256: 'c'.repeat(64),
        packUrl: 'https://evil.example/published/v1/companions/pack.json',
        atlasUrl: '/published/v1/companions/atlas.png',
        fallbackUrl: '/published/v1/companions/fallback.png',
      },
    },
  })
  assert.ok(parsed)
  assert.equal(parsed.enabled, true)
  assert.equal(parsed.manifestVersion, 7)
  assert.ok(parsed.packs['apothecary-diaries-s3-2026/jinshi'])
  assert.equal(parsed.packs['apothecary-diaries-s3-2026/bad'], undefined)

  // Manifest-driven allowlist permits any character key without frontend rebuild
  const manifestCfg = { enabled: true, allowlist: ['manifest'], manifestUrl: 'https://media.folio.example/published/v1/companions/manifest.json', source: 'build' }
  assert.equal(isManifestDrivenAllowlist(manifestCfg), true)
  assert.equal(isCompanionAllowed('apothecary-diaries-s3-2026/jinshi', manifestCfg), true)
})
