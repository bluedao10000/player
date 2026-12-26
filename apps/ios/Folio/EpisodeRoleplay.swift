import SwiftUI

struct EpisodeWatchScope: Hashable {
  let work, chapter: String
  let episode: Int
  let revision: Int64

  init?(work: String, chapter: String, status: RoleplayEpisode) {
    guard status.status == "aired", status.episode > 0,
      let revision = status.revision, revision > 0 else { return nil }
    self.init(work: work, chapter: chapter, episode: status.episode, revision: revision)
  }

  init(work: String, chapter: String, episode: Int, revision: Int64) {
    self.work = work
    self.chapter = chapter
    self.episode = episode
    self.revision = revision
  }

  var path: String { "roleplay/\(work)/\(chapter)" }

  func validate(_ episode: RoleplayEpisode) throws {
    guard episode.episode == self.episode,
      episode.matchesLatestRecommendation(revision: revision) else { throw RoleplayEntryIssue.outOfSync }
  }

  var confirmTitle: String { "看完了，聊第 \(episode) 集" }
}

struct RoleplayLaunch: Hashable {
  let work, chapter, title: String
  var episode: Int? = nil
  var revision: Int64? = nil
  var selection: RoleplaySelection = .episode

  var page: Page { .episodeRoleplay(work, chapter, title, expectedRevision: revision, selection: selection) }
  var path: String { "roleplay/\(work)/\(chapter)" }
  var priorPage: Page? {
    guard let episode, episode > 1 else { return nil }
    return .exploration(.init(work: work, title: title, edition: "", chapter: chapter,
      recommendedEpisode: episode, earlierOnly: true))
  }
}

private struct OpenRoleplayKey: EnvironmentKey {
  static let defaultValue: @MainActor (RoleplayLaunch, EpisodeWatchScope?) -> Void = { _, _ in }
}

extension EnvironmentValues {
  var openRoleplay: @MainActor (RoleplayLaunch, EpisodeWatchScope?) -> Void {
    get { self[OpenRoleplayKey.self] }
    set { self[OpenRoleplayKey.self] = newValue }
  }
}

extension Shelf {
  func roleplayStatus(work: String, chapter: String) async throws -> RoleplayEpisode {
    let data = try await call("roleplay/\(work)/\(chapter)/status")
    try Task.checkCancellation()
    return try JSONDecoder().decode(RoleplayEpisode.self, from: data)
  }

  func watchedEpisode(_ scope: EpisodeWatchScope, status: RoleplayEpisode) async throws -> RoleplayEpisode? {
    guard hasChatIdentity else { return nil }
    let owner = readerGeneration
    let data = try await chatCall(scope.path, query: [URLQueryItem(name: "history", value: "1")])
    try Task.checkCancellation()
    guard owner == readerGeneration else { throw CancellationError() }
    let current = try JSONDecoder().decode(RoleplayEpisode.self, from: data)
    try status.validateAccountEpisode(current)
    return current.watched == true ? current : nil
  }

  func confirmEpisodeWatch(_ scope: EpisodeWatchScope, status checkedStatus: RoleplayEpisode? = nil,
                           whileCurrent: @MainActor () -> Bool = { true }) async throws -> RoleplayEpisode {
    let owner = readerGeneration
    guard whileCurrent() else { throw CancellationError() }
    let status: RoleplayEpisode
    if let checkedStatus { status = checkedStatus }
    else { status = try await roleplayStatus(work: scope.work, chapter: scope.chapter) }
    try scope.validate(status)
    guard whileCurrent(), owner == readerGeneration else { throw CancellationError() }
    if let current = try await watchedEpisode(scope, status: status) { return current }
    try Task.checkCancellation()
    let data = try await chatCall(scope.path + "/confirm",
      ["watched": true, "expectedRevision": scope.revision, "expectedEpisode": scope.episode],
      start: true, whileCurrent: { whileCurrent() && owner == self.readerGeneration })
    try Task.checkCancellation()
    guard whileCurrent(), owner == readerGeneration else { throw CancellationError() }
    let current = try JSONDecoder().decode(RoleplayEpisode.self, from: data)
    try scope.validate(current)
    guard current.watched == true else { throw RoleplayEntryIssue.outOfSync }
    return current
  }
}

struct RoleplayInvite: Hashable {
  let work, chapter: String
  let revision: Int64
  let scene, character: String

  private static let host = "www.codeiy.com"
  private static let fragment = "episode-roleplay"
  private static let slug = #"^[a-z0-9][a-z0-9_-]{0,159}\z"#
  private static let version = #"^[1-9][0-9]*\z"#

  init?(work: String, chapter: String, revision: Int64, scene: String, character: String) {
    guard [work, chapter, scene, character].allSatisfy({
      $0.range(of: Self.slug, options: .regularExpression) != nil
    }), revision > 0, revision <= 9_007_199_254_740_991 else { return nil }
    self.work = work
    self.chapter = chapter
    self.revision = revision
    self.scene = scene
    self.character = character
  }

  init?(url: URL) {
    guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
      parts.scheme == "https", parts.host == Self.host, parts.port == nil,
      parts.user == nil, parts.password == nil, parts.fragment == Self.fragment
    else { return nil }
    let path = parts.percentEncodedPath.split(separator: "/", omittingEmptySubsequences: false)
    guard path.count == 5, path[0].isEmpty, path[1] == "work", path[3] == "chapter" else { return nil }
    func value(_ key: String) -> String? {
      let matches = parts.queryItems?.filter { $0.name == key }
      guard matches?.count == 1 else { return nil }
      return matches?.first?.value
    }
    guard value("roleplay") == "1", let token = value("latestRevision"),
      token.range(of: Self.version, options: .regularExpression) != nil,
      let revision = Int64(token), let scene = value("roleScene"), let character = value("roleCharacter")
    else { return nil }
    self.init(work: String(path[2]), chapter: String(path[4]), revision: revision,
      scene: scene, character: character)
  }

  var url: URL {
    var parts = URLComponents()
    parts.scheme = "https"
    parts.host = Self.host
    parts.path = "/work/\(work)/chapter/\(chapter)"
    parts.queryItems = [
      .init(name: "roleplay", value: "1"), .init(name: "latestRevision", value: String(revision)),
      .init(name: "roleScene", value: scene), .init(name: "roleCharacter", value: character),
    ]
    parts.fragment = Self.fragment
    return parts.url!
  }
}

enum RoleplaySelection: Hashable {
  case episode
  case chooser
  case character(String)
  case invitation(RoleplayInvite)

  var invite: RoleplayInvite? {
    if case .invitation(let invite) = self { return invite }
    return nil
  }

  func scenes(in episode: RoleplayEpisode) -> [RoleplayEpisode.Scene] {
    guard episode.status == "aired", episode.watched == true else { return [] }
    let entries = episode.entries ?? []
    switch self {
    case .episode, .chooser: return entries
    case .character(let slug): return entries.filter { $0.character == slug }
    case .invitation(let invite):
      guard episode.revision == invite.revision else { return [] }
      let matches = entries.filter { $0.id == invite.scene && $0.character == invite.character }
      return matches.count == 1 ? matches : []
    }
  }
}

struct RoleplayEpisode: Decodable {
  struct Scene: Decodable, Identifiable {
    let id, characterName, label, prompt: String
    let readerIdentity, character: String?
    var readerStarters: [String]? = nil
    var moodPortraits: [String: String]? = nil
    var identityLabel: String { readerIdentity.map { "这次，你是 " + $0 } ?? "这次就做你自己" }
  }
  struct Previous: Decodable {
    let id, scene: String
    let resumable: Bool?
  }
  struct Followup: Decodable {
    let outcome, reason: String
    let chapter: String?
    let revision: Int64?
    let predictionIndex: Int?
    let prediction: RoleplayPrediction?
    let evidence: [RoleplayEvidence]
  }
  struct Editorial: Decodable {
    let predictions: [RoleplayPrediction]?
    let followups: [Followup]?
  }

  let episode: Int
  let status: String
  let watched: Bool?
  let revision: Int64?
  var characters: [String]? = nil
  let entries: [Scene]?
  let sessions: [Previous]?
  let editorial: Editorial?

  func matchesLatestRecommendation(revision expected: Int64, requireRevision: Bool = true) -> Bool {
    status == "aired" && (revision == expected || (!requireRevision && revision == nil))
  }

  func validateAccountEpisode(_ account: RoleplayEpisode) throws {
    guard status == "aired", let revision, revision > 0, episode > 0,
      account.status == "aired", account.episode == episode
    else { throw RoleplayEntryIssue.outOfSync }
    if let accountRevision = account.revision, accountRevision != revision {
      throw RoleplayEntryIssue.outOfSync
    }
    if account.watched == true, account.revision == nil {
      throw RoleplayEntryIssue.outOfSync
    }
  }

  func prediction(for activity: ActivityGuess) -> RoleplayPrediction? {
    guard status == "aired", watched == true, revision == activity.revision,
      let predictions = editorial?.predictions, predictions.indices.contains(activity.predictionIndex)
    else { return nil }
    return predictions[activity.predictionIndex]
  }
}

struct RoleplayEvidence: Decodable, Identifiable {
  let label, url: String
  let quote: String?
  var id: String { url + label }

  var destination: URL? {
    guard !url.contains("\\"), !url.hasPrefix("//"),
      let parsed = URL(string: url, relativeTo: LibraryAPI.origin),
      parsed.scheme == "https" || (url.hasPrefix("/") && parsed.host == LibraryAPI.origin.host)
    else { return nil }
    return parsed
  }
}
struct RoleplayPrediction: Decodable, Identifiable {
  let title: String
  var id: String { title }
}

struct RoleplayGuess: Decodable {
  let revision: Int64
  let predictionIndex: Int
  let note: String?

  func matches(revision: Int64, predictionIndex: Int) -> Bool {
    self.revision == revision && self.predictionIndex == predictionIndex
  }
}

struct RoleplayReveal: Decodable {
  let sourceChapter: String
  let sourceRevision: Int64
  let predictionIndex: Int
  let title, outcome, reason: String
  let myNote: String?
  let evidence: [RoleplayEvidence]

  func matches(_ followup: RoleplayEpisode.Followup) -> Bool {
    sourceChapter == followup.chapter && sourceRevision == followup.revision
      && predictionIndex == followup.predictionIndex
  }

  func matches(_ activity: ActivityGuess) -> Bool {
    sourceChapter == activity.chapter && sourceRevision == activity.revision
      && predictionIndex == activity.predictionIndex
  }
}

private func revealLabel(_ outcome: String) -> String {
  switch outcome {
  case "confirmed": "还真是这样！"
  case "refuted": "这回猜错了"
  default: "这集还没揭晓"
  }
}

