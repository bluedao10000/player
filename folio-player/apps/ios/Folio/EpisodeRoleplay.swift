import SwiftUI

struct RoleplayEpisode: Decodable {
  struct Scene: Decodable, Identifiable {
    let id, characterName, label, prompt: String
    let readerIdentity, character: String?
    var identityLabel: String { readerIdentity.map { "这次，你是 " + $0 } ?? "这次就做你自己" }
  }
  struct Previous: Decodable {
    let id, scene: String
    let resumable: Bool?
  }
  struct Note: Decodable {
    let text: String
    let evidence: [RoleplayEvidence]
    let kind, hook, setup, payoff, question, sceneId: String?
    let setupEvidence, payoffEvidence: [RoleplayEvidence]?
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
    let commentary, facts: [Note]?
    let followups: [Followup]?
  }

  let episode: Int
  let status: String
  let watched: Bool?
  let revision: Int64?
  let entries: [Scene]?
  let sessions: [Previous]?
  let editorial: Editorial?

  func matchesLatestRecommendation(revision expected: Int64, requireRevision: Bool = true) -> Bool {
    status == "aired" && (revision == expected || (!requireRevision && revision == nil))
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
  let title, support, counterpoint, watch: String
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
private func predictionDetails(_ item: RoleplayPrediction) -> some View {
  VStack(alignment: .leading, spacing: 8) {
    predictionDetail("为什么这么猜", text: item.support)
    predictionDetail("另一种可能", text: item.counterpoint)
    predictionDetail("下集可以留意", text: item.watch)
  }
}

@MainActor
private func predictionDetail(_ title: String, text: String) -> some View {
  VStack(alignment: .leading, spacing: 3) {
    Text(title).font(.footnote.weight(.semibold)).foregroundStyle(sky)
    Text(text).font(.subheadline)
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
        if let item = item.prediction { predictionDetails(item) }
      }
      .padding(12).frame(maxWidth: .infinity, alignment: .leading).editorialCard(cornerRadius: 12)
    }
  }
}

struct RoleplaySession: Decodable, Identifiable {
  struct Turn: Decodable, Identifiable {
    let id: String
    let text, answer: String?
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
  var exchanges: [Turn] { state.turns.filter { $0.text != nil || $0.answer != nil } }
  var needsResume: Bool { ["analysis", "checking"].contains(state.mode) }
}

struct EpisodeRoleplayEntry: View {
  let work, chapter, title: String
  var expectedRevision: Int64? = nil
  var onRecommendationChanged: @MainActor () -> Void = {}
  @State private var activeScene = ""
  @Environment(Shelf.self) private var shelf

  var body: some View {
    ChatAccess(draftKey: "roleplay/\(work)/\(chapter)/\(activeScene)") { draft, session, signIn in
      EpisodeRoleplayPanel(work: work, chapter: chapter, title: title,
        expectedRevision: expectedRevision, onRecommendationChanged: onRecommendationChanged,
        signIn: signIn, draft: draft, session: session, activeScene: $activeScene)
    }.id(shelf.chatLifetime)
  }
}

private struct RoleplayLine: View {
  let name, line, messageID: String
  let animate: Bool
  let source: () -> Void
  @Binding var feedback: String?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var appeared = false
  var body: some View {
    let shape = UnevenRoundedRectangle(topLeadingRadius: 5, bottomLeadingRadius: 18,
      bottomTrailingRadius: 18, topTrailingRadius: 18)
    let value = ConversationCopy.prose(line)
    DialogueWidth(fraction: 0.84) {
      VStack(alignment: .leading, spacing: 8) {
        ForEach(Array(value.components(separatedBy: "\n\n").enumerated()), id: \.offset) { _, text in
          DialogueText(text: text)
        }
      }
      .padding(.horizontal, 14).padding(.vertical, 10)
      .background(surface, in: shape).overlay(shape.strokeBorder(hairline, lineWidth: 0.5))
    }
    .accessibilityElement(children: .combine).accessibilityLabel(name + "，" + value)
    .contextMenu { ConversationOptions(text: value, messageID: messageID, character: true, source: source, feedback: $feedback) }
    .opacity(animate && !appeared ? 0 : 1)
    .offset(y: animate && !reduceMotion && !appeared ? 4 : 0)
    .onAppear {
      guard animate && !appeared else { return }
      withAnimation(.easeOut(duration: 0.24)) { appeared = true }
      UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }
  }
}

private struct EpisodeRoleplayPanel: View {
  let work, chapter, title: String
  let expectedRevision: Int64?
  let onRecommendationChanged: @MainActor () -> Void
  @Binding var signIn: Bool
  @Environment(Shelf.self) private var shelf
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.readerCatalog) private var catalog
  @FocusState private var composerFocused: Bool
  @State private var episode: RoleplayEpisode?
  @State private var chat: RoleplaySession?
  @Binding var draft: String
  @Binding var session: String?
  @Binding var activeScene: String
  @State private var trialNotice: TrialNotice?
  @State private var issue: String?
  @State private var loading = false
  @State private var unavailable = false
  @State private var statusIssue: String?
  @State private var busy = false
  @State private var reload = 0
  @State private var attempted: (operation: String, id: String)?
  @State private var pending: (id: String, text: String)?
  @State private var sent = 0
  @State private var arrivingID: String?
  @State private var aside: Aside?
  @State private var feedback: String?
  @State private var canGuess = false
  @State private var hasReveal = false
  @State private var choosing = false
  @State private var corrected = false
  @State private var resumeID: String?

