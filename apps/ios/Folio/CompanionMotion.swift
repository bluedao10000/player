import Foundation

// Keep the decision order and expressions in sync with companion/turn-adapter.ts.
// A history refresh or an acknowledgement overtaken by a newer answer isn't an event.
struct CompanionReaction: Equatable {
  let expires = ContinuousClock.now + .milliseconds(3500)
  let id: String
  let intent: String
  let mood: String

  init?(turns: [RoleplaySession.Turn], request: String, replacing target: String? = nil) {
    guard !request.isEmpty, let index = turns.lastIndex(where: {
      $0.answer?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    }) else { return nil }
    let turn = turns[index]
    guard turn.id == (target ?? request), turn.rerollId == (target == nil ? nil : request) else { return nil }

    id = request
    let text = turn.text ?? ""
    let answer = turn.answer ?? ""
    let reply = (turn.cue ?? "") + " " + answer
    mood = turn.mood ?? "calm"
    let prior = turns[..<index].suffix(2).map { [$0.text, $0.answer, $0.cue].compactMap { $0 }.joined(separator: " ") }
    func matches(_ value: String, _ pattern: String) -> Bool {
      value.range(of: pattern, options: .regularExpression) != nil
    }
    if matches(answer, Self.silence) || matches(text, Self.quiet) ||
        matches((prior + [text, reply]).joined(separator: " "), Self.distress) {
      intent = "quiet_companion"
    } else if ["warm", "calm"].contains(mood), matches(text, Self.invite), !matches(text, Self.negation),
              matches(reply, Self.agree), !matches(reply, Self.refusal) {
      intent = "playful_tumble"
    } else if mood == "flustered" {
      intent = "bashful_react"
    } else if mood == "warm", !matches(reply, Self.comfort), matches(reply, Self.approach) {
      intent = "curious_step"
    } else {
      intent = "idle_rest"
    }
  }

  func performance(in pack: CompanionPack) -> String {
    if intent == "playful_tumble", let action = pack.config.intentMap[intent]?.action,
       action != pack.config.defaultAction, pack.action(action) != nil { return intent }
    if intent != "idle_rest" && intent != "playful_tumble" { return intent }
    if mood != "warm", let mapped = pack.config.moodMap[mood], mapped.hasDedicatedFrames {
      return mapped.defaultIntent
    }
    return "idle_rest"
  }

  private static let silence = #"^[\s.。…·\-—~～!?！？,，、]*$"#
  private static let quiet = #"(别打滚|不要打滚|别翻滚|不要翻滚|别闹|安静点|安静一下|先安静|别动|严肃点|正经点|说正经的|别开玩笑)"#
  private static let distress = #"(难过|伤心|哭|流泪|委屈|嘲笑|欺负|孤单|害怕|崩溃|痛苦|焦虑|失眠|被骂|讨厌我|笑话我|冷落|受伤|心烦|压抑|低落|纸条.*嘲|嘲笑.*纸条|心情不好|很累|撑不住)"#
  private static let comfort = #"(别难过|别怕|没事的|会好起来|别理他们|别放在心上|我陪着你|陪你坐一会儿|辛苦了|先歇会儿|不必在意那些人|委屈你了|别哭)"#
  private static let invite = #"(打个滚|打滚|翻个跟头|翻跟头|翻个滚|滚一个|滚一圈|来个翻滚)"#
  private static let negation = #"(别|不要|不用|不必|没让你|不是让你|千万别|刚才说|提到|“[^”]*(打滚|翻滚|跟头)[^”]*”|"[^"]*(打滚|翻滚|跟头)[^"]*"|如果|假如|要是|为什么|怎么会)"#
  private static let refusal = #"(才不|不要|不行|没空|别闹|正经|拒绝|算了|休想|免谈|怎么可能|不干|无聊|幼稚|才没|不做|不滚|不翻)"#
  private static let agree = #"(好吧|行吧|那就|看好了|只此一次|就一次|来一个|滚给你|翻一个|顺势|蜷身|打了个滚|翻了过去|滚了一圈|接招|既然你想看|陪你闹)"#
  private static let approach = #"(看看|瞧瞧|给我看|拿来看看|让我看看|凑近|凑过来|探头|走近|靠近|过来|稀奇|稀有|什么品种|什么药|什么草|有意思|好奇|仔细看看|眼睛一亮|拿来|给我瞧|研究|闻闻)"#
}

// One step per atlas frame. Interpolate its share of the stride over the frame's duration.
struct CompanionMotion {
  struct Step {
    let frame: Int
    let offset: CGSize
    let milliseconds: Int
    let travel: CGFloat
  }

  static func steps(_ pack: CompanionPack, action name: String, bodyWidth: CGFloat) -> [Step] {
    guard let (action, tag) = pack.action(name) else { return [] }
    let count = tag.to - tag.from + 1
    let weights = action.travelPhaseWeights ?? action.stridePhaseWeights ?? []
    let sum = weights.count == count && weights.allSatisfy({ $0 >= 0 }) ? weights.reduce(0, +) : 0
    let offsets = action.anchorOffsets ?? []
    return (0..<count).map { i in
      let frame = tag.from + i
      let duration = i < action.frameDurationsMs.count ? action.frameDurationsMs[i] : pack.atlas.frames[frame].duration
      let anchor = i < offsets.count ? offsets[i] : []
      let offset = anchor.count == 2 ? CGSize(width: anchor[0], height: anchor[1]) : .zero
      let fraction = sum > 0 ? weights[i] / sum : 1 / CGFloat(count)
      let distance = min(10, max(0, action.travelBodyWidths)) * bodyWidth * fraction
      return Step(frame: frame, offset: offset, milliseconds: min(10_000, max(30, duration)), travel: distance)
    }
  }

  static func destination(intent: String, from x: CGFloat, span: CGFloat, bodyWidth: CGFloat,
                          action: CompanionPack.Action, mapping: CompanionPack.Mapping?) -> CGFloat {
    guard action.travelBodyWidths > 0 else { return x }
    if intent == "enter_stage" { return span / 2 }
    let units = action.loop ? (mapping?.stepDistanceBodyWidths ?? 0.72) : action.travelBodyWidths
    let distance = min(span / 2, max(0, units) * bodyWidth)
    return x <= span / 2 ? x + distance : x - distance
  }
}