@MainActor
@ViewBuilder private func episodeEvidence(_ anchors: [RoleplayEvidence]) -> some View {
  if anchors.contains(where: { $0.destination != nil || $0.quote != nil }) {
    VStack(alignment: .leading, spacing: 8) {
      Label("原作出处", systemImage: "book.pages")
        .font(.footnote.weight(.semibold)).foregroundStyle(sky)
      ForEach(anchors) { anchor in
        VStack(alignment: .leading, spacing: 5) {
          if let url = anchor.destination {
            Link(destination: url) {
              Label(anchor.label, systemImage: "arrow.up.right")
                .font(.subheadline.weight(.medium)).frame(minHeight: 44)
            }.tint(sky)
          }
          if let quote = anchor.quote {
            AsideQuote(text: "“" + quote + "”")
          }
        }
      }
    }
    .padding(.leading, 12)
    .overlay(alignment: .leading) {
      Rectangle().fill(sky.opacity(0.36)).frame(width: 2).accessibilityHidden(true)
    }
  }
}

@MainActor
@ViewBuilder private func pastPredictions(_ items: [RoleplayEpisode.Followup]) -> some View {
  if !items.isEmpty {
    Text("上集的猜想，猜对了吗？").font(.headline).accessibilityAddTraits(.isHeader)
    ForEach(Array(items.enumerated()), id: \.offset) { _, item in
      VStack(alignment: .leading, spacing: 10) {
        Text(revealLabel(item.outcome) + (item.prediction.map { " · " + $0.title } ?? ""))
          .font(.subheadline.bold())
        Text(item.reason).font(.subheadline)
        episodeEvidence(item.evidence)
      }
      .padding(12).frame(maxWidth: .infinity, alignment: .leading).editorialCard(cornerRadius: 12)
    }
  }
}

struct RoleplaySession: Decodable, Identifiable {
  struct Turn: Decodable, Identifiable {
    let id: String
    let text, answer: String?
    var mood, cue, stage, mode: String?
    var rerollId: String? = nil

    var replyID: String { rerollId ?? id }
  }
  struct State: Decodable {
    let mode: String
    let turns: [Turn]
  }
  let id: String
  let state: State
  let entry: RoleplayEpisode.Scene?
  let opening: String?
  let evidence: [RoleplayEvidence]?
  let predictions: [RoleplayPrediction]?
  let revisionChanged: Bool
  var revision: Int64? = nil
  var rerollAvailable: Bool? = nil
  var exchanges: [Turn] { state.turns.filter { $0.text != nil || $0.answer != nil } }
  var canSpeak: Bool { state.mode != "ended" }

  var milestones: [String: String] {
    let stages = ["guarded", "wavering", "open"]
    var highest: Int?
    var labels: [String: String] = [:]
    for turn in state.turns where turn.answer?.isEmpty == false {
      guard let stage = turn.stage, let rank = stages.firstIndex(of: stage) else { continue }
      if let highest {
        guard rank > highest else { continue }
        labels[turn.id] = stage == "open" ? "卸下心防" : "态度松动"
      }
      highest = rank
    }
    return labels
  }

  var rerollTarget: Turn? {
    guard rerollAvailable == true, !revisionChanged, state.mode == "acting",
      let target = exchanges.last(where: { $0.text?.isEmpty == false && $0.answer?.isEmpty == false }),
      target.rerollId == nil else { return nil }
    return target
  }
}

enum RoleplayEntryIssue: String, Error {
  case withdrawn = "本集的角色场景暂未开放。"
  case outOfSync = "本集的场景状态正在同步，请重试。"
  case invitationExpired = "分享的这一幕已更新或下线。"
  case invitationWithdrawn = "分享的这一幕已下线。"
  case characterUnavailable = "本集暂时没有这位角色可以聊的场景。"
  case roomUnavailable = "原来的对话暂时打不开，草稿仍保存在原对话。"
  case empty = "本集暂时没有可聊的场景。"
  case network = "本集的角色场景没加载出来，请重试。"

  var canChooseAgain: Bool {
    switch self {
    case .invitationExpired, .characterUnavailable, .roomUnavailable: true
    default: false
    }
  }

  var prefersRetry: Bool { self == .network || self == .outOfSync }
}

struct RoleplayRoomReference: Equatable {
  let id, scene: String
  let character: String?
  let revision: Int64

  func validate(_ room: RoleplaySession, endedAllowed: Bool = false) throws {
    guard room.id == id, !room.revisionChanged, room.entry?.id == scene,
      room.entry?.character == character, room.revision == nil || room.revision == revision
    else { throw RoleplayRestorationIssue.revised }
    if !room.canSpeak && !endedAllowed { throw RoleplayRestorationIssue.ended }
  }
}

struct RoleplayReroll: Equatable {
  let id, targetID: String

  var body: [String: String] { ["id": id, "action": "reroll", "targetId": targetID, "locale": "zh-CN"] }

  func wasApplied(in result: RoleplaySession, replacing original: RoleplaySession) -> Bool {
    guard result.id == original.id, !result.revisionChanged,
      let before = original.state.turns.first(where: { $0.id == targetID }),
      let after = result.state.turns.first(where: { $0.id == targetID }) else { return false }
    return after.rerollId == id && after.text == before.text
      && after.answer?.isEmpty == false && after.answer != before.answer
  }
}

enum RoleplayRestorationIssue: String, Error {
  case unavailable = "这段演绎暂时打不开。"
  case unpublished = "这一集暂时无法回看。"
  case unwatched = "这段演绎需要先看完本集。"
  case revised = "这一幕已经更新，原来的对话暂时打不开。"
  case ended = "这段演绎已结束。"
}

extension ActivityConversation {
  func validateRoleplayEpisode(_ episode: RoleplayEpisode) throws {
    guard let revision, let scene, !scene.isEmpty else { throw RoleplayRestorationIssue.unavailable }
    guard episode.status == "aired" else { throw RoleplayRestorationIssue.unpublished }
    guard episode.watched == true else { throw RoleplayRestorationIssue.unwatched }
    guard episode.revision == revision, self.episode == nil || episode.episode == self.episode,
      episode.entries?.contains(where: { $0.id == scene }) == true else {
      throw RoleplayRestorationIssue.revised
    }
  }

  func validateRoleplayRoom(_ room: RoleplaySession) throws {
    guard room.id == sessionId else { throw RoleplayRestorationIssue.unavailable }
    guard !room.revisionChanged, let scene, room.entry?.id == scene,
      room.revision == nil || room.revision == revision else {
      throw RoleplayRestorationIssue.revised
    }
    if !room.canSpeak { throw RoleplayRestorationIssue.ended }
  }
}

struct EpisodeRoleplayEntry: View {
  let work, chapter, title: String
  var expectedRevision: Int64? = nil
  var selection: RoleplaySelection = .episode
  var onRecommendationChanged: @MainActor () -> Void = {}
  var openLibrary: @MainActor () -> Void = {}
  var restoration: ActivityConversation? = nil
  @Environment(Shelf.self) private var shelf

  var body: some View {
    EpisodeRoleplayAccess(entry: self).id(shelf.chatLifetime)
  }
}

private struct EpisodeRoleplayAccess: View {
  let entry: EpisodeRoleplayEntry
  @State private var activeScene = ""
  @State private var activeRoom: RoleplayRoomReference?

  var body: some View {
    let (work, chapter) = (entry.work, entry.chapter)
    let restoration = entry.restoration
    let scene = restoration?.scene ?? activeScene
    let scope = "roleplay/\(work)/\(chapter)"
    ChatAccess(draftKey: scope + "/" + scene, draftScope: scope, initialSession: restoration?.sessionId) { draft, session, signIn in
      EpisodeRoleplayPanel(work: work, chapter: chapter, title: entry.title,
        expectedRevision: entry.expectedRevision, selection: entry.selection,
        onRecommendationChanged: entry.onRecommendationChanged, openLibrary: entry.openLibrary,
        restoration: restoration, signIn: signIn, draft: draft, session: session,
        activeScene: $activeScene, activeRoom: $activeRoom)
    }
  }
}

struct RoleplayHighlight: Identifiable {
  struct Quote: Identifiable {
    let id: String
    let number: Int
    let cue, line: String
  }
  let current: Quote
  let earlier: [Quote]
  let question: String
  var id: String { current.id }

  init?(room: RoleplaySession, through target: RoleplaySession.Turn) {
    guard !room.revisionChanged else { return nil }
    var previous: [Quote] = []
    for turn in room.state.turns {
      guard turn.mode == nil || turn.mode == "acting",
            let line = turn.answer?.trimmingCharacters(in: .whitespacesAndNewlines), !line.isEmpty else { continue }
      let quote = Quote(id: turn.replyID, number: previous.count + 1,
        cue: turn.cue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "",
        line: String(line.prefix(150)) + (line.count > 150 ? "…" : ""))
      if turn.replyID == target.replyID {
        current = quote
        earlier = previous
        let text = turn.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        question = String(text.prefix(64)) + (text.count > 64 ? "…" : "")
        return
      }
      previous.append(quote)
    }
    return nil
  }
}

private struct RoleplaySharePreview: View {
  let highlight: RoleplayHighlight
  let title, name: String
  @Environment(\.dismiss) private var dismiss
  private enum Format { case solo, dialogue, pair }
  @State private var format = Format.solo
  @State private var previous = ""

  private func quote(_ item: RoleplayHighlight.Quote) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      if format == .pair {
        Text("第 \(item.number) 轮").font(.caption.weight(.medium)).foregroundStyle(sakura)
      }
      if !item.cue.isEmpty { Text(verbatim: item.cue).font(.footnote).foregroundStyle(.secondary) }
      Text(verbatim: item.line).font(.system(size: 20, weight: .medium, design: .serif)).lineSpacing(5)
    }
  }

  private var card: some View {
    VStack(alignment: .leading, spacing: 18) {
      Text(verbatim: title).font(.subheadline).foregroundStyle(.secondary)
      Text(verbatim: name).font(.title2.bold()).foregroundStyle(sakura)
      if format == .dialogue {
        Text(verbatim: "我　" + highlight.question).font(.body).foregroundStyle(.secondary)
      } else if format == .pair, let prior = highlight.earlier.first(where: { $0.id == previous }) ?? highlight.earlier.last {
        quote(prior)
        Divider()
      }
      quote(highlight.current)
      Divider()
      Text("Folio 时光   ·   AI 同人演绎").font(.caption).foregroundStyle(.secondary)
    }
    .fixedSize(horizontal: false, vertical: true)
    .padding(22).frame(width: 360, alignment: .leading)
    .background(LinearGradient(colors: [surface, ink], startPoint: .topLeading, endPoint: .bottomTrailing))
    .environment(\.colorScheme, .dark).dynamicTypeSize(.large)
  }

  private var rendered: Image? {
    let renderer = ImageRenderer(content: card)
    renderer.scale = 3
    return renderer.uiImage.map { Image(uiImage: $0) }
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(spacing: 16) {
          Picker("分享内容", selection: $format) {
            Text("单句").tag(Format.solo)
            if !highlight.question.isEmpty { Text("问答").tag(Format.dialogue) }
            if !highlight.earlier.isEmpty { Text("前后呼应").tag(Format.pair) }
          }.pickerStyle(.segmented)
          if format == .pair, let last = highlight.earlier.last {
            Picker("选择前一句", selection: Binding(get: { previous.isEmpty ? last.id : previous }, set: { previous = $0 })) {
              ForEach(highlight.earlier) { item in
                Text(verbatim: "第 \(item.number) 轮　" + String(item.line.prefix(18))).tag(item.id)
              }
            }
          }
          if let image = rendered {
            image.resizable().scaledToFit().frame(maxWidth: 360)
            Text("分享前请检查图片中的私人信息。").font(.footnote)
            ShareLink(item: image, preview: SharePreview(name, image: image)) {
              Label("分享图片", systemImage: "square.and.arrow.up")
            }.buttonStyle(.borderedProminent)
          } else {
            Text("无法生成图片")
          }
        }.padding()
      }.navigationTitle("分享卡预览").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("关闭") { dismiss() } }
    }
  }
}

