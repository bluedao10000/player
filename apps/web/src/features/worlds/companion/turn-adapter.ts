import { isMood, type Mood } from '../roleplay-mood'
import { getAtlasAvailableTags, isActionPlayable } from './scheduler'
import type {
  AsepriteAtlas,
  CharacterPackageConfig,
  CompanionTurnRecord,
  PerformanceIntent,
} from './types'

export interface MatchedTurnResult {
  turn: CompanionTurnRecord
  priorTurns: CompanionTurnRecord[]
  dedupKey: string
  userText: string
}

/**
 * Matches only the exact turn produced by the current `speak` or `reroll` request.
 * Never triggers off the last item of a session blindly, protecting against wait-retry
 * sessions that already include a newer turn B.
 */
export function matchCompanionTurn(params: {
  action: 'speak' | 'reroll'
  requestId: string
  targetId?: string
  userText?: string
  turns: CompanionTurnRecord[]
  scopeKey: string
  sessionId: string
}): MatchedTurnResult | null {
  const { action, requestId, targetId, turns, scopeKey, sessionId } = params
  if (!requestId || !sessionId || turns.length === 0) return null

  let latestAnsweredIndex = -1
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].answer?.trim()) {
      latestAnsweredIndex = i
      break
    }
  }
  if (latestAnsweredIndex < 0) return null
  const latestAnswered = turns[latestAnsweredIndex]

  if (action === 'speak') {
    if (latestAnswered.id !== requestId) return null
    // Already replaced by a reroll; do not play stale speak.
    if (latestAnswered.rerollId) return null
    return {
      turn: latestAnswered,
      priorTurns: turns.slice(0, latestAnsweredIndex),
      dedupKey: `${scopeKey}|${sessionId}|speak|${requestId}`,
      userText: (params.userText ?? latestAnswered.text ?? '').trim(),
    }
  }

  // action === 'reroll'
  if (!targetId) return null
  if (latestAnswered.id !== targetId || latestAnswered.rerollId !== requestId) return null
  return {
    turn: latestAnswered,
    priorTurns: turns.slice(0, latestAnsweredIndex),
    dedupKey: `${scopeKey}|${sessionId}|reroll|${targetId}|${requestId}`,
    userText: (latestAnswered.text ?? params.userText ?? '').trim(),
  }
}

export interface CompanionIntentDecision {
  intent: PerformanceIntent
  reason: string
}

const SILENCE_ONLY_RE = /^[\s.。…·\-—~～!?！？,，、]*$/
const QUIET_REQUEST_RE = /(别打滚|不要打滚|别翻滚|不要翻滚|别闹|安静点|安静一下|先安静|别动|严肃点|正经点|说正经的|别开玩笑)/
const DISTRESS_RE = /(难过|伤心|哭|流泪|委屈|嘲笑|欺负|孤单|害怕|崩溃|痛苦|焦虑|失眠|被骂|讨厌我|笑话我|冷落|受伤|心烦|压抑|低落|纸条.*嘲|嘲笑.*纸条|心情不好|很累|撑不住)/
const COMFORT_RE = /(别难过|别怕|没事的|会好起来|别理他们|别放在心上|我陪着你|陪你坐一会儿|辛苦了|先歇会儿|不必在意那些人|委屈你了|别哭)/
const PLAYFUL_INVITE_RE = /(打个滚|打滚|翻个跟头|翻跟头|翻个滚|滚一个|滚一圈|来个翻滚)/
const PLAYFUL_NEGATION_OR_QUOTE_RE = /(别|不要|不用|不必|没让你|不是让你|千万别|刚才说|提到|“[^”]*(打滚|翻滚|跟头)[^”]*”|"[^"]*(打滚|翻滚|跟头)[^"]*"|如果|假如|要是|为什么|怎么会)/
const PLAYFUL_REFUSAL_RE = /(才不|不要|不行|没空|别闹|正经|拒绝|算了|休想|免谈|怎么可能|不干|无聊|幼稚|才没|不做|不滚|不翻)/
const PLAYFUL_AGREE_RE = /(好吧|行吧|那就|看好了|只此一次|就一次|来一个|滚给你|翻一个|顺势|蜷身|打了个滚|翻了过去|滚了一圈|接招|既然你想看|陪你闹)/
const CURIOSITY_APPROACH_RE = /(看看|瞧瞧|给我看|拿来看看|让我看看|凑近|凑过来|探头|走近|靠近|过来|稀奇|稀有|什么品种|什么药|什么草|有意思|好奇|仔细看看|眼睛一亮|拿来|给我瞧|研究|闻闻)/

function isSilenceReply(answer: string): boolean {
  return SILENCE_ONLY_RE.test(answer.trim())
}

