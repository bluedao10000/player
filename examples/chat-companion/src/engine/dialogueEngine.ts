import {
  normalizeRoleplayReply,
  type CompanionTurnReply,
  type Mood,
  type PerformanceIntent,
} from '../types/companion'

export type ConversationTopic =
  | 'opening'
  | 'rare_seed'
  | 'teasing'
  | 'emotional_support'
  | 'playful_mat'
  | 'herbs_apothecary'
  | 'general'

export type ActiveReferent = 'none' | 'rare_seed' | 'hurtful_note' | 'soft_mat' | 'herbs'

export interface ConversationMemory {
  topic: ConversationTopic
  referent: ActiveReferent
  emotionalTone: 'neutral' | 'warm' | 'tender_quiet' | 'playful'
  quietRequested: boolean
  lastMood: Mood
  lastIntent: PerformanceIntent
  turnCount: number
  seed: number
  recentAnswers: string[]
}

export interface SimulatedTurnDecision {
  reply: CompanionTurnReply
  intent: PerformanceIntent
  triggerReason: string
  nextMemory: ConversationMemory
}

export const MAOMAO_OPENING_LINE = '药柜刚理到一半，你怎么凑过来了？手头有稀罕草药的话，倒是可以先给我瞧一眼。'

export const STARTER_PROMPTS = [
  '我捡到一包没见过的种子',
  '有人说你刚才脸红了',
  '这儿有块软垫，你能打个滚吗？',
] as const

export function createInitialMemory(seed = 42): ConversationMemory {
  return {
    topic: 'opening',
    referent: 'none',
    emotionalTone: 'neutral',
    quietRequested: false,
    lastMood: 'calm',
    lastIntent: 'idle_rest',
    turnCount: 0,
    seed,
    recentAnswers: [],
  }
}

function seededPick<T>(items: readonly T[], seed: number, avoid?: string[]): T {
  const hash = Math.abs((seed * 2654435761) >>> 0)
  const filtered = avoid?.length ? items.filter((item) => !avoid.includes(String(item))) : [...items]
  const pool = filtered.length > 0 ? filtered : [...items]
  return pool[hash % pool.length]
}

function normalizeText(input: string): string {
  return input.trim().replace(/\s+/g, ' ')
}

function hasEmotionalReversalOrSadness(text: string): boolean {
  const explicitSad =
    /(难过|难受|委屈|想哭|很丧|崩溃|心累|撑不住|低落|烦死了|心情不好|不太好受|嘲笑|笑话我|孤单|失落|被骂|讨厌自己|好累|压力很大)/.test(
      text,
    )
  const maskedPositive =
    /(装得很开心|假装开心|强颜欢笑|勉强笑|装着开心|其实.*(难过|难受|不开心|委屈|很累|不好)|表面.*开心)/.test(text)
  return explicitSad || maskedPositive
}

function hasQuietRequest(text: string): boolean {
  return /(安静陪我|陪我安静|先别逗我|别逗我|坐一会儿|静一静|别说话|安静待着|安静坐着|不用安慰|先别闹|安静点|想静静)/.test(
    text,
  )
}

function hasStrictSilenceRequest(text: string): boolean {
  return /(先别说话|别说话了|不用说话|安静不说话|请保持安静|先不要说话)/.test(text)
}

function hasRecoveryToRelaxed(text: string): boolean {
  return /(好多了|缓过来了|没事了|不说烦心事|不难过了|谢谢你陪我|心情好点了|聊点轻松的)/.test(text)
}

function hasRollNegationOrQuote(text: string): boolean {
  const negated = /(别打滚|不要打滚|不用打滚|千万别.*滚|别翻滚|不要翻滚|不许.*滚|不用翻跟头|别翻跟头)/.test(text)
  const quotedOnly = /(「[^」]*(打个滚|打滚|翻滚)[^」]*」|"[^"]*(打个滚|打滚|翻滚)[^"]*")/.test(text) && !/(你能|可以|来|试试|演示|表演)/.test(text)
  return negated || quotedOnly
}

function hasRollInvitation(text: string): boolean {
  return /(打个滚|打滚|翻个滚|翻滚|翻跟头|翻个跟头|滚一圈|软垫.*滚|垫子.*滚)/.test(text)
}