private struct RoleplaySpeaker: View {
  let scene: RoleplayEpisode.Scene
  let portrait: String?
  var mood: String?

  private var emotion: String? {
    switch mood {
    case "guarded": "戒备"
    case "wavering": "动摇"
    case "flustered": "微慌"
    case "warm": "柔和"
    case "sharp": "锋利"
    default: nil
    }
  }

  private var fallback: some View {
    Artwork(path: portrait, monogram: scene.characterName, imageAlignment: .top)
  }

  var body: some View {
    HStack(spacing: 8) {
      Group {
        if let mood, let reference = scene.moodPortraits?[mood],
           let url = LibraryAPI.image(reference.hasPrefix("/i/") ? "https://img.codeiy.com" + reference : reference) {
          ReaderArtworkImage(url: url) { phase in
            if case .success(let image) = phase {
              image.resizable().scaledToFill()
            } else { fallback }
          }
        } else { fallback }
      }
      .frame(width: 34, height: 34).clipShape(Circle()).accessibilityHidden(true)
      Text(scene.characterName).font(.subheadline.weight(.semibold)).foregroundStyle(starlight)
      if let emotion {
        Text(emotion).font(.caption).foregroundStyle(sky)
          .padding(.horizontal, 9).padding(.vertical, 4).background(surfaceElevated, in: Capsule())
      }
    }
  }
}

private struct RoleplayLine: View {
  let name, line, messageID: String
  let animate: Bool
  var mood, cue, milestone: String?
  var share: (() -> Void)? = nil
  var reroll: (() -> Void)? = nil
  @Binding var feedback: String?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var appeared = false

  private var border: Color {
    switch mood {
    case "guarded": sky.opacity(0.4)
    case "wavering": Color(red: 0.76, green: 0.68, blue: 1).opacity(0.5)
    case "flustered": sakura.opacity(0.55)
    case "warm": starlightGold.opacity(0.45)
    case "sharp": coralDanger.opacity(0.6)
    default: hairline
    }
  }

  var body: some View {
    let shape = UnevenRoundedRectangle(topLeadingRadius: 5, bottomLeadingRadius: 18,
      bottomTrailingRadius: 18, topTrailingRadius: 18)
    let value = ConversationCopy.prose(line)
    let action = cue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let spokenLabel = [name, milestone, action, value].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "，")
    DialogueWidth(fraction: 0.84) {
      VStack(alignment: .leading, spacing: 8) {
        if let milestone {
          Text("✦ \(milestone)").font(.caption.weight(.medium)).foregroundStyle(starlightGold)
        }
        if !action.isEmpty {
          Text(action).font(.footnote).foregroundStyle(editorialMuted)
        }
        ForEach(Array(value.components(separatedBy: "\n\n").enumerated()), id: \.offset) { _, text in
          DialogueText(text: text)
        }
      }
      .padding(.horizontal, 14).padding(.vertical, 10)
      .background(surface, in: shape).overlay(shape.strokeBorder(border, lineWidth: 0.5))
    }
    .contentShape(Rectangle())
    .contextMenu {
      ConversationOptions(text: value, messageID: messageID, character: true, feedback: $feedback)
      if let share { Button("分享角色回复", systemImage: "square.and.arrow.up", action: share) }
      if let reroll {
        Button("换个说法", systemImage: "arrow.clockwise", action: reroll)
      }
    }
    .accessibilityElement(children: .combine).accessibilityLabel(spokenLabel)
    .opacity(animate && !appeared ? 0 : 1)
    .offset(y: animate && !reduceMotion && !appeared ? 4 : 0)
    .onAppear {
      guard animate && !appeared else { return }
      withAnimation(.easeOut(duration: 0.24)) { appeared = true }
      UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }
  }
}

extension RoleplayEpisode.Scene {
  func replies(opening: String?) -> [String] {
    let options = (readerStarters ?? []).filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    return ChatSuggestions.unique(options.isEmpty ? [prompt] : options, limit: 3, excluding: opening ?? "")
  }
}

extension RoleplaySession {
  var suggestionTurn: Turn? {
    guard canSpeak, !revisionChanged, let turn = state.turns.last(where: {
      $0.mode == "acting" && $0.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
        && $0.answer?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    }), let answer = turn.answer, answer.contains(where: { !$0.isWhitespace && !"….。—-".contains($0) })
    else { return nil }
    return turn
  }
}

struct NextReplies: Decodable {
  let turnId: String
  let rerollId: String?
  let suggestions: [String]

  func options(for turn: RoleplaySession.Turn) -> [String]? {
    guard turnId == turn.id, (rerollId ?? "") == (turn.rerollId ?? "") else { return nil }
    return ChatSuggestions.unique(suggestions, limit: 2)
  }
}

private struct NextReplyPanel: View {
  let path: String
  let turn: RoleplaySession.Turn
  let companionTap: Int
  @Binding var draft: String
  @FocusState.Binding var focused: Bool
  @Environment(Shelf.self) private var shelf
  @State private var expanded = false
  @State private var loading = false
  @State private var cached: [String]?
  @State private var highlighted = false

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 8) {
        Button {
          expanded.toggle()
          if expanded {
            focused = false
            loading = cached == nil
          }
        } label: {
          Label(loading ? "想想怎么接…" : expanded ? "收起建议" : "怎么接？",
            systemImage: expanded ? "chevron.down" : "sparkles")
            .font(.subheadline.weight(.medium)).foregroundStyle(sky)
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityIdentifier("roleplay-next")
        .background(highlighted ? sky.opacity(0.15) : .clear, in: Capsule().inset(by: -4))
        if loading { ProgressView().controlSize(.small) }
        if expanded && !loading && cached?.isEmpty != false {
          Text(cached == nil ? "暂时没连上，稍后再试。" : "这句没有合适的建议。")
            .font(.footnote).foregroundStyle(editorialMuted)
        }
      }
      if expanded, let cached, !cached.isEmpty {
        DraftSuggestions(questions: cached, draft: $draft, focused: $focused)
      }
    }
    .onChange(of: companionTap) {
      if cached?.isEmpty == false { expanded = true }
      else if !expanded { highlighted = true }
    }
    .task(id: highlighted) {
      guard highlighted else { return }
      try? await Task.sleep(for: .seconds(1.4))
      highlighted = false
    }
    .task(id: expanded) {
      guard expanded, cached == nil else { return }
      let reader = shelf.readerGeneration
      var body = ["turnId": turn.id, "locale": "zh-CN"]
      if let reroll = turn.rerollId, !reroll.isEmpty { body["rerollId"] = reroll }
      let data = try? await shelf.chatCall(path + "/suggestions", body)
      guard !Task.isCancelled, reader == shelf.readerGeneration else { return }
      loading = false
      if let data, let response = try? JSONDecoder().decode(NextReplies.self, from: data) {
        cached = response.options(for: turn)
      }
    }
    .onDisappear { expanded = false; loading = false }
    .onChange(of: expanded) { if !expanded { loading = false } }
  }
}