  enum Aside: String, Identifiable {
    case source = "回看这一幕", predictions = "下集线索与猜想"
    var id: Self { self }
  }

  private var path: String { "roleplay/\(work)/\(chapter)" }
  private var accountID: Int { shelf.readerGeneration }
  private var catalogWork: Work? { catalog?.items.first { $0.slug == work } }
  private var episodeLabel: String { episode.map { "第 \($0.episode) 集" } ?? "" }
  private var paused: Bool { chat?.needsResume == true }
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
          .toolbar {
            ToolbarItem(placement: .principal) {
              ConversationTitle(title: title, scope: episodeLabel, name: scene.characterName, portrait: portrait(scene))
            }
            ToolbarItem(placement: .topBarTrailing) { menu(episode, chat) }
          }
      } else {
        DetailScroll {
          if let episode {
            entrance(episode)
          } else if unavailable {
            Text(expectedRevision == nil ? "这集暂时没有可聊的场景。" : "这集更新了，请返回发现页刷新。")
              .accessibilityIdentifier("roleplay-unavailable")
          }
          if let trialNotice { TrialPrompt(notice: trialNotice, signIn: $signIn) }
          if busy || loading { ProgressView("正在打开对话…") }
          if let message = statusIssue ?? issue {
            Text(message).foregroundStyle(editorialMuted)
            Button("重试") { reload += 1 }.frame(minHeight: 44)
          }
        }
      }
    }
    .task(id: "\(path)/\(reload)") { await loadStatus() }
    .task(id: episode?.watched == true ? episode?.revision : nil) { await loadProgress() }
    .sheet(item: $aside, onDismiss: {
      if paused { send("resume") }
    }) { item in
      EditorialSheet(title: item.rawValue) {
        if item == .source { references }
        else { predictionPanel }
      }
      .presentationDetents([.medium, .large])
    }
  }

  @ViewBuilder private func entrance(_ episode: RoleplayEpisode) -> some View {
    if episode.watched == true {
      if corrected { Text("这一幕更新了，重新选一幕聊吧。").foregroundStyle(editorialMuted) }
      if hasReveal {
        Button("上集猜想已揭晓") { aside = .predictions }.frame(minHeight: 44)
      }
      if !busy && !loading {
        Text(episodeLabel + " · 选一幕聊聊").font(.headline).monospacedDigit()
          .accessibilityIdentifier("roleplay-episode-heading")
        ForEach(episode.entries ?? []) { scene in
          Button {
            perform { try await open(scene, episode) }
          } label: {
            HStack(spacing: 12) {
              Artwork(path: portrait(scene), monogram: scene.characterName)
                .frame(width: 44, height: 44).clipShape(Circle())
              VStack(alignment: .leading, spacing: 4) {
                Text(scene.characterName).font(.headline)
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
        if episode.entries?.isEmpty != false { priorLink(episode) }
      }
    } else if !loading && statusIssue == nil {
      VStack(alignment: .leading, spacing: 14) {
        Text(episode.status == "aired" ? "看完\(episodeLabel)了吗？" : episodeLabel + "还没播出")
          .font(editorialTitle(.title3, size: 20, dynamicTypeSize: textSize))
          .monospacedDigit().accessibilityIdentifier("roleplay-episode-heading")
        if episode.status == "aired" {
          Text("和角色聊会涉及本集剧情。").font(.subheadline).foregroundStyle(editorialMuted)
          Button("我看完\(episodeLabel)了") {
            perform {
              let current: RoleplayEpisode = try await read(path + "/confirm", ["watched": true])
              try await enter(current)
            }
          }.buttonStyle(EditorialButtonStyle(prominent: true))
            .monospacedDigit().accessibilityIdentifier("roleplay-confirm")
        }
        priorLink(episode)
      }.disabled(busy).padding(18).editorialCard(cornerRadius: 18)
    }
  }

  private func priorLink(_ episode: RoleplayEpisode) -> some View {
    NavigationLink("先聊之前的剧情", value: Page.exploration(.init(work: work, title: title, edition: "",
      chapter: chapter, recommendedEpisode: episode.episode, earlierOnly: true)))
      .frame(maxWidth: .infinity, minHeight: 44)
  }

  private func menu(_ episode: RoleplayEpisode, _ room: RoleplaySession) -> some View {
    Menu {
      Button("回看这一幕", systemImage: "book") { aside = .source }
      if showPredictions { Button("下集线索与猜想", systemImage: "sparkles") { aside = .predictions } }
      if (episode.entries?.count ?? 0) > 1 {
        Button("换一幕", systemImage: "rectangle.stack") {
          choosing = true; composerFocused = false; reload += 1
        }.disabled(busy || pending != nil)
      }
      EpisodeFollowButton(work: work, signIn: $signIn)
      NavigationLink("回到章节", value: Page.chapter(work, chapter))
      if room.state.mode != "ended" {
        Button("结束演绎", systemImage: "stop.circle") { send("exit") }.disabled(busy || pending != nil)
      }
    } label: { Image(systemName: "ellipsis.circle").frame(width: 44, height: 44) }
      .accessibilityLabel("对话选项")
  }

  private func stage(_ scene: RoleplayEpisode.Scene) -> some View {
    let image = catalogWork?.chapters?.first { $0.slug == chapter }?.image
    return VStack(alignment: .leading, spacing: 8) {
      if LibraryAPI.image(image) != nil {
        Artwork(path: image).frame(height: 88)
          .overlay(LinearGradient(colors: [ink.opacity(0.18), ink], startPoint: .top, endPoint: .bottom))
          .clipShape(.rect(cornerRadius: 12))
      }
      Text(scene.label).font(editorialTitle(.headline, size: 16, dynamicTypeSize: textSize))
        .accessibilityIdentifier("roleplay-episode-heading")
      if scene.readerIdentity != nil {
        Text(scene.identityLabel).font(.caption.weight(.medium)).foregroundStyle(sky)
          .padding(.horizontal, 9).padding(.vertical, 5).background(surfaceElevated, in: Capsule())
      } else {
        Text(scene.identityLabel).font(.caption).foregroundStyle(editorialMuted)
      }
      if hasSource {
        Button { aside = .source } label: {
          Label("原作出处", systemImage: "book").font(.footnote).foregroundStyle(sky).frame(minHeight: 44)
        }
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }

  private func dialogue(_ episode: RoleplayEpisode, _ room: RoleplaySession, _ scene: RoleplayEpisode.Scene) -> some View {
    let turns = room.exchanges
    let ended = room.state.mode == "ended"
    return ConversationThread(latest: pending?.id ?? turns.last?.id, sent: sent) {
      stage(scene)
      if let opening = room.opening {
        RoleplayLine(name: scene.characterName, line: opening, messageID: room.id, animate: false,
          source: { aside = .source }, feedback: $feedback)
      }
      ForEach(turns) { turn in
        VStack(alignment: .leading, spacing: 14) {
          if let text = turn.text { ConversationReaderLine(text: text) }
          if let answer = turn.answer {
            RoleplayLine(name: scene.characterName, line: answer, messageID: turn.id, animate: arrivingID == turn.id,
                         source: { aside = .source }, feedback: $feedback)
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
          Button("押个猜想，下周看结果 →") { aside = .predictions }
            .font(.subheadline.weight(.medium)).frame(minHeight: 44)
            .accessibilityIdentifier("roleplay-prediction-invite")
        }
      }
      if ended {
        Text("这段演绎已结束。").font(.footnote).foregroundStyle(editorialMuted)
        Button("重新开始") { reload += 1 }.frame(minHeight: 44).disabled(busy)
      }
    } composer: {
      if let issue, pending == nil {
        Text(issue).font(.footnote).foregroundStyle(coralDanger)
      }
      if !ended {
        if let trialNotice { TrialPrompt(notice: trialNotice, signIn: $signIn) }
        if let feedback { Text("已在本机标记 · " + feedback).font(.footnote).foregroundStyle(editorialMuted) }
        if turns.isEmpty && pending == nil && draft.isEmpty && !composerFocused && trialNotice == nil {
          let prompt = scene.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
          let questions = !prompt.isEmpty && prompt.count <= 14 ? [prompt] : ["你在担心什么？", "我能帮上忙吗？"]
          ConversationChips(questions: questions) { send("speak", $0) } edit: {
            draft = $0; composerFocused = true
          }.disabled(busy || loading)
        }
        ConversationComposer(draft: $draft,
          placeholder: turns.isEmpty ? "想对\(scene.characterName)说什么？" : "接着\(scene.characterName)的话聊…",
          identifier: "roleplay-question", limit: 1500,
          blocked: busy || loading || pending != nil || trialNotice?.requiresLogin == true,
          awaitingReceipt: pending != nil,
          send: { send("speak", draft.trimmingCharacters(in: .whitespacesAndNewlines)) },
          focused: $composerFocused)
      }
    }.id(room.id)
  }

  private var notes: [RoleplayEpisode.Note] {
    (episode?.editorial?.commentary ?? []).filter { $0.sceneId == chat?.entry?.id }
  }
  private var hasSource: Bool {
    chat?.evidence?.isEmpty == false || !notes.isEmpty || episode?.editorial?.facts?.isEmpty == false
  }

  @ViewBuilder private var references: some View {
    Text("角色回答由 AI 演绎，原作节选见下方出处。").font(.footnote).foregroundStyle(editorialMuted)
    if let evidence = chat?.evidence { episodeEvidence(evidence) }
    if !notes.isEmpty {
      Text("剧情解读").font(.headline)
      ForEach(Array(notes.enumerated()), id: \.offset) { _, note in
        if let hook = note.hook { Text(hook).font(.headline) }
        if let setup = note.setup { DialogueText(text: setup) }
        episodeEvidence(note.setupEvidence ?? [])
        DialogueText(text: note.payoff ?? note.text)
        episodeEvidence(note.payoffEvidence ?? note.evidence)
      }
    }
    if let facts = episode?.editorial?.facts, !facts.isEmpty {
      Text("剧情事实").font(.headline)
      ForEach(Array(facts.enumerated()), id: \.offset) { _, note in
        DialogueText(text: note.text)
        episodeEvidence(note.evidence)
      }
    }
    if !hasSource { Text("这一幕没有附带原作节选。").foregroundStyle(editorialMuted) }
  }

  @ViewBuilder private var predictionPanel: some View {
    if let editorial = episode?.editorial, let revision = episode?.revision, !shelf.isGuest {
      EpisodeReaderProgress(path: path, revision: revision, editorial: editorial, canGuess: $canGuess)
        .id(revision)
    } else {
      ForEach(predictions) { item in
        Text(item.title).font(.headline)
        predictionDetails(item)
      }
      pastPredictions(episode?.editorial?.followups ?? [])
      if shelf.isGuest && !predictions.isEmpty {
        Button("登录后保存猜想") { aside = nil; signIn = true }.frame(minHeight: 44)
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
      if let response: EpisodeReaderProgress.RevealResponse = try? await read(path + "/reveal") {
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
    let data: Data
    if endpoint == path + "/status" {
      data = try await shelf.call(endpoint)
    } else {
      data = try await shelf.chatCall(endpoint, body, start: endpoint == path + "/confirm")
    }
    try Task.checkCancellation()
    return try JSONDecoder().decode(Value.self, from: data)
  }

  private func loadStatus() async {
    guard !busy else { return }
    loading = true
    unavailable = false
    statusIssue = nil
    issue = nil
    defer { if !Task.isCancelled { loading = false } }
    do {
      let status: RoleplayEpisode = try await read(path + "/status")
      guard acceptRecommendation(status) else { return }
      episode = status
      if status.status == "aired" && shelf.hasChatIdentity {
        let current: RoleplayEpisode = try await read(path)
        try await enter(current)
      }
    } catch AccountError.response(404, _, _) {
      if !Task.isCancelled { markUnavailable() }
    } catch {
      if !Task.isCancelled { statusIssue = "这一集的陪聊内容没加载出来。" }
    }
  }

  private func enter(_ current: RoleplayEpisode) async throws {
    guard acceptRecommendation(current, requireRevision: current.watched == true) else { return }
    episode = current
    chat = nil
    guard current.watched == true, let entries = current.entries, !choosing else { return }
    if entries.count == 1, let scene = entries.first {
      try await open(scene, current)
    } else if let session, let prior = current.sessions?.first(where: { $0.id == session }),
              let scene = entries.first(where: { $0.id == prior.scene }) {
      try await open(scene, current)
    }
  }

  private func acceptRecommendation(_ current: RoleplayEpisode, requireRevision: Bool = true) -> Bool {
    guard let expectedRevision else { return true }
    guard current.matchesLatestRecommendation(revision: expectedRevision, requireRevision: requireRevision) else {
      markUnavailable()
      return false
    }
    return true
  }

  private func markUnavailable() {
    episode = nil
    chat = nil
    unavailable = true
    if expectedRevision != nil { onRecommendationChanged() }
  }

  private func open(_ scene: RoleplayEpisode.Scene, _ current: RoleplayEpisode) async throws {
    // Older servers omit the flag. Verify the current mode in either case.
    for prior in current.sessions ?? [] where prior.scene == scene.id && prior.resumable != false {
      let room: RoleplaySession = try await read(path + "/sessions/" + prior.id)
      guard !room.revisionChanged, room.state.mode != "ended" else { continue }
      install(room)
      return
    }
    let body = ["id": requestID("scene/" + scene.id), "scene": scene.id,
                "readerIdentity": scene.readerIdentity ?? ""]
    let room: RoleplaySession = try await read(path + "/sessions", body)
    attempted = nil
    install(room)
  }

  private func install(_ room: RoleplaySession) {
    chat = room
    activeScene = room.entry?.id ?? activeScene
    session = room.id
    feedback = nil
    choosing = false
    corrected = room.revisionChanged
    pending = nil
    resumeID = nil
    if room.needsResume { aside = room.state.mode == "checking" ? .source : .predictions }
  }

  private func send(_ action: String, _ text: String = "", retryID: String? = nil) {
    guard let chat, !busy, !chat.revisionChanged, chat.state.mode != "ended" else { return }
    if action == "speak" {
      guard !text.isEmpty, text.unicodeScalars.count <= 1500, trialNotice?.requiresLogin != true,
            pending == nil || retryID != nil else { return }
      let id = retryID ?? UUID().uuidString.lowercased()
      pending = (id, text)
      sent += 1
      draft = ""
      composerFocused = false
      feedback = nil
    }
    perform {
      let target = path + "/sessions/" + chat.id
      if chat.needsResume {
        let id = resumeID ?? UUID().uuidString.lowercased()
        resumeID = id
        let resumed: RoleplaySession = try await read(target, ["id": id, "action": "resume", "locale": "zh-CN"])
        self.chat = resumed
        resumeID = nil
        if action == "resume" { return }
      }
      let id = pending?.id ?? requestID(chat.id + "/" + action)
      let body: [String: Any] = [
        "id": id, "action": action, "text": text,
        "recommended": action == "speak" && chat.entry?.prompt == text, "locale": "zh-CN",
      ]
      let next: RoleplaySession = try await read(target, body)
      arrivingID = pending?.id
      install(next)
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
          session = chat?.id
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
      } catch AccountError.response(404, _, _), AccountError.response(_, "revision_changed", _) {
        if reader == accountID {
          if let pending { draft = pending.text; self.pending = nil }
          attempted = nil
          corrected = true
          choosing = true
          chat = nil
          busy = false
          reload += 1
        }
      } catch AccountError.response(let status, let code, let message)
        where [401, 402, 429].contains(status) || code == "watch_required" {
        if reader == accountID { issue = message }
      } catch AccountError.message(let message) {
        if reader == accountID { issue = message }
      } catch {
        if reader == accountID { issue = "刚才没发出去，再试一次？" }
      }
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
        predictionDetails(item)
        if guess?.guess?.matches(revision: revision, predictionIndex: index) == true {
          Text("已记下你的猜想").font(.caption.bold()).foregroundStyle(sky)
          if guess?.closed == true, let saved = guess?.guess?.note, !saved.isEmpty {
            Text("你的理由 · " + saved)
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
        TextField("为什么这样猜？（可选）", text: $note, axis: .vertical)
          .font(.body).lineLimit(1...3)
          .padding(.horizontal, 12).padding(.vertical, 8)
          .frame(minHeight: 44)
          .editorialCard(cornerRadius: 12)
          .accessibilityIdentifier("roleplay-guess-note")
          .disabled(saving)
        if note.unicodeScalars.count > 300 {
          Text("理由最多 300 字。").foregroundStyle(.secondary)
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