function analyzeBlushIntent(text: string): 'tease_maomao' | 'user_self_or_negated' | 'none' {
  const mentionsBlush = /(脸红|害羞|耳根红|耳朵红|红了脸|羞了|不好意思)/.test(text)
  if (!mentionsBlush) return 'none'

  // Check if user is talking about themselves or explicitly denying Maomao blushed
  const selfAttributed =
    /(我脸红|我刚才脸红|我跑.*脸红|跑步.*脸红|和你没关系|跟你没关系|不是说你|不是你脸红|我害羞|我自己脸红|天气热.*我脸红)/.test(
      text,
    )
  if (selfAttributed) return 'user_self_or_negated'

  // Directed at Maomao ("你刚才是不是脸红了", "有人说你刚才脸红了", "怎么脸红了")
  if (/(你|猫猫|药师|刚才|是不是|有人说|怎么|好像|明明|偷偷)/.test(text)) {
    return 'tease_maomao'
  }
  return 'user_self_or_negated'
}

function isRareSeedOrCuriositySetup(text: string): boolean {
  return /(稀有种子|没见过的种子|奇特.*种子|毒草|怪药|古方|奇异.*药|罕见.*药材|标本|草药包|神秘.*药|新药)/.test(text)
}

function isHurtfulNoteSetup(text: string): boolean {
  return /(嘲笑.*纸|写在纸上|纸条.*难受|骂我.*纸|难听的话.*纸|留言.*难受)/.test(text)
}

function isOfferToShow(text: string): boolean {
  return /(你想看看吗|要给你看一眼吗|要不要看看|给你看一眼|给你瞧瞧|想看吗|要不要瞧瞧|想不想看|要看吗)/.test(text)
}

function isPureHappy(text: string): boolean {
  if (hasEmotionalReversalOrSadness(text)) return false
  return /(我好开心|今天好开心|太开心了|好高兴|心情很好|真开心|超开心|好事)/.test(text)
}

function isTeasingOrSharpPrompt(text: string): boolean {
  return /(壬氏|试毒|吃毒|偷懒|发呆|你是不是又|别跑|说实话)/.test(text)
}

/**
 * Evaluates a user message in the context of recent conversation memory and produces
 * a deterministic, context-faithful reply + performance intent (never raw keyword-only triggers).
 */