private struct EpisodeRoleplayPanel: View {
  let work, chapter, title: String
  let expectedRevision: Int64?
  let selection: RoleplaySelection
  let onRecommendationChanged: @MainActor () -> Void
  let openLibrary: @MainActor () -> Void
  let restoration: ActivityConversation?
  @Binding var signIn: Bool
  @Environment(Shelf.self) private var shelf
  @Environment(\.openRoleplay) private var openRoleplay
  @Environment(\.dismiss) private var dismiss
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.readerCatalog) private var catalog
  @FocusState private var composerFocused: Bool
  @State private var episode: RoleplayEpisode?
  @State private var chat: RoleplaySession?
  @Binding var draft: String
  @Binding var session: String?
  @Binding var activeScene: String
  @Binding var activeRoom: RoleplayRoomReference?
  @State private var trialNotice: TrialNotice?
  @State private var issue: String?
  @State private var loading = false
  @State private var entryIssue: RoleplayEntryIssue?
  @State private var restorationIssue: RoleplayRestorationIssue?
  @State private var statusIssue: String?
  @State private var busy = false
  @State private var reload = 0
  @State private var loadedRoomReload: Int?
  @State private var attempted: (operation: String, id: String)?
  @State private var pending: (id: String, text: String)?
  @State private var sent = 0
  @State private var arrivingID: String?
  @State private var reaction: CompanionReaction?
  @State private var companionTap = 0
  @State private var highlight: RoleplayHighlight?
  @State private var showGuess = false
  @State private var feedback: String?
  @State private var canGuess = false
  @State private var hasReveal = false
  @State private var choosing = false
  @State private var recommendationRevision: Int64?
  @State private var showExitConfirmation = false
  @State private var showRerollConfirmation = false
  @State private var pendingReroll: RoleplayReroll?
  @State private var unavailableRerollTarget: String?
  @State private var rerollIssue: String?
  @State private var refreshAfterRerollConflict = false
  @State private var fallbackWatchPrompt = false

  private var path: String { "roleplay/\(work)/\(chapter)" }
  private var accountID: Int { shelf.readerGeneration }
  private var effectiveSelection: RoleplaySelection { choosing && selection == .episode ? .chooser : selection }
  private var catalogWork: Work? { catalog?.items.first { $0.slug == work } }
  private var canReadChapter: Bool { catalogWork?.chapters?.contains(where: { $0.slug == chapter }) == true }
  private var episodeLabel: String { episode.map { "第 \($0.episode) 集" } ?? "" }
  private var predictions: [RoleplayPrediction] {
    episode?.editorial?.predictions ?? chat?.predictions ?? []
  }
  private var showPredictions: Bool {
    !predictions.isEmpty || hasReveal || episode?.editorial?.followups?.isEmpty == false
  }
  private func portrait(_ scene: RoleplayEpisode.Scene) -> String? {
    let people = catalogWork?.characters ?? []
    if let slug = scene.character, let image = people.first(where: { $0.slug == slug })?.image { return image }
    let matches = people.filter { $0.title == scene.characterName }
    return matches.count == 1 ? matches.first?.image : nil
  }

  var body: some View {
    Group {
      if let episode, let chat, let scene = chat.entry, !chat.revisionChanged, !choosing {
        dialogue(episode, chat, scene)
          .sheet(item: $highlight) { item in
            RoleplaySharePreview(highlight: item, title: title + " · " + episodeLabel, name: scene.characterName)
          }
          .safeAreaInset(edge: .top, spacing: 0) { sceneBar(episode, scene) }
          .toolbar {
            ToolbarItem(placement: .principal) {
              ConversationTitle(title: title, scope: episodeLabel, name: scene.characterName, portrait: portrait(scene))
            }
            ToolbarItem(placement: .topBarTrailing) { menu(episode, chat) }
          }
      } else {
        DetailScroll {
          if let restorationIssue {
            recovery(restorationIssue.rawValue, identifier: "activity-roleplay-unavailable",
              chooseScene: restorationIssue != .unpublished && episode?.status == "aired", retry: false)
          } else if let entryIssue {
            recovery(entryIssue.rawValue, identifier: "roleplay-unavailable",
              chooseScene: entryIssue.canChooseAgain && episode?.status == "aired", retry: entryIssue.prefersRetry)
          } else if let message = statusIssue ?? issue {
            recovery(message, identifier: "roleplay-unavailable", chooseScene: false, retry: true)
          } else if let episode, restoration == nil, statusIssue == nil {
            entrance(episode)
          }
          if let trialNotice { TrialPrompt(notice: trialNotice, signIn: $signIn) }
          if busy || loading { ProgressView("正在打开对话…") }
        }
      }
    }
    .task(id: "\(path)/\(reload)") {
      guard chat == nil || loadedRoomReload != reload || choosing else { return }
      if let restoration { await restore(restoration) }
      else { await loadStatus() }
    }
    .task(id: episode?.watched == true ? episode?.revision : nil) {
      await loadProgress()
    }
    .alert("结束这段演绎？", isPresented: $showExitConfirmation) {
      Button("取消", role: .cancel) {}
      Button("确认结束", role: .destructive) {
        guard pending == nil, !loading else { return }
        send("exit")
      }
    } message: {
      Text("结束后无法继续这段对话。想稍后再聊，直接返回即可。")
    }
    .alert("换个说法？", isPresented: $showRerollConfirmation) {
      Button("取消", role: .cancel) {}
      Button("确认换句") { reroll() }
        .accessibilityIdentifier("roleplay-confirm-reroll")
    } message: {
      let price = shelf.isGuest ? "会用掉 1 次试聊。" : "按一次正常发言计费。"
      Text("换句成功后，这一条会被替换，后续对话只使用新回复。\(price)每轮只能换一次。")
    }
    .sheet(isPresented: $showGuess) {
      EditorialSheet(title: "下集押宝") { predictionPanel }
        .presentationDetents([.medium, .large])
    }
    .sheet(isPresented: $fallbackWatchPrompt, onDismiss: {
      if episode?.watched != true && entryIssue == nil && statusIssue == nil { dismiss() }
    }) {
      if let episode, let scope = EpisodeWatchScope(work: work, chapter: chapter, status: episode) {
        EditorialSheet(title: episodeLabel, closeTitle: "取消",
          closeIdentifier: "roleplay-cancel", onClose: { fallbackWatchPrompt = false }) {
          Text("角色对话会聊到本集剧情。").font(.subheadline).foregroundStyle(editorialMuted)
          Button(scope.confirmTitle) {
            perform {
              try await confirm(scope)
              fallbackWatchPrompt = false
            }
          }
          .buttonStyle(EditorialButtonStyle(prominent: true))
          .disabled(busy || trialNotice?.requiresLogin == true).accessibilityIdentifier("roleplay-confirm")
          if let trialNotice { TrialPrompt(notice: trialNotice, signIn: $signIn) }
          if let issue = entryIssue?.rawValue ?? issue { Text(issue).foregroundStyle(editorialMuted) }
        }
        .presentationDetents([.height(episode.episode == 1 ? 230 : 300), .medium])
        .interactiveDismissDisabled(busy)
      }
    }
  }

  private func recovery(_ message: String, identifier: String, chooseScene: Bool, retry: Bool) -> some View {
    VStack(alignment: .leading, spacing: 14) {
      Text(message)
        .font(editorialTitle(.title3, size: 21, dynamicTypeSize: textSize))
        .foregroundStyle(starlight)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier(identifier)
      if retry {
        Button("重试本集", systemImage: "arrow.clockwise") { reload += 1 }
          .buttonStyle(EditorialButtonStyle(prominent: true))
          .disabled(busy || loading)
          .accessibilityIdentifier("roleplay-retry-episode")
      } else if canReadChapter {
        readChapterLink.buttonStyle(EditorialButtonStyle(prominent: true))
      } else {
        workLink.buttonStyle(EditorialButtonStyle(prominent: true))
      }
      VStack(alignment: .leading, spacing: 0) {
        if chooseScene {
          Button {
            openRoleplay(.init(work: work, chapter: chapter, title: title, selection: .chooser), nil)
          } label: {
            Label("重新选择本集场景", systemImage: "person.bubble").frame(minHeight: 44)
          }.accessibilityIdentifier("roleplay-reselect-episode")
        }
        if retry && canReadChapter { readChapterLink }
        if retry || canReadChapter { workLink }
        Button(action: openLibrary) {
          Label("返回书库", systemImage: "books.vertical").frame(minHeight: 44)
        }.accessibilityIdentifier("roleplay-back-library")
      }.font(.subheadline.weight(.semibold)).foregroundStyle(sky)
    }
    .padding(18).frame(maxWidth: .infinity, alignment: .leading)
    .editorialCard(cornerRadius: 18)
  }

  private var readChapterLink: some View {
    NavigationLink(value: Page.chapter(work, chapter)) {
      Label("看本集", systemImage: "book").frame(minHeight: 44)
    }.accessibilityIdentifier("roleplay-read-chapter")
  }

  private var workLink: some View {
    NavigationLink(value: Page.world(work)) {
      Label("查看作品", systemImage: "text.book.closed").frame(minHeight: 44)
    }.accessibilityIdentifier("roleplay-view-work")
  }

  @ViewBuilder private func entrance(_ episode: RoleplayEpisode) -> some View {
    if episode.watched == true {
      if hasReveal {
        Button("上集猜想已揭晓") { showGuess = true }.frame(minHeight: 44)
      }
      if !busy && !loading {
        Text(episodeLabel + " · 选一幕聊聊").font(.headline).monospacedDigit()
          .accessibilityIdentifier("roleplay-episode-heading")
        ForEach(effectiveSelection.scenes(in: episode)) { scene in
          Button {
            perform { try await open(scene, episode) }
          } label: {
            HStack(spacing: 12) {
              Artwork(path: portrait(scene), monogram: scene.characterName)
                .frame(width: 44, height: 44).clipShape(Circle())
              VStack(alignment: .leading, spacing: 4) {
                Text("和\(scene.characterName)说话").font(.headline)
                Text(scene.label).font(.subheadline).foregroundStyle(editorialMuted)
                if scene.readerIdentity != nil { Text(scene.identityLabel).font(.caption).foregroundStyle(sky) }
              }
              Spacer(minLength: 0)
              if episode.sessions?.contains(where: { $0.scene == scene.id && $0.resumable != false }) == true {
                Text("接着聊").font(.footnote)
              }
              Image(systemName: "chevron.right").font(.caption)
            }.padding(12).editorialCard(cornerRadius: 14)
          }.accessibilityIdentifier("roleplay-scene-" + scene.id)
        }
      }
    } else if !loading && statusIssue == nil {
      if episode.status == "aired" {
        Text(episodeLabel + " · 角色对话").font(.headline).monospacedDigit()
        HStack(spacing: 16) {
          if canReadChapter { readChapterLink }
          if episode.episode > 1 { priorLink(episode) }
        }
      } else {
        recovery(episodeLabel + "播出后开放角色对话。", identifier: "roleplay-unavailable",
          chooseScene: false, retry: false)
        if episode.episode > 1 { priorLink(episode) }
      }
    }
  }

  private func priorLink(_ episode: RoleplayEpisode) -> some View {
    NavigationLink("先聊之前的剧情", value: Page.exploration(.init(work: work, title: title, edition: "",
      chapter: chapter, recommendedEpisode: episode.episode, earlierOnly: true)))
      .frame(maxWidth: .infinity, minHeight: 44)
  }

  private func sceneBar(_ episode: RoleplayEpisode, _ scene: RoleplayEpisode.Scene) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      let heading = Text(scene.label)
        .font(editorialTitle(.headline, size: 16, dynamicTypeSize: textSize))
        .multilineTextAlignment(.leading)
        .lineLimit(2)
      if restoration == nil && selection.invite == nil && effectiveSelection.scenes(in: episode).count > 1 {
        Button {
          choosing = true
          chat = nil
          activeRoom = nil
          composerFocused = false
          reload += 1
        } label: {
          HStack(spacing: 6) {
            heading
            Image(systemName: "chevron.down").font(.caption).foregroundStyle(sky)
          }.frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(scene.label + "，换一幕")
        .accessibilityIdentifier("roleplay-change-scene")
        .disabled(busy || loading || pending != nil)
      } else {
        heading.accessibilityIdentifier("roleplay-episode-heading")
      }
      Spacer(minLength: 0)
      NavigationLink(value: Page.exploration(.episodeCompanion(work: work, title: title,
        edition: catalogWork?.edition ?? "", chapter: chapter, episode: episode.episode))) {
        Label("问 Folio", systemImage: "text.bubble")
          .font(.subheadline.weight(.medium)).foregroundStyle(sky)
          .frame(minHeight: 44).contentShape(Rectangle())
      }
      .fixedSize(horizontal: true, vertical: false)
      .accessibilityHint("打开第 \(episode.episode) 集的独立剧情问答，保留角色对话草稿")
      .accessibilityIdentifier("roleplay-episode-companion")
      .disabled(busy || loading)
    }
    .frame(maxWidth: 680).padding(.horizontal, 18)
    .frame(maxWidth: .infinity).background(ink)
  }

  private func menu(_ episode: RoleplayEpisode, _ room: RoleplaySession) -> some View {
    Menu {
      if availableReroll(in: room) != nil {
        Button("换个说法", systemImage: "arrow.clockwise") { askToReroll() }
          .accessibilityIdentifier("roleplay-reroll")
      }
      if showPredictions { Button("下集押宝", systemImage: "sparkles") { showGuess = true } }
      if let revision = episode.revision, let scene = room.entry, let character = scene.character,
         let invite = RoleplayInvite(work: work, chapter: chapter, revision: revision,
           scene: scene.id, character: character) {
        ShareLink(item: invite.url) { Label("分享这一幕", systemImage: "square.and.arrow.up") }
          .accessibilityIdentifier("roleplay-share-scene")
      }
      EpisodeFollowButton(work: work, signIn: $signIn)
      NavigationLink("回到章节", value: Page.chapter(work, chapter))
      if room.state.mode != "ended" {
        Button("结束演绎", systemImage: "stop.circle", role: .destructive) { showExitConfirmation = true }
          .disabled(busy || loading || pending != nil)
      }
    } label: { Image(systemName: "ellipsis.circle").frame(width: 44, height: 44) }
      .accessibilityLabel("对话选项")
      .accessibilityIdentifier("roleplay-options")
  }

  private func stage(_ scene: RoleplayEpisode.Scene, showIntro: Bool) -> some View {
    let entry = catalogWork?.chapters?.first { $0.slug == chapter }
    let image = entry?.image
    return VStack(alignment: .leading, spacing: 8) {
      if showIntro && LibraryAPI.image(image) != nil {
        Artwork(path: image, imageAlignment: .top).frame(height: 116)
          .overlay(LinearGradient(colors: [ink.opacity(0.03), ink.opacity(0.38)],
            startPoint: .top, endPoint: .bottom))
          .clipShape(.rect(cornerRadius: 12))
      }
      if showIntro, let intro = entry?.intro?.trimmingCharacters(in: .whitespacesAndNewlines), !intro.isEmpty {
        Text(intro).font(.subheadline).foregroundStyle(editorialMuted)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("roleplay-chapter-intro")
      }
      if scene.readerIdentity != nil {
        Text(scene.identityLabel).font(.caption.weight(.medium)).foregroundStyle(sky)
          .padding(.horizontal, 9).padding(.vertical, 5).background(surfaceElevated, in: Capsule())
      } else {
        Text(scene.identityLabel).font(.caption).foregroundStyle(editorialMuted)
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }

  private static let messageLimit = 1500

  private func companion(_ room: RoleplaySession, _ scene: RoleplayEpisode.Scene) -> CompanionContext? {
    guard room.canSpeak, let id = scene.character, let people = catalogWork?.characters,
          let slug = ChatCast.identities(people)[id] else { return nil }
    return CompanionContext(key: work + "/" + slug, name: scene.characterName,
      session: room.id, focused: composerFocused, reaction: reaction, onTap: { companionTap += 1 })
  }

  private func dialogue(_ episode: RoleplayEpisode, _ room: RoleplaySession, _ scene: RoleplayEpisode.Scene) -> some View {
    let turns = room.exchanges
    let milestones = room.milestones
    let ended = !room.canSpeak
    let rerollTarget = availableReroll(in: room)?.id
    return ConversationThread(latest: pending?.id ?? turns.last?.id, sent: sent, companion: companion(room, scene)) {
      stage(scene, showIntro: turns.isEmpty && pending == nil)
      if let opening = room.opening, !opening.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        VStack(alignment: .leading, spacing: 8) {
          RoleplaySpeaker(scene: scene, portrait: portrait(scene))
          RoleplayLine(name: scene.characterName, line: opening, messageID: room.id, animate: false,
            feedback: $feedback)
        }
      } else if turns.isEmpty && pending == nil && !ended {
        HStack(spacing: 12) {
          Artwork(path: portrait(scene), monogram: scene.characterName)
            .frame(width: 48, height: 48).clipShape(Circle())
          Text("想对\(scene.characterName)说什么？")
            .font(.headline).fixedSize(horizontal: false, vertical: true)
        }
      }
      if !ended && turns.isEmpty && pending == nil && trialNotice == nil {
        let replies = scene.replies(opening: room.opening)
        if !replies.isEmpty && (replies.count > 1 || draft.isEmpty) {
          VStack(alignment: .leading, spacing: 8) {
            Text("选一句再改，或自己写").font(.caption).foregroundStyle(editorialMuted)
            DraftSuggestions(questions: replies, draft: $draft, focused: $composerFocused)
          }.disabled(busy || loading)
        }
      }
      ForEach(turns) { turn in
        VStack(alignment: .leading, spacing: 14) {
          if let text = turn.text { ConversationReaderLine(text: text) }
          if let answer = turn.answer {
            VStack(alignment: .leading, spacing: 8) {
              RoleplaySpeaker(scene: scene, portrait: portrait(scene), mood: turn.mood)
              RoleplayLine(name: scene.characterName, line: answer, messageID: turn.replyID, animate: arrivingID == turn.id,
                mood: turn.mood, cue: turn.cue, milestone: milestones[turn.id],
                share: turn.mode == nil || turn.mode == "acting" ? {
                  highlight = RoleplayHighlight(room: room, through: turn)
                } : nil,
                reroll: rerollTarget == turn.id ? { askToReroll() } : nil,
                feedback: $feedback)
              if rerollTarget == turn.id && pendingReroll == nil {
                Button("换个回答", systemImage: "arrow.clockwise") { askToReroll() }
                  .font(.footnote.weight(.medium)).foregroundStyle(sky).frame(minHeight: 44)
                  .accessibilityIdentifier("roleplay-reroll-inline")
              }
            }
            rerollStatus(turn.id)
          }
        }.conversationTurn(turn.id)
      }
      if let pending {
        VStack(alignment: .leading, spacing: 14) {
          ConversationReaderLine(text: pending.text)
          if let issue {
            ConversationRetry(reason: issue) {
              send("speak", pending.text, retryID: pending.id)
            } edit: {
              draft = pending.text; self.pending = nil; self.issue = nil; composerFocused = true
            }
          } else { ResponseWait(label: "正在想怎么接…", role: true) }
        }.conversationTurn(pending.id)
      }
      if canGuess && (ended || turns.filter({ $0.answer?.isEmpty == false }).count >= 3) {
        VStack(alignment: .leading, spacing: 4) {
          Text("聊到这，你觉得下集会怎么走？").font(.subheadline).foregroundStyle(editorialMuted)
          Button("押个猜想，下周看结果 →") { showGuess = true }
            .font(.subheadline.weight(.medium)).frame(minHeight: 44)
            .accessibilityIdentifier("roleplay-prediction-invite")
        }
      }
      if ended {
        Text("这段演绎已结束。").font(.footnote).foregroundStyle(editorialMuted)
        if restoration == nil {
          NavigationLink("重新开始", value: Page.episodeRoleplay(work, chapter, title, selection: .chooser))
            .frame(minHeight: 44).disabled(busy)
        }
      }
    } composer: {
      if let issue, pending == nil {
        Text(issue).font(.footnote).foregroundStyle(coralDanger)
      }
      if !ended {
        if let trialNotice { TrialPrompt(notice: trialNotice, signIn: $signIn) }
        if let feedback { Text("已在本机标记 · " + feedback).font(.footnote).foregroundStyle(editorialMuted) }
        if !busy && !loading && pending == nil && trialNotice == nil, let turn = room.suggestionTurn {
          NextReplyPanel(path: path + "/sessions/" + room.id, turn: turn, companionTap: companionTap, draft: $draft,
            focused: $composerFocused)
            .id([String(accountID), room.id, String(episode.revision ?? 0), scene.id, turn.id, turn.rerollId ?? ""])
        }
        ConversationComposer(draft: Binding(get: { pending == nil ? draft : "" }, set: { draft = $0 }),
          placeholder: turns.isEmpty ? (room.opening == nil ? "写下第一句话…" : "想对\(scene.characterName)说什么？") : "接着\(scene.characterName)的话聊…",
          identifier: "roleplay-question", limit: Self.messageLimit,
          blocked: busy || loading || pending != nil || trialNotice?.requiresLogin == true,
          awaitingReceipt: pending != nil,
          send: { send("speak", draft.trimmingCharacters(in: .whitespacesAndNewlines)) },
          focused: $composerFocused)
      }
    }.id(room.id)
  }

  @ViewBuilder private var predictionPanel: some View {
    if let editorial = episode?.editorial, let revision = episode?.revision, !shelf.isGuest {
      EpisodeReaderProgress(path: path, revision: revision, editorial: editorial, canGuess: $canGuess)
        .id(revision)
    } else {
      ForEach(predictions) { item in
        Text(item.title).font(.headline)
      }
      pastPredictions(episode?.editorial?.followups ?? [])
      if shelf.isGuest && !predictions.isEmpty {
        Button("登录后保存猜想") { showGuess = false; signIn = true }.frame(minHeight: 44)
      }
    }
  }

  private func loadProgress() async {
    canGuess = false
    hasReveal = false
    guard let revision = episode?.revision, episode?.watched == true else { return }
    if !shelf.isGuest {
      if !predictions.isEmpty, let response: EpisodeReaderProgress.GuessResponse = try? await read(path + "/guess") {
        canGuess = response.closed != true && response.guess?.revision != revision
      }
      if restoration == nil,
         let response: EpisodeReaderProgress.RevealResponse = try? await read(path + "/reveal") {
        hasReveal = !response.items.isEmpty
      }
      if shelf.weeklyFollows == nil { try? await shelf.refreshWeeklyFollows() }
    }
  }

  private func requestID(_ operation: String) -> String {
    if let attempted, attempted.operation == operation { return attempted.id }
    let id = UUID().uuidString.lowercased()
    attempted = (operation, id)
    return id
  }

  private func read<Value: Decodable>(_ endpoint: String, _ body: [String: Any]? = nil) async throws -> Value {
    let owner = accountID
    let data: Data
    if endpoint == path + "/status" {
      data = try await shelf.call(endpoint)
    } else {
      data = try await shelf.chatCall(endpoint, body)
    }
    try Task.checkCancellation()
    guard owner == accountID else { throw CancellationError() }
    return try JSONDecoder().decode(Value.self, from: data)
  }

  private func loadStatus() async {
    guard !busy else { return }
    loading = true
    entryIssue = nil
    statusIssue = nil
    issue = nil
    let owner = accountID
    defer { if !Task.isCancelled && owner == accountID { loading = false } }
    do {
      let current = try await checkedEpisode()
      guard owner == accountID else { return }
      try await enter(current)
    } catch {
      guard !Task.isCancelled, owner == accountID, !(error is CancellationError) else { return }
      if error is RoleplayRestorationIssue {
        entryIssue = .roomUnavailable
      } else if let failure = error as? RoleplayEntryIssue {
        entryIssue = failure
      } else if case AccountError.response(404, _, _) = error {
        entryIssue = .outOfSync
      } else if let account = error as? AccountError, shelf.isGuest, let notice = TrialNotice(account) {
        trialNotice = notice
      } else {
        entryIssue = .network
      }
    }
  }

  private func publicStatus(checkInvite: Bool = true) async throws -> RoleplayEpisode {
    do {
      let status: RoleplayEpisode = try await read(path + "/status")
      guard ["aired", "scheduled"].contains(status.status), status.episode > 0,
        let revision = status.revision, revision > 0
      else { throw RoleplayEntryIssue.outOfSync }
      if checkInvite, let invite = effectiveSelection.invite,
         !status.matchesLatestRecommendation(revision: invite.revision) {
        episode = status.status == "aired" ? .init(episode: status.episode, status: status.status,
          watched: nil, revision: revision, entries: nil, sessions: nil, editorial: nil) : nil
        throw status.status == "aired" ? RoleplayEntryIssue.invitationExpired : .invitationWithdrawn
      }
      return .init(episode: status.episode, status: status.status, watched: nil,
        revision: revision, entries: nil, sessions: nil, editorial: nil)
    } catch AccountError.response(404, _, _) {
      if expectedRevision != nil { onRecommendationChanged() }
      episode = nil
      throw !checkInvite || effectiveSelection.invite == nil ? RoleplayEntryIssue.withdrawn : .invitationWithdrawn
    }
  }

  private func checkedEpisode() async throws -> RoleplayEpisode {
    let status = try await publicStatus()
    let initialRevision = recommendationRevision ?? expectedRevision
    let recheckRecommendation = initialRevision != nil && status.revision != initialRevision
    let current: RoleplayEpisode
    if recheckRecommendation {
      onRecommendationChanged()
      current = try await accountEpisode(try await publicStatus())
    } else {
      do {
        current = try await accountEpisode(status)
      } catch RoleplayEntryIssue.outOfSync {
        current = try await accountEpisode(try await publicStatus())
      }
    }
    if expectedRevision != nil {
      if !recheckRecommendation && (current.revision != initialRevision || current.status != "aired") {
        onRecommendationChanged()
      }
      recommendationRevision = current.revision
    }
    return current
  }

  private func accountEpisode(_ status: RoleplayEpisode) async throws -> RoleplayEpisode {
    guard status.status == "aired", shelf.hasChatIdentity else { return status }
    do {
      let current: RoleplayEpisode = try await read(path)
      try status.validateAccountEpisode(current)
      return current.watched == true ? current : status
    } catch AccountError.response(404, _, _), AccountError.response(_, "revision_changed", _) {
      throw RoleplayEntryIssue.outOfSync
    }
  }

  private func confirm(_ scope: EpisodeWatchScope) async throws {
    let current = try await shelf.confirmEpisodeWatch(scope, whileCurrent: { fallbackWatchPrompt })
    try await enter(current)
  }

  private func restore(_ activity: ActivityConversation) async {
    guard !busy else { return }
    loading = true
    statusIssue = nil
    entryIssue = nil
    restorationIssue = nil
    issue = nil
    let owner = accountID
    defer { if !Task.isCancelled && owner == accountID { loading = false } }
    do {
      guard shelf.hasChatIdentity, !activity.sessionId.isEmpty else { throw RoleplayRestorationIssue.unavailable }
      episode = try await publicStatus()
      let query = [URLQueryItem(name: "history", value: "1")]
      let data = try await shelf.chatCall(path, query: query)
      try Task.checkCancellation()
      guard owner == accountID else { return }
      let current = try JSONDecoder().decode(RoleplayEpisode.self, from: data)
      try activity.validateRoleplayEpisode(current)
      let sessionData = try await shelf.chatCall(path + "/sessions/" + activity.sessionId, query: query)
      try Task.checkCancellation()
      guard owner == accountID else { return }
      let room = try JSONDecoder().decode(RoleplaySession.self, from: sessionData)
      try activity.validateRoleplayRoom(room)
      guard let revision = activity.revision, let scene = room.entry,
        current.entries?.contains(where: { $0.id == scene.id && $0.character == scene.character }) == true
      else { throw RoleplayRestorationIssue.revised }
      try await verifyPublicRevision(current)
      episode = current
      activeRoom = .init(id: room.id, scene: scene.id, character: scene.character, revision: revision)
      install(room)
    } catch {
      guard !Task.isCancelled, owner == accountID, !(error is CancellationError) else { return }
      if let invalid = error as? RoleplayRestorationIssue {
        restorationIssue = invalid
      } else if let failure = error as? RoleplayEntryIssue {
        restorationIssue = failure == .withdrawn ? .unpublished : nil
        if restorationIssue == nil { entryIssue = failure }
      } else if case AccountError.response(let status, let code, _) = error, (400..<500).contains(status) {
        switch code {
        case "revision_changed": restorationIssue = .revised
        case "watch_required": restorationIssue = .unwatched
        case "not_available" where episode?.status != "aired": restorationIssue = .unpublished
        default: restorationIssue = .unavailable
        }
      } else {
        statusIssue = "这段演绎没加载出来，请重试。"
      }
    }
  }

  private func enter(_ current: RoleplayEpisode) async throws {
    episode = current
    chat = nil
    let entries = effectiveSelection.scenes(in: current)
    if let activeRoom, activeRoom.id == session, !choosing {
      guard current.watched == true, entries.contains(where: {
        $0.id == activeRoom.scene && $0.character == activeRoom.character
      }), current.revision == activeRoom.revision else {
        throw RoleplayEntryIssue.roomUnavailable
      }
      try await reopen(activeRoom, current: current)
      return
    }
    guard current.watched == true else {
      if current.status == "aired" { fallbackWatchPrompt = true }
      return
    }
    if entries.isEmpty {
      switch effectiveSelection {
      case .invitation: throw RoleplayEntryIssue.invitationExpired
      case .character: throw RoleplayEntryIssue.characterUnavailable
      default: throw RoleplayEntryIssue.empty
      }
    }
    if effectiveSelection != .chooser, !choosing, entries.count == 1, let scene = entries.first {
      try await open(scene, current)
    }
  }

  private func verifyPublicRevision(_ current: RoleplayEpisode) async throws {
    let status = try await publicStatus()
    try status.validateAccountEpisode(current)
  }

  private func reopen(_ reference: RoleplayRoomReference, current: RoleplayEpisode) async throws {
    do {
      let room: RoleplaySession = try await read(path + "/sessions/" + reference.id)
      try reference.validate(room)
      try await verifyPublicRevision(current)
      install(room)
    } catch AccountError.response(404, _, _), AccountError.response(_, "revision_changed", _),
      AccountError.response(_, "watch_required", _), is RoleplayRestorationIssue {
      throw effectiveSelection.invite == nil ? RoleplayEntryIssue.roomUnavailable : .invitationExpired
    }
  }

  private func open(_ scene: RoleplayEpisode.Scene, _ current: RoleplayEpisode) async throws {
    guard let revision = current.revision, effectiveSelection.scenes(in: current).contains(where: {
      $0.id == scene.id && $0.character == scene.character
    }) else { throw RoleplayEntryIssue.outOfSync }
    try await verifyPublicRevision(current)
    for prior in current.sessions ?? [] where prior.scene == scene.id && prior.resumable != false {
      let reference = RoleplayRoomReference(id: prior.id, scene: scene.id, character: scene.character, revision: revision)
      do {
        let room: RoleplaySession = try await read(path + "/sessions/" + prior.id)
        try reference.validate(room)
        try await verifyPublicRevision(current)
        activeRoom = reference
        install(room)
        return
      } catch RoleplayRestorationIssue.ended {
        continue
      }
    }
    let reference = RoleplayRoomReference(
      id: requestID("scene/\(scene.id)/\(revision)"), scene: scene.id, character: scene.character, revision: revision)
    var body: [String: Any] = ["id": reference.id, "scene": scene.id,
      "readerIdentity": scene.readerIdentity ?? "", "expectedRevision": revision]
    if let character = scene.character, !character.isEmpty {
      body["expectedCharacter"] = character
    }
    let room: RoleplaySession = try await read(path + "/sessions", body)
    try reference.validate(room)
    try await verifyPublicRevision(current)
    attempted = nil
    activeRoom = reference
    install(room)
  }

  private func install(_ room: RoleplaySession, reaction: CompanionReaction? = nil) {
    self.reaction = reaction
    chat = room
    loadedRoomReload = reload
    activeScene = room.entry?.id ?? activeScene
    session = room.id
    feedback = nil
    choosing = false
    pending = nil
    pendingReroll = nil
    unavailableRerollTarget = nil
    rerollIssue = nil
    refreshAfterRerollConflict = false
  }

  private func availableReroll(in room: RoleplaySession) -> RoleplaySession.Turn? {
    guard !busy, !loading, pending == nil, trialNotice?.requiresLogin != true,
      let target = room.rerollTarget, target.id != unavailableRerollTarget else { return nil }
    return target
  }

  private func askToReroll() {
    guard let chat, availableReroll(in: chat) != nil else { return }
    composerFocused = false
    showRerollConfirmation = true
  }

  @ViewBuilder private func rerollStatus(_ turnID: String) -> some View {
    if pendingReroll?.targetID == turnID || unavailableRerollTarget == turnID {
      if let rerollIssue {
        VStack(alignment: .leading, spacing: 4) {
          Text(rerollIssue).foregroundStyle(editorialMuted)
          if pendingReroll?.targetID == turnID, trialNotice?.requiresLogin != true {
            Button("重试换句") { reroll() }.frame(minHeight: 44)
              .disabled(busy).accessibilityIdentifier("roleplay-retry-reroll")
          } else if refreshAfterRerollConflict {
            Button("刷新对话") { refreshRerollRoom() }.frame(minHeight: 44)
              .disabled(busy).accessibilityIdentifier("roleplay-refresh-after-reroll")
          }
        }.font(.footnote)
      } else if busy {
        ResponseWait(label: "正在换个说法…", role: true)
      }
    }
  }

  private func reroll() {
    guard let chat, let activeRoom, let target = availableReroll(in: chat) else { return }
    let operation = pendingReroll.flatMap { $0.targetID == target.id ? $0 : nil }
      ?? RoleplayReroll(id: UUID().uuidString.lowercased(), targetID: target.id)
    pendingReroll = operation
    rerollIssue = nil
    issue = nil
    trialNotice = nil
    busy = true
    let reader = accountID
    Task {
      defer { busy = false }
      do {
        guard reader == accountID else { return }
        let updated: RoleplaySession = try await read(path + "/sessions/" + chat.id, operation.body)
        guard reader == accountID else { return }
        try activeRoom.validate(updated)
        guard operation.wasApplied(in: updated, replacing: chat) else { throw URLError(.badServerResponse) }
        arrivingID = nil
        install(updated, reaction: CompanionReaction(turns: updated.state.turns, request: operation.id, replacing: target.id))
      } catch {
        guard reader == accountID else { return }
        await rerollFailed(error, target: target.id)
      }
    }
  }

  private func rerollFailed(_ error: Error, target: String) async {
    if error is RoleplayRestorationIssue {
      await invalidateRoom()
      return
    }
    if let error = error as? AccountError {
      if shelf.isGuest, let notice = TrialNotice(error) {
        trialNotice = notice
        return
      }
      if case .response(let status, let code, let message) = error {
        switch code {
        case "reroll_same_reply":
          rerollIssue = "换出的说法和原来一样，这次没计入次数。"
        case "reroll_unavailable":
          unavailableRerollTarget = target
          pendingReroll = nil
          refreshAfterRerollConflict = true
          rerollIssue = "这段对话有更新，请先刷新。"
        case "revision_changed", "watch_required":
          await invalidateRoom()
        default:
          if status == 404 && code == "not_available" {
            await invalidateRoom()
          } else if status == 404 || status == 405 {
            unavailableRerollTarget = target
            pendingReroll = nil
            rerollIssue = "这句现在不能换了。"
          } else {
            rerollIssue = status == 402 || status == 429 ? message : "刚才没能换句，可以重试。"
          }
        }
        return
      }
    }
    if !(error is CancellationError) { rerollIssue = "刚才没能换句，可以重试。" }
  }

  private func refreshRerollRoom() {
    guard let chat, let activeRoom, refreshAfterRerollConflict, !busy else { return }
    busy = true
    let reader = accountID
    Task {
      defer { busy = false }
      do {
        let query = [URLQueryItem(name: "history", value: "1")]
        let data = try await shelf.chatCall(path + "/sessions/" + chat.id, query: query)
        try Task.checkCancellation()
        guard reader == accountID else { return }
        let room = try JSONDecoder().decode(RoleplaySession.self, from: data)
        try activeRoom.validate(room, endedAllowed: true)
        install(room)
      } catch is RoleplayRestorationIssue {
        if reader == accountID { await invalidateRoom() }
      } catch AccountError.response(_, "revision_changed", _), AccountError.response(_, "watch_required", _),
        AccountError.response(404, "not_available", _) {
        if reader == accountID { await invalidateRoom() }
      } catch {
        guard reader == accountID, !(error is CancellationError) else { return }
        rerollIssue = "暂时没能刷新这段对话，可以再试一次。"
      }
    }
  }

  private func send(_ action: String, _ text: String = "", retryID: String? = nil) {
    guard let chat, let activeRoom, !busy, !chat.revisionChanged, chat.state.mode != "ended" else { return }
    if action == "speak" {
      guard !text.isEmpty, text.unicodeScalars.count <= 1500, trialNotice?.requiresLogin != true,
            pending == nil || retryID != nil else { return }
      let id = retryID ?? UUID().uuidString.lowercased()
      pendingReroll = nil
      rerollIssue = nil
      refreshAfterRerollConflict = false
      pending = (id, text)
      sent += 1
      draft = text
      composerFocused = false
      feedback = nil
    }
    perform {
      let target = path + "/sessions/" + chat.id
      let id = pending?.id ?? requestID(chat.id + "/" + action)
      let body: [String: Any] = [
        "id": id, "action": action, "text": text,
        "recommended": action == "speak" && chat.entry?.prompt == text, "locale": "zh-CN",
      ]
      let next: RoleplaySession = try await read(target, body)
      try activeRoom.validate(next, endedAllowed: true)
      arrivingID = pending?.id
      if action == "speak", next.state.turns.contains(where: { $0.id == id && $0.text == text }) {
        draft = ""
      } else if action == "speak" {
        throw URLError(.badServerResponse)
      }
      install(next, reaction: action == "speak" ? CompanionReaction(turns: next.state.turns, request: id) : nil)
    }
  }

  private func perform(_ operation: @escaping @MainActor () async throws -> Void) {
    guard !busy else { return }
    busy = true
    issue = nil
    trialNotice = nil
    let reader = accountID
    Task {
      defer { busy = false }
      do {
        guard reader == accountID else { return }
        try await operation()
        if reader == accountID {
          attempted = nil
        }
      } catch is CancellationError {
        return
      } catch let error as AccountError where shelf.isGuest && TrialNotice(error) != nil {
        if reader == accountID {
          trialNotice = TrialNotice(error)
          if let pending { draft = pending.text; self.pending = nil }
        }
      } catch AccountError.response(_, "turn_in_progress", _) {
        if reader == accountID { issue = "上一句还没回，等一下再发吧。" }
      } catch AccountError.response(404, _, _), AccountError.response(_, "revision_changed", _),
        AccountError.response(_, "watch_required", _), is RoleplayRestorationIssue {
        guard reader == accountID else { return }
        await invalidateRoom()
      } catch let failure as RoleplayEntryIssue {
        if reader == accountID {
          entryIssue = failure
          chat = nil
          showGuess = false
        }
      } catch AccountError.response(let status, _, let message)
        where [401, 402, 429].contains(status) {
        if reader == accountID { issue = message }
      } catch AccountError.message(let message) {
        if reader == accountID { issue = message }
      } catch {
        if reader == accountID { issue = "刚才没发出去，再试一次？" }
      }
    }
  }

  private func invalidateRoom() async {
    let owner = accountID
    if restoration != nil {
      restorationIssue = .revised
    } else if activeRoom != nil {
      entryIssue = .roomUnavailable
    } else if effectiveSelection.invite != nil {
      entryIssue = .invitationExpired
    } else {
      entryIssue = .outOfSync
    }
    pending = nil
    chat = nil
    showGuess = false
    pendingReroll = nil
    episode = nil
    do {
      let status = try await publicStatus(checkInvite: false)
      guard owner == accountID else { return }
      episode = status
      if status.status != "aired" {
        if restoration != nil { restorationIssue = .unpublished }
        else { entryIssue = effectiveSelection.invite == nil ? .withdrawn : .invitationWithdrawn }
      }
    } catch RoleplayEntryIssue.withdrawn {
      guard owner == accountID else { return }
      if restoration != nil { restorationIssue = .unpublished }
      else { entryIssue = effectiveSelection.invite == nil ? .withdrawn : .invitationWithdrawn }
    } catch {
      guard owner == accountID, !(error is CancellationError) else { return }
      statusIssue = "本集的场景状态没查到，请重试。"
      entryIssue = nil
      restorationIssue = nil
    }
  }
}