/**
 * Decides the high-level performance intent from the actual verified turn + recent context.
 * Strict priority order:
 *   1. Silence / quiet request / distress / serious context -> `quiet_companion`
 *   2. Explicit un-negated playful invitation + clear agreement + pack support -> `playful_tumble`
 *   3. Character `mood === 'flustered'` -> `bashful_react` (reader blushing alone never triggers)
 *   4. Character `mood === 'warm'` -> `curious_step` ONLY when curiosity/approach is explicit and context is not comforting/distressed
 *   5. Other moods -> pack's dedicated moodMap entry if `hasDedicatedFrames`, otherwise `idle_rest`
 */
export function decideCompanionIntent(params: {
  turn: CompanionTurnRecord
  userText: string
  priorTurns: CompanionTurnRecord[]
  pkg: CharacterPackageConfig
  atlas: AsepriteAtlas | null
  disabledActions?: Set<string>
}): CompanionIntentDecision {
  const { turn, userText, priorTurns, pkg, atlas, disabledActions } = params
  const answer = (turn.answer ?? '').trim()
  const cue = (turn.cue ?? '').trim()
  const mood: Mood = isMood(turn.mood) ? turn.mood : 'calm'
  const combinedReply = `${cue} ${answer}`

  // Look at up to 2 recent prior turns for emotional context continuity (e.g. mocking note -> "你想看看吗")
  const recentPrior = priorTurns.slice(-2)
  const priorText = recentPrior
    .map(item => `${item.text ?? ''} ${item.answer ?? ''} ${item.cue ?? ''}`)
    .join(' ')

  // 1. Silence, explicit quiet request, or sad/distressed context
  if (!answer || isSilenceReply(answer)) {
    return { intent: 'quiet_companion', reason: '回复仅含省略号/沉默，保持安静陪伴' }
  }
  if (QUIET_REQUEST_RE.test(userText)) {
    return { intent: 'quiet_companion', reason: '读者请求安静或停止玩闹，收住动作' }
  }
  if (DISTRESS_RE.test(userText) || DISTRESS_RE.test(priorText) || DISTRESS_RE.test(combinedReply)) {
    return { intent: 'quiet_companion', reason: '检测到难过/受挫/严肃前情，保持安静陪伴' }
  }

  // 2. Playful invitation: requires explicit invite, no negation/quote, clear character agreement, compatible mood & pack support
  if (PLAYFUL_INVITE_RE.test(userText) && !PLAYFUL_NEGATION_OR_QUOTE_RE.test(userText)) {
    const moodCompatible = mood === 'calm' || mood === 'warm'
    const agreed = PLAYFUL_AGREE_RE.test(combinedReply) && !PLAYFUL_REFUSAL_RE.test(combinedReply)
    const available = getAtlasAvailableTags(atlas)
    const tumbleMapping = pkg.intentMap.playful_tumble
    const packSupportsTumble =
      Boolean(tumbleMapping?.action) &&
      tumbleMapping!.action !== pkg.defaultAction &&
      isActionPlayable(pkg, tumbleMapping!.action, available, disabledActions)

    if (moodCompatible && agreed && packSupportsTumble) {
      return { intent: 'playful_tumble', reason: '读者明确邀请且角色同意，触发招牌玩闹动作' }
    }
  }

  // 3. Flustered mood from character reply only (reader saying they are blushing never triggers alone)
  if (mood === 'flustered') {
    return { intent: 'bashful_react', reason: '角色回应情绪为 flustered，触发害羞/微慌反馈' }
  }

  // 4. Warm mood: ONLY approach when curiosity/inspection is explicit and reply is not comforting
  if (mood === 'warm') {
    if (COMFORT_RE.test(combinedReply)) {
      return { intent: 'idle_rest', reason: '角色处于温柔安慰语境，留在原位陪伴' }
    }
    if (CURIOSITY_APPROACH_RE.test(combinedReply)) {
      return { intent: 'curious_step', reason: '角色在柔和语境下明确表现出好奇与靠近' }
    }
    return { intent: 'idle_rest', reason: '柔和回应无明显凑近意图，保持原位待机' }
  }

  // 5. calm / sharp / guarded / wavering: only trigger non-idle if character pack explicitly provides dedicated frames
  const moodCfg = pkg.moodMap[mood]
  if (moodCfg?.hasDedicatedFrames && moodCfg.defaultIntent && moodCfg.defaultIntent !== 'idle_rest') {
    return { intent: moodCfg.defaultIntent, reason: `角色包为 ${mood} 提供专属反馈` }
  }

  return { intent: 'idle_rest', reason: `情绪 ${mood} 保持克制待机` }
}