export function evaluateLocalDialogueTurn(params: {
  userText: string
  memory: ConversationMemory
  workId: string
  characterId: string
  sessionId: string
  turnId: string
  requestId: string
  isReroll?: boolean
  rerollVariant?: number
  forcedMoodOverride?: string
}): SimulatedTurnDecision {
  const {
    userText,
    memory,
    workId,
    characterId,
    sessionId,
    turnId,
    requestId,
    isReroll = false,
    rerollVariant = 0,
    forcedMoodOverride,
  } = params

  const text = normalizeText(userText)
  const effectiveSeed = memory.seed + memory.turnCount * 31 + rerollVariant * 97 + text.length * 13
  const avoid = isReroll ? memory.recentAnswers.slice(-3) : []

  // Step 1: Assess emotional safety / quiet companionship priority FIRST (Section 7 rule)
  const recovery = hasRecoveryToRelaxed(text)
  const sadOrReversed = hasEmotionalReversalOrSadness(text)
  const quietNow = hasQuietRequest(text)
  const strictSilence = hasStrictSilenceRequest(text)

  let nextQuiet = memory.quietRequested
  let nextTone = memory.emotionalTone
  let nextTopic = memory.topic
  let nextReferent = memory.referent

  if (recovery && !sadOrReversed && !quietNow) {
    nextQuiet = false
    nextTone = 'neutral'
    nextTopic = 'general'
    nextReferent = 'none'
  }

  if (sadOrReversed || quietNow) {
    nextQuiet = true
    nextTone = 'tender_quiet'
    nextTopic = 'emotional_support'
    if (isHurtfulNoteSetup(text)) {
      nextReferent = 'hurtful_note'
    }
  }

  let mood: Mood = 'calm'
  let cue = ''
  let answer = ''
  let intent: PerformanceIntent = 'idle_rest'
  let triggerReason = '默认平静对话，保持待机'

  // Branch A: Explicit strict silence request (matches turn.go line 200)
  if (strictSilence) {
    mood = 'calm'
    cue = ''
    answer = '…'
    intent = 'quiet_companion'
    triggerReason = '读者明确要求安静不说话，停在静止待机'
  }
  // Branch B: Sadness / emotional reversal / explicit quiet request
  else if (sadOrReversed || quietNow) {
    const isHurtfulPaper = isHurtfulNoteSetup(text)
    const isMaskedHappy = /(装得很开心|假装开心|其实.*难过)/.test(text)
    const isDontTease = /(先别逗我|别逗我|坐一会儿)/.test(text)

    if (isHurtfulPaper) {
      mood = 'calm'
      cue = '收起手边琐事，安稳站定'
      const options = [
        '写那些尖刻字句的人，多半自己心里发虚。你先缓一口气，不用急着把纸拿出来。',
        '那种话听着确实硌人。我就在这儿陪你待一会儿，想不想提都由你。',
      ]
      answer = seededPick(options, effectiveSeed, avoid)
      intent = 'quiet_companion'
      triggerReason = '识别到伤心前情（嘲笑纸条），进入安静陪伴并锁定玩闹动作'
    } else if (isMaskedHappy) {
      mood = 'wavering'
      cue = '动作顿住，轻轻垂下眼'
      const options = [
        '硬撑着笑其实比皱眉还累人。在我这儿不用装，难受就先安静靠一会儿。',
        '嘴上说开心，语气却往下沉了。我不逗你，就在旁边陪着你缓一缓。',
      ]
      answer = seededPick(options, effectiveSeed, avoid)
      intent = 'quiet_companion'
      triggerReason = '识别到语义转折（装开心实难过），回退安静待机、禁止误判开心或翻滚'
    } else if (isDontTease) {
      mood = 'calm'
      cue = '收住打趣，安静站在一旁'
      const options = [
        '好，不逗你。我就安安静静在这儿陪你坐一会儿。',
        '行，我不乱晃也不打岔，你想歇多久都行。',
      ]
      answer = seededPick(options, effectiveSeed, avoid)
      intent = 'quiet_companion'
      triggerReason = '读者要求先别逗、安静坐一会儿，保持静止待机'
    } else {
      mood = 'calm'
      cue = '放轻了动作，安稳停在原地'
      const options = [
        '难受的话不用硬讲道理，也不必急着好起来。我在这儿安静陪着你。',
        '嗯，先别折腾别的了。我安安静静待在你手边，等你想说话再说。',
      ]
      answer = seededPick(options, effectiveSeed, avoid)
      intent = 'quiet_companion'
      triggerReason = '识别到难过或安静陪伴请求，进入安静待机模式'
    }
  }
  // Branch C: Roll invitation / negation / context gate
  else if (hasRollInvitation(text)) {
    if (hasRollNegationOrQuote(text)) {
      mood = 'calm'
      cue = '稳稳站直，没多动一步'
      const options = [
        '放心，我可没打算平白无故在地上打滚，好好站着就是了。',
        '知道啦，不打滚。药师的衣摆沾了灰还得自己洗呢。',
      ]
      answer = seededPick(options, effectiveSeed, avoid)
      intent = 'idle_rest'
      triggerReason = '识别到否定/引用语境（「别打滚」），不触发翻滚'
    } else if (nextQuiet || nextTone === 'tender_quiet') {
      mood = 'calm'
      cue = '收住玩闹，安稳停在手边'
      const options = [
        '现在先不折腾打滚了。你刚才心情还没缓过来，我安安静静陪着你就好。',
        '软垫先留着吧，眼下不是闹腾的时候。我就在这儿稳稳陪你待一会儿。',
      ]
      answer = seededPick(options, effectiveSeed, avoid)
      intent = 'quiet_companion'
      triggerReason = '严肃/难过语境下收到翻滚邀请，主动收住玩闹并保持待机'
    } else {
      nextTopic = 'playful_mat'
      nextReferent = 'soft_mat'
      nextTone = 'playful'
      mood = 'warm'
      cue = '打量了一眼软垫，利落收身向前滚了一圈'
      const options = [
        '……垫子倒挺厚实。行吧，只此一回，别跟人说药师在软垫上打滚。',
        '既然铺得这么稳当，那就破例给你滚一圈——看好了，绝不来第二遍。',
        '真拿你没办法，这垫子看着确实不硌肩。就这一次，落地可别笑话我。',
      ]
      answer = seededPick(options, effectiveSeed, avoid)
      intent = 'playful_tumble'
      triggerReason = '轻松语境下读者明确邀请软垫翻滚且角色同意，执行一次 roll 后回待机'
    }
  }
  // Branch D: Same sentence ("你想看看吗？" / "要给你看一眼吗"), different prior context
  else if (isOfferToShow(text)) {
    if (nextQuiet || nextReferent === 'hurtful_note' || nextTone === 'tender_quiet') {
      mood = 'calm'
      cue = '轻轻收拢衣袖，安稳留在原地'
      const options = [
        '要是你愿意给我看，我就安静陪你一起看完；要是看着还是难受，收起来不看也完全没关系。',
        '我不催你。想拿出来分担一点，我就认真听；不想再看那些刻薄字眼，咱们就先放着。',
      ]
      answer = seededPick(options, effectiveSeed, avoid)
      intent = 'quiet_companion'
      triggerReason = '承接难过前情（嘲笑纸条），面对「你想看看吗」收住动作、耐心陪伴'
    } else if (nextReferent === 'rare_seed' || nextTopic === 'rare_seed' || nextTopic === 'herbs_apothecary') {
      nextTone = 'warm'
      mood = 'warm'
      cue = '眼睛一亮，忍不住朝前挪了半步'
      const options = [
        '当然要看！快拿近点，我先瞧瞧种皮纹路和气味，说不定真是寻常药铺收不到的罕见品种。',
        '别卖关子了，快递过来给我瞧一眼——要是带点微毒的稀罕种，那可更值得记下来。',
      ]
      answer = seededPick(options, effectiveSeed, avoid)
      intent = 'curious_step'
      triggerReason = '承接稀有种子前情，warm + 好奇驱使小人向前靠近一小步'
    } else {
      nextTone = 'warm'
      mood = 'warm'
      cue = '略微倾身，朝前迈了半步'
      const options = [
        '什么东西？只要不是什么莫名其妙的麻烦事，拿过来我帮你掌掌眼。',
        '行啊，拿近点给我看看。要是草药或者稀罕物件，我可就精神了。',
      ]
      answer = seededPick(options, effectiveSeed, avoid)
      intent = 'curious_step'
      triggerReason = '一般语境下产生好奇，靠近半步查看'
    }
  }
  // Branch E: Blush / shy teasing vs self-attribution / negation
  else if (analyzeBlushIntent(text) !== 'none') {
    const blushCase = analyzeBlushIntent(text)
    if (blushCase === 'user_self_or_negated') {
      mood = 'calm'
      cue = '淡淡扫了一眼，神色如常'
      const options = [
        '原来是你自己跑得急了，那可别往我身上扯。先歇口气，顺顺脉搏吧。',
        '跑完步气血上涌脸色发红再正常不过，跟我可没半点干系。喝口温水缓一缓。',
      ]
      answer = seededPick(options, effectiveSeed, avoid)
      intent = 'idle_rest'
      triggerReason = '识别到用户自述/否定（「我脸红是因为跑步」），不误触发角色害羞'
    } else {
      nextTopic = 'teasing'
      nextTone = 'warm'
      mood = 'flustered'
      cue = '视线偏开半寸，低头理了理衣袖'
      const options = [
        '哪、哪有的事！是刚才煎药炉子火旺熏的——对了，你刚才说的那包种子呢？',
        '胡说，那只是屋里闷得慌。别老盯着我瞧，有正事赶紧说。',
        '才没有脸红……是你眼神不好看岔了。少拿这种话打趣药师。',
      ]
      answer = seededPick(options, effectiveSeed, avoid)
      intent = 'bashful_react'
      triggerReason = '角色被点破脸红（mood=flustered），触发单次 shy 害羞理袖后回待机'
    }
  }
  // Branch F: Rare seed / herbs setup (curiosity)
  else if (isRareSeedOrCuriositySetup(text)) {
    nextTopic = 'rare_seed'
    nextReferent = 'rare_seed'
    nextTone = 'warm'
    nextQuiet = false
    mood = 'warm'
    cue = '眉梢微抬，往前挪近了一小步'
    const options = [
      '没见过的种子？快说说，外壳是带绒毛还是泛暗褐色？别直接用手搓碎了，留着给我验验。',
      '真让你弄到手了？这种少见的种子最怕受潮，你收在油纸包里了吗？我倒很想亲眼瞧瞧。',
      '稀罕草药种子可遇不可求。要是方便，等会儿拿出来我帮你辨辨药性和毒性。',
    ]
    answer = seededPick(options, effectiveSeed, avoid)
    intent = 'curious_step'
    triggerReason = '话题触及稀有种子/草药（mood=warm + 好奇），靠近一小步再回待机'
  }
  // Branch G: Pure happy / positive sharing
  else if (isPureHappy(text)) {
    nextTone = 'warm'
    nextQuiet = false
    nextTopic = 'general'
    mood = 'warm'
    cue = '嘴角微微翘起一点，往前走近半步'
    const options = [
      '听你这语气，今天是遇上什么顺心事了？说来听听，也算替枯燥的制药日程添点乐子。',
      '心情这么好呀？难得见你这么轻快，是捡着什么好东西了？',
    ]
    answer = seededPick(options, effectiveSeed, avoid)
    intent = 'curious_step'
    triggerReason = '积极轻松语境（warm），好奇回应并轻步靠近'
  }
  // Branch H: Sharp / guarded banter (explicitly conservative idle fallback)
  else if (isTeasingOrSharpPrompt(text)) {
    mood = 'sharp'
    cue = '微微抬眼，语气不紧不慢'
    const options = [
      '少把我和那些麻烦事扯在一块。我只在乎药效准不准，别的事一概懒得多管。',
      '试毒也要讲分寸和记录的，胡乱来只会白白糟蹋材料。你可别瞎起哄。',
    ]
    answer = seededPick(options, effectiveSeed, avoid)
    intent = 'idle_rest'
    triggerReason = 'sharp 语气按配置保守回退 idle（本轮无独立生气/吐槽帧）'
  }
  // Branch I: Recovery acknowledgment or conservative natural free-text response
  else if (recovery) {
    mood = 'calm'
    cue = '神色舒缓了些，轻轻点了点头'
    const options = [
      '缓过来就好。喝口热茶润润喉，想聊点什么轻松的都可以。',
      '嗯，没事就好。药铺里随时有地方让你歇脚，不用客气。',
    ]
    answer = seededPick(options, effectiveSeed, avoid)
    intent = 'idle_rest'
    triggerReason = '情绪恢复平稳，退出安静锁定并保持自然待机'
  } else {
    // General natural in-character reply
    mood = 'calm'
    cue = text.length > 26 ? '认真听完，轻轻歪了歪头' : ''
    const options = [
      '嗯，我在听呢。你接着说，要是有需要我帮忙琢磨的细节，直接摊开讲就行。',
      '听起来倒挺有意思。你继续说，我在手边顺便替你记着要点。',
      '慢点说也无妨，我手头活计不赶，这会儿正好空着耳朵听你聊。',
    ]
    answer = seededPick(options, effectiveSeed, avoid)
    intent = 'idle_rest'
    triggerReason = '自由对话保守自然回应，保持 calm 待机'
  }

  const reply = normalizeRoleplayReply(
    {
      mood: forcedMoodOverride ?? mood,
      cue,
      line: answer,
    },
    {
      workId,
      characterId,
      sessionId,
      turnId,
      requestId,
      isReroll,
    },
  )

  if (reply.moodWasFallback) {
    intent = 'idle_rest'
    triggerReason = `收到未知情绪 "${reply.rawMood}"，已安全回退 calm / idle`
  }

  const nextMemory: ConversationMemory = {
    topic: nextTopic,
    referent: nextReferent,
    emotionalTone: nextTone,
    quietRequested: nextQuiet,
    lastMood: reply.mood,
    lastIntent: intent,
    turnCount: memory.turnCount + (isReroll ? 0 : 1),
    seed: memory.seed,
    recentAnswers: [...memory.recentAnswers.slice(-6), reply.answer],
  }

  return {
    reply,
    intent,
    triggerReason,
    nextMemory,
  }
}