private struct EpisodeFollowButton: View {
  let work: String
  @Binding var signIn: Bool
  @Environment(Shelf.self) private var shelf
  @State private var busy = false
  @State private var issue: String?

  var body: some View {
    if shelf.user == nil {
      button("登录后追番") { signIn = true }
    } else if let following = shelf.weeklyFollows {
      let isFollowing = following.contains(work)
      button(isFollowing ? "取消追番" : "追番") {
        Task { await update(!isFollowing) }
      }
    } else if issue != nil {
      button("重新加载追番状态") { Task { await update() } }
    } else {
      ProgressView().accessibilityLabel("正在加载追番状态")
    }
    if let issue { Text(issue).foregroundStyle(.secondary) }
    Color.clear.frame(height: 0).task {
      if shelf.user != nil && shelf.weeklyFollows == nil { await update() }
    }
  }

  private func button(_ title: String, action: @escaping () -> Void) -> some View {
    Button(title, action: action).buttonStyle(EditorialButtonStyle(fullWidth: false))
      .disabled(busy).accessibilityIdentifier("weekly-follow-toggle")
  }

  private func update(_ following: Bool? = nil) async {
    guard !busy else { return }
    busy = true
    issue = nil
    defer { busy = false }
    do {
      if let following { try await shelf.setWeeklyFollowing(work, following: following) }
      else { try await shelf.refreshWeeklyFollows() }
    } catch is CancellationError {
      return
    } catch {
      if !Task.isCancelled {
        issue = following == nil ? "追番列表没加载出来。" : "追番状态没改成功，再试一次？"
      }
    }
  }
}

struct ActivityGuessDetail: View {
  let guess: ActivityGuess
  let title: String
  @Environment(Shelf.self) private var shelf

  var body: some View {
    ActivityGuessContent(guess: guess, title: title)
      .id(shelf.readerGeneration)
      .navigationTitle("我的猜想").navigationBarTitleDisplayMode(.inline)
  }
}

private struct ActivityGuessContent: View {
  let guess: ActivityGuess
  let title: String
  @Environment(Shelf.self) private var shelf
  @Environment(\.dynamicTypeSize) private var textSize
  @State private var original: RoleplayPrediction?
  @State private var savedGuess: RoleplayGuess?
  @State private var target: RoleplayEpisode?
  @State private var result: RoleplayReveal?
  @State private var sourceFailed = false
  @State private var targetFailed = false
  @State private var revealFailed = false
  @State private var loading = true
  @State private var watched = false
  @State private var confirming = false
  @State private var visible = false
  @State private var refresh = 0

  private var sourcePath: String { "roleplay/\(guess.work)/\(guess.chapter)" }
  private var targetPath: String? {
    guard let chapter = guess.revealChapter, !chapter.isEmpty, chapter != guess.chapter else { return nil }
    return "roleplay/\(guess.work)/" + chapter
  }
  private var targetLabel: String? {
    (target?.episode ?? guess.revealEpisode).map { "第 \($0) 集" }
  }
  private var originalTitle: String? { original?.title ?? result?.title }
  private var note: String? { savedGuess?.note ?? result?.myNote }

  var body: some View {
    DetailScroll {
      VStack(alignment: .leading, spacing: 8) {
        Text(title).font(editorialTitle(.title3, size: 22, dynamicTypeSize: textSize))
        if let episode = guess.episode {
          Text("第 \(episode) 集 · 下集猜想").monospacedDigit()
            .font(.subheadline).foregroundStyle(editorialMuted)
        }
      }
      if let originalTitle {
        VStack(alignment: .leading, spacing: 10) {
          Text(originalTitle).font(.headline)
          if let note, !note.isEmpty {
            Text("你的理由").font(.subheadline.weight(.semibold)).foregroundStyle(editorialMuted)
            DialogueText(text: note)
          }
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
        .editorialCard(cornerRadius: 14)
      } else if !loading && !sourceFailed {
        Text("原来的猜想题目暂时无法回看。").foregroundStyle(editorialMuted)
      }
      if loading {
        ProgressView("正在加载猜想…")
      } else {
        reveal
        if sourceFailed || targetFailed {
          Text("猜想资料没加载完整。").foregroundStyle(editorialMuted)
          Button("重试") { refresh += 1 }.frame(minHeight: 44)
        }
      }
    }
    .accessibilityIdentifier("activity-guess-detail")
    .onAppear { visible = true }
    .onDisappear { visible = false }
    .task(id: refresh) { await load() }
  }

  @ViewBuilder private var reveal: some View {
    if let result {
      VStack(alignment: .leading, spacing: 10) {
        Text(revealLabel(result.outcome)).font(.headline)
        DialogueText(text: result.reason)
        episodeEvidence(result.evidence)
      }
      .padding(16).frame(maxWidth: .infinity, alignment: .leading)
      .editorialCard(cornerRadius: 14)
      .accessibilityIdentifier("activity-guess-result")
    } else if revealFailed {
      Text(watched ? "猜想结果没加载出来。" : "看完记录没能保存。").foregroundStyle(editorialMuted)
      Button("重试") { refresh += 1 }.frame(minHeight: 44)
        .disabled(confirming)
    } else if watched, target?.status == "aired" {
      Text("这道猜想在这集还没有结果。").foregroundStyle(editorialMuted)
    } else if let label = targetLabel {
      if target?.status == "aired" {
        Text("看完\(label)后可揭晓。").foregroundStyle(editorialMuted).monospacedDigit()
        Button("看完了，揭晓猜想") { confirm() }
          .buttonStyle(EditorialButtonStyle(prominent: true)).monospacedDigit()
          .disabled(confirming).accessibilityIdentifier("activity-guess-confirm")
      } else {
        Text("\(label)播出后可揭晓。").foregroundStyle(editorialMuted)
      }
    } else if !targetFailed {
      Text("揭晓的集数还没公布。").foregroundStyle(editorialMuted)
    }
    if confirming { ProgressView("正在查看结果…") }
  }

  private func read<Value: Decodable>(
    _ path: String, _ body: [String: Any]? = nil, history: Bool = false
  ) async throws -> Value {
    let owner = shelf.readerGeneration
    let query = history ? [URLQueryItem(name: "history", value: "1")] : []
    let data = try await shelf.call(path, body, query: query)
    try Task.checkCancellation()
    guard owner == shelf.readerGeneration, shelf.user != nil else { throw CancellationError() }
    return try JSONDecoder().decode(Value.self, from: data)
  }

  private func load() async {
    guard shelf.user != nil else { loading = false; return }
    loading = true
    sourceFailed = false
    targetFailed = false
    revealFailed = false
    watched = false
    result = nil
    target = nil
    defer { if !Task.isCancelled { loading = false } }
    await loadOriginal()
    guard !Task.isCancelled, let targetPath else { return }
    do {
      let status: RoleplayEpisode = try await read(targetPath + "/status")
      guard guess.revealEpisode == nil || status.episode == guess.revealEpisode else {
        targetFailed = true
        return
      }
      target = status
      if let chapter = guess.revealChapter,
         let scope = EpisodeWatchScope(work: guess.work, chapter: chapter, status: status) {
        watched = try await shelf.watchedEpisode(scope, status: status) != nil
        if watched { try await loadResult(targetPath) }
      }
    } catch AccountError.response(404, _, _) {
      target = nil
      watched = false
    } catch is CancellationError {
      return
    } catch {
      targetFailed = true
    }
  }

  private func loadOriginal() async {
    do {
      let source: RoleplayEpisode = try await read(sourcePath, history: true)
      guard let prediction = source.prediction(for: guess) else { return }
      let saved: EpisodeReaderProgress.GuessResponse = try await read(sourcePath + "/guess")
      guard let value = saved.guess, value.matches(revision: guess.revision, predictionIndex: guess.predictionIndex)
      else { return }
      original = prediction
      savedGuess = value
    } catch AccountError.response(let status, _, _) where (400..<500).contains(status) {
      return
    } catch is CancellationError {
      return
    } catch {
      sourceFailed = true
    }
  }

  private func loadResult(_ path: String) async throws {
    do {
      let response: EpisodeReaderProgress.RevealResponse = try await read(path + "/reveal")
      result = response.items.first { $0.matches(guess) }
    } catch AccountError.response(_, "watch_required", _) {
      result = nil
      watched = false
    } catch is CancellationError {
      throw CancellationError()
    } catch {
      revealFailed = true
    }
  }

  private func confirm() {
    guard shelf.user != nil, let targetPath, let target, let chapter = guess.revealChapter,
      let scope = EpisodeWatchScope(work: guess.work, chapter: chapter, status: target),
      !watched, !confirming else { return }
    confirming = true
    revealFailed = false
    Task {
      defer { confirming = false }
      do {
        _ = try await shelf.confirmEpisodeWatch(scope, whileCurrent: { visible && !watched })
        watched = true
        try await loadResult(targetPath)
      } catch is CancellationError {
        return
      } catch {
        revealFailed = true
      }
    }
  }
}

private struct EpisodeReaderProgress: View {
  struct GuessResponse: Decodable {
    let guess: RoleplayGuess?
    let closed: Bool?
  }
  struct RevealResponse: Decodable { let items: [RoleplayReveal] }

  let path: String
  let revision: Int64
  let editorial: RoleplayEpisode.Editorial
  @Environment(Shelf.self) private var shelf
  @Binding var canGuess: Bool
  @State private var guess: GuessResponse?
  @State private var selection: Int?
  @State private var note = ""
  @State private var revealed: [RoleplayReveal]?
  @State private var guessIssue: String?
  @State private var revealIssue = false
  @State private var saving = false
  @State private var guessReload = 0
  @State private var revealReload = 0

  var body: some View {
    let items = editorial.predictions ?? []
    if !items.isEmpty {
      Text("你猜下集会怎样？").font(.headline)
      guessForm(items)
    }
    if revealed?.isEmpty == false {
      Text("上集猜想已揭晓").font(.headline)
      revealList()
    } else if revealIssue { revealList() }
    let others = (editorial.followups ?? []).filter { entry in
      !(revealed ?? []).contains { $0.matches(entry) }
    }
    pastPredictions(others)
    Color.clear.frame(height: 0).task(id: guessReload) {
      if !items.isEmpty { await loadGuess() }
    }
    Color.clear.frame(height: 0).task(id: revealReload) { await loadReveal() }
  }

  @ViewBuilder private func guessForm(_ alternatives: [RoleplayPrediction]) -> some View {
    ForEach(Array(alternatives.enumerated()), id: \.offset) { index, item in
      VStack(alignment: .leading, spacing: 8) {
        if let guess, guess.closed != true {
          Button {
            selection = index
          } label: {
            Label(item.title, systemImage: selection == index ? "largecircle.fill.circle" : "circle")
              .font(.headline).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .foregroundStyle(selection == index ? sky : .primary)
          .accessibilityAddTraits(selection == index ? .isSelected : [])
          .accessibilityIdentifier("roleplay-guess-option-\(index)")
          .disabled(saving)
        } else {
          Text(item.title).font(.subheadline.bold())
        }
        if guess?.guess?.matches(revision: revision, predictionIndex: index) == true {
          Text("已记下你的猜想").font(.caption.bold()).foregroundStyle(sky)
          if guess?.closed == true, let saved = guess?.guess?.note, !saved.isEmpty {
            Text("你的备注 · " + saved)
          }
        }
      }
      .padding(12).frame(maxWidth: .infinity, alignment: .leading)
      .editorialCard(cornerRadius: 12)
    }
    if let guess {
      if guess.closed == true {
        Text("下集已经播出，猜想已截止。").foregroundStyle(.secondary)
      } else {
        TextField("留一句话（可选）", text: $note, axis: .vertical)
          .font(.body).lineLimit(1...3)
          .padding(.horizontal, 12).padding(.vertical, 8)
          .frame(minHeight: 44)
          .editorialCard(cornerRadius: 12)
          .accessibilityIdentifier("roleplay-guess-note")
          .disabled(saving)
        if note.unicodeScalars.count > 300 {
          Text("备注最多 300 字。").foregroundStyle(.secondary)
        }
        Button("保存猜想") {
          if let selection { Task { await saveGuess(selection) } }
        }
        .buttonStyle(EditorialButtonStyle(prominent: true))
        .disabled(selection == nil || note.unicodeScalars.count > 300 || saving)
        .accessibilityIdentifier("roleplay-guess-save")
      }
    } else if guessIssue == nil {
      ProgressView().accessibilityLabel("正在加载猜想")
    }
    if let guessIssue {
      Text(guessIssue).foregroundStyle(.secondary)
      if guess == nil {
        Button("重新加载猜想") { guessReload += 1 }.buttonStyle(.bordered)
      }
    }
  }

  @ViewBuilder private func revealList() -> some View {
    if let revealed {
      ForEach(Array(revealed.enumerated()), id: \.offset) { _, item in
        VStack(alignment: .leading, spacing: 5) {
          Text(revealLabel(item.outcome) + " · " + item.title).font(.subheadline.bold())
          if let note = item.myNote, !note.isEmpty { Text("你当时的理由 · " + note) }
          Text(item.reason)
          episodeEvidence(item.evidence)
        }
        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
        .editorialCard(cornerRadius: 12)
        .accessibilityIdentifier("roleplay-reveal-item")
      }
    } else if revealIssue {
      Text("暂时无法读取你的猜想。").foregroundStyle(.secondary)
      Button("重试查看结果") { revealReload += 1 }.buttonStyle(.bordered)
    } else {
      ProgressView().accessibilityLabel("正在查看猜想结果")
    }
  }

  private func apply(_ result: GuessResponse) {
    guess = result
    canGuess = result.closed != true && result.guess?.revision != revision
    if let saved = result.guess, saved.revision == revision,
       editorial.predictions?.indices.contains(saved.predictionIndex) == true {
      selection = saved.predictionIndex
      note = saved.note ?? ""
    } else {
      selection = nil
      note = ""
    }
  }

  private func loadGuess() async {
    guessIssue = nil
    do {
      let data = try await shelf.call(path + "/guess")
      try Task.checkCancellation()
      apply(try JSONDecoder().decode(GuessResponse.self, from: data))
    } catch {
      if !Task.isCancelled && !(error is CancellationError) { guessIssue = "暂时无法读取你的猜想。" }
    }
  }

  private func loadReveal() async {
    revealIssue = false
    do {
      let data = try await shelf.call(path + "/reveal")
      try Task.checkCancellation()
      revealed = try JSONDecoder().decode(RevealResponse.self, from: data).items
    } catch {
      if !Task.isCancelled && !(error is CancellationError) { revealIssue = true }
    }
  }

  private func saveGuess(_ index: Int) async {
    guard !saving, guess?.closed != true, note.unicodeScalars.count <= 300,
      editorial.predictions?.indices.contains(index) == true else { return }
    saving = true
    guessIssue = nil
    defer { saving = false }
    do {
      let body: [String: Any] = ["revision": revision, "predictionIndex": index, "note": note]
      let data = try await shelf.call(path + "/guess", body)
      try Task.checkCancellation()
      apply(try JSONDecoder().decode(GuessResponse.self, from: data))
    } catch AccountError.response(_, "guess_closed", _) {
      await loadGuess()
    } catch is CancellationError {
      return
    } catch {
      guessIssue = "暂时无法保存猜想，请重试。"
    }
  }
}
