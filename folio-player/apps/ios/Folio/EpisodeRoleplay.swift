import SwiftUI

struct RoleplayEpisode: Decodable {
  struct Scene: Decodable, Identifiable {
    let id, characterName, label, prompt: String
    let readerIdentity: String?
    var identityLabel: String { readerIdentity.map { "这次，你是 " + $0 } ?? "这次就做你自己" }
  }
  struct Previous: Decodable {
    let id, scene: String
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
            Text("「" + quote + "」").font(.subheadline).foregroundStyle(.secondary)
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

private struct RoleplaySession: Decodable, Identifiable {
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
}

struct EpisodeRoleplayEntry: View {
  let work, chapter: String
  var isolated = false
  var expectedRevision: Int64? = nil
  var onRecommendationChanged: @MainActor () -> Void = {}
  @Environment(Shelf.self) private var shelf

  var body: some View {
    ChatAccess { draft, session, signIn in
      EpisodeRoleplayPanel(work: work, chapter: chapter, isolated: isolated,
        expectedRevision: expectedRevision, onRecommendationChanged: onRecommendationChanged,
        signIn: signIn, draft: draft, session: session)
    }.id(shelf.chatLifetime)
  }
}

private struct EpisodeRoleplayPanel: View {
  let work, chapter: String
  let isolated: Bool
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
  @State private var trialNotice: TrialNotice?
  @State private var issue: String?
  @State private var loading = false
  @State private var unavailable = false
  @State private var statusIssue: String?
  @State private var busy = false
  @State private var reload = 0
  @State private var attempted: (operation: String, id: String)?

  private var path: String { "roleplay/\(work)/\(chapter)" }
  private var accountID: Int { shelf.readerGeneration }

  var body: some View {
    if isolated {
      ScrollViewReader { scroll in
        DetailScroll {
          content
          if chat != nil { Color.clear.frame(height: 1).id("roleplay-thread-end") }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
          if let chat, canReply(chat) {
            replyComposer(chat)
              .frame(maxWidth: 704)
              .padding(.horizontal, 12).padding(.vertical, 6)
              .frame(maxWidth: .infinity)
              .background(ink.ignoresSafeArea(edges: .bottom))
          }
        }
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: chat?.id) { _, id in
          if id != nil { scroll.scrollTo("roleplay-room-heading", anchor: .top) }
        }
        .onChange(of: chat?.state.turns.count) { previous, current in
          if previous != nil, current != nil { scroll.scrollTo("roleplay-thread-end", anchor: .bottom) }
        }
      }
    } else {
      content
    }
  }

  @ViewBuilder private var content: some View {
    if let episode {
      if let chat {
        dialogue(chat)
      } else {
        VStack(alignment: .leading, spacing: 12) {
          episodeHeading(episode)
          if episode.watched == true {
            if let notes = episode.editorial?.commentary, !notes.isEmpty { commentary(notes, episode: episode) }
            scenes(episode)
            if let editorial = episode.editorial {
              if let revision = episode.revision, shelf.user != nil {
                EpisodeReaderProgress(path: path, revision: revision, editorial: editorial).id(revision)
              } else {
                if let predictions = editorial.predictions, !predictions.isEmpty {
                  Text("你猜下集会怎样？").font(.headline)
                  showPredictions(predictions)
                }
                pastPredictions(editorial.followups ?? [])
              }
              if let notes = editorial.facts, !notes.isEmpty {
                Text("这集发生了什么").font(.headline)
                passages(notes)
              }
            }
          } else if let statusIssue {
            Text(statusIssue).font(.subheadline).foregroundStyle(.secondary)
            roleButton("重新加载本集") { reload += 1 }
          } else if episode.status == "aired" && !loading {
            Text("接下来会聊到本集剧情，没看完可以先留到下次。")
              .font(.subheadline).foregroundStyle(.secondary)
            roleButton("我看完了，选个角色聊", prominent: true) {
              loadEpisode(confirm: true)
            }.accessibilityIdentifier("roleplay-confirm")
          }
        }
      }
      if chat.map(canReply) != true {
        if let trialNotice { TrialPrompt(notice: trialNotice, signIn: $signIn) }
        if busy || loading { ProgressView().accessibilityLabel("请稍候") }
        if let issue { Text(issue).font(.footnote).foregroundStyle(coralDanger) }
      }
    } else if let statusIssue {
      Text(statusIssue).foregroundStyle(.secondary)
      roleButton("重新加载本集") { reload += 1 }
    } else if isolated {
      if unavailable {
        Text(expectedRevision == nil ? "这集角色场景暂未开放。" : "这集的陪聊内容有变动，请返回发现页刷新。")
          .accessibilityIdentifier("roleplay-unavailable")
      } else {
        ProgressView().accessibilityLabel("正在加载本集")
      }
    }
    Color.clear.frame(height: 0).task(id: "\(path)/\(shelf.accountReady)/\(reload)") {
      if shelf.accountReady { await loadStatus() }
    }
  }

  private func episodeHeading(_ episode: RoleplayEpisode) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("第 \(episode.episode) 集 · " + (episode.status == "aired" ? "已播出" : "待播出"))
        .font(.subheadline.weight(.medium)).foregroundStyle(sky)
      Text(episode.status == "aired" ? "看完这集，想跟谁聊？" : "这集播出后就能和角色聊了")
        .font(.system(.title2, design: .serif, weight: .semibold))
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("roleplay-episode-heading")
      if shelf.isGuest, episode.status == "aired" {
        Text(TrialPrompt.explanation).font(.footnote).foregroundStyle(.secondary)
      }
      EpisodeFollowButton(work: work, signIn: $signIn)
    }
    .padding(14).frame(maxWidth: .infinity, alignment: .leading)
    .editorialCard(cornerRadius: 16, glow: true)
  }

  @ViewBuilder private func commentary(_ items: [RoleplayEpisode.Note], episode: RoleplayEpisode) -> some View {
    Text("这集最让人在意的细节").font(.headline).accessibilityAddTraits(.isHeader)
    ForEach(Array(items.enumerated()), id: \.offset) { _, note in
      VStack(alignment: .leading, spacing: 9) {
        if let hook = note.hook {
          Text(hook).font(.system(.title3, design: .serif, weight: .semibold))
            .accessibilityIdentifier("roleplay-commentary-hook")
          if let setup = note.setup { Prose(text: setup) }
          episodeEvidence(note.setupEvidence ?? [])
          if let payoff = note.payoff { Prose(text: payoff) }
          episodeEvidence(note.payoffEvidence ?? note.evidence)
          if let question = note.question,
             let scene = episode.entries?.first(where: { $0.id == note.sceneId }) {
            roleButton(question) { start(scene, prompt: question) }
              .accessibilityIdentifier("roleplay-commentary-question-" + scene.id)
          }
        } else {
          Prose(text: note.text)
          episodeEvidence(note.evidence)
        }
      }
      .padding(12).frame(maxWidth: .infinity, alignment: .leading)
      .editorialCard(cornerRadius: 13)
    }
  }

  @ViewBuilder private func scenes(_ episode: RoleplayEpisode) -> some View {
    if !(episode.entries ?? []).isEmpty {
      Text("选一幕，和角色聊").font(.headline).accessibilityAddTraits(.isHeader)
      Text("角色的回答由 AI 演绎，原作片段可以随时回看。").font(.caption).foregroundStyle(.secondary)
    }
    ForEach(episode.entries ?? []) { scene in
      VStack(alignment: .leading, spacing: 0) {
        Button {
          start(scene, prompt: scene.prompt)
        } label: {
          EditorialRow(title: "找" + scene.characterName + "聊聊", icon: "bubble.left", detail: scene.label, tint: sakura)
        }
        .buttonStyle(.plain)
        .disabled(busy)
        .accessibilityIdentifier("roleplay-scene-" + scene.id)
        if let previous = episode.sessions?.first(where: { $0.scene == scene.id }) {
          EditorialDivider(leading: 14)
          Button {
            perform {
              chat = try await read(path + "/sessions/" + previous.id)
              draft = ""
            }
          } label: {
            EditorialRow(title: "接着上次聊", icon: "clock.arrow.circlepath")
          }
          .buttonStyle(.plain)
          .disabled(busy)
        }
      }
      .editorialCard(cornerRadius: 13)
    }
  }

  private func canReply(_ chat: RoleplaySession) -> Bool {
    !chat.revisionChanged && chat.state.mode == "acting"
  }

  private func dialogue(_ chat: RoleplaySession) -> some View {
    let name = chat.entry?.characterName ?? "旧场景"
    return VStack(alignment: .leading, spacing: 15) {
      VStack(alignment: .leading, spacing: 7) {
        Text(name + " · 第" + String(episode?.episode ?? 0) + "集").font(.headline)
          .accessibilityAddTraits(.isHeader)
        if let entry = chat.entry {
          Text(entry.identityLabel).font(.subheadline).foregroundStyle(sky)
        }
        let actions = textSize.isAccessibilitySize
          ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
          : AnyLayout(HStackLayout(alignment: .center, spacing: 8))
        DisclosureGroup("场景与关注") {
          actions {
          roleButton("换一幕聊聊", fullWidth: false) { loadEpisode() }
          EpisodeFollowButton(work: work, signIn: $signIn)
          }
        }.font(.subheadline).tint(sky)
      }
      .id("roleplay-room-heading")
      if let opening = chat.opening { characterLine(opening, name: name) }
      ForEach(chat.state.turns) { turn in
        if let text = turn.text { ConversationReaderLine(text: text) }
        if let answer = turn.answer { characterLine(answer, name: name) }
      }
      dialogueTools(chat, name: name)
      if !isolated, canReply(chat) { replyComposer(chat) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func characterLine(_ line: String, name: String) -> some View {
    let people = catalog?.items.first { $0.slug == work }?.characters?.filter { $0.title == name } ?? []
    return VStack(alignment: .leading, spacing: 9) {
      ConversationSpeaker(character: name, portrait: people.count == 1 ? people.first?.image : nil)
      Text(ConversationCopy.prose(line)).font(.body).lineSpacing(4)
        .foregroundStyle(starlight).textSelection(.enabled)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder private func dialogueTools(_ chat: RoleplaySession, name: String) -> some View {
    if chat.revisionChanged {
      Text("这一幕更新了，重新选一幕聊吧。").font(.subheadline).foregroundStyle(.secondary)
    } else {
      switch chat.state.mode {
      case "acting":
        let actions = textSize.isAccessibilitySize
          ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
          : AnyLayout(HStackLayout(alignment: .center, spacing: 6))
        actions {
          roleButton("回看这一幕", fullWidth: false) { send("verify") }
          roleButton("看看下集线索", fullWidth: false) { send("predict") }
        }
      case "checking":
        Text("刚才那句是角色演绎。").font(.subheadline).foregroundStyle(.secondary)
        if let anchors = chat.evidence, !anchors.isEmpty {
          episodeEvidence(anchors)
        } else {
          Text("这一幕还没找到能回看的片段。").font(.subheadline)
        }
        roleButton("继续和" + name + "聊", fullWidth: false) { send("resume") }
      case "analysis":
        if let entries = chat.predictions, !entries.isEmpty { showPredictions(entries) }
        else { Text("还没找到关于下集的线索。").font(.subheadline) }
        roleButton("继续和" + name + "聊", fullWidth: false) { send("resume") }
      default:
        Text("这段对话已结束，点「换一幕聊聊」可以重新开始。").font(.subheadline).foregroundStyle(.secondary)
      }
      if chat.state.mode != "ended" {
        Button("先聊到这") { send("exit") }
          .font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
          .frame(minHeight: 44).buttonStyle(.plain).disabled(busy)
      }
    }
  }

  private func replyComposer(_ chat: RoleplaySession) -> some View {
    ConversationComposerFrame(focused: composerFocused) {
      if let issue { Text(issue).font(.footnote).foregroundStyle(coralDanger) }
      if let trialNotice { TrialPrompt(notice: trialNotice, signIn: $signIn) }
      if draft.unicodeScalars.count > 1500 {
        Text("一次最多发 1500 字，请分开说。").font(.footnote).foregroundStyle(coralDanger)
      }
        if !chat.state.turns.contains(where: { $0.text != nil }), let prompt = chat.entry?.prompt, draft.isEmpty {
          roleButton("用推荐开场白", fullWidth: false) { draft = prompt }
        }
      let actions = textSize.isAccessibilitySize
        ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 6))
        : AnyLayout(HStackLayout(alignment: .center, spacing: 8))
      actions {
      TextField(chat.entry.map { "想对" + $0.characterName + "说什么？" } ?? "想对角色说什么？", text: $draft, axis: .vertical)
        .font(.body).lineLimit(1...3)
        .padding(.horizontal, 3).padding(.vertical, 6)
        .frame(minHeight: 34)
        .focused($composerFocused)
        .accessibilityIdentifier("roleplay-question")
        if busy {
          ProgressView().controlSize(.small).accessibilityLabel("请稍候")
        }
        Button {
          let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
          send("speak", text, recommended: chat.entry?.prompt == text)
        } label: {
          Label("发送", systemImage: "arrow.up")
        }
        .buttonStyle(ConversationSendStyle())
        .disabled(busy || trialNotice?.requiresLogin == true || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draft.unicodeScalars.count > 1500)
      }
      .frame(maxWidth: .infinity, alignment: .trailing)
    }
  }

  private func roleButton(_ title: String, prominent: Bool = false, fullWidth: Bool = true, action: @escaping () -> Void) -> some View {
    Button(title, action: action)
      .buttonStyle(EditorialButtonStyle(prominent: prominent, fullWidth: fullWidth))
      .disabled(busy)
  }

  @ViewBuilder private func showPredictions(_ items: [RoleplayPrediction]) -> some View {
    ForEach(Array(items.enumerated()), id: \.offset) { _, item in
      VStack(alignment: .leading, spacing: 9) {
        Text(item.title).font(.headline)
        predictionDetails(item)
      }
      .padding(12).frame(maxWidth: .infinity, alignment: .leading)
      .editorialCard(cornerRadius: 12)
    }
  }

  @ViewBuilder private func passages(_ items: [RoleplayEpisode.Note]) -> some View {
    ForEach(Array(items.enumerated()), id: \.offset) { _, note in
      Prose(text: note.text)
      episodeEvidence(note.evidence)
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
    loading = true
    unavailable = false
    statusIssue = nil
    defer { if !Task.isCancelled { loading = false } }
    do {
      let status: RoleplayEpisode = try await read(path + "/status")
      guard acceptRecommendation(status) else { return }
      episode = status
      if status.status == "aired" && shelf.hasChatIdentity {
        let current: RoleplayEpisode = try await read(path)
        guard acceptRecommendation(current, requireRevision: current.watched == true) else { return }
        episode = current
        if let session, current.sessions?.contains(where: { $0.id == session }) == true {
          chat = try await read(path + "/sessions/" + session)
        }
      }
    } catch is CancellationError {
      return
    } catch AccountError.response(404, _, _) {
      if !Task.isCancelled { markUnavailable() }
    } catch {
      guard !Task.isCancelled else { return }
      statusIssue = "这一集的陪聊内容没加载出来。"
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

  private func start(_ scene: RoleplayEpisode.Scene, prompt: String) {
    perform {
      let body = ["id": requestID("scene/" + scene.id), "scene": scene.id,
                  "readerIdentity": scene.readerIdentity ?? ""]
      chat = try await read(path + "/sessions", body)
      draft = prompt
    }
  }

  private func loadEpisode(confirm: Bool = false) {
    perform {
      let current: RoleplayEpisode = if confirm { try await read(path + "/confirm", ["watched": true]) }
      else { try await read(path) }
      guard acceptRecommendation(current, requireRevision: confirm || current.watched == true) else { return }
      episode = current
      chat = nil
      draft = ""
    }
  }

  private func send(_ action: String, _ text: String = "", recommended: Bool = false) {
    guard let chat else { return }
    perform {
      let body: [String: Any] = [
        "id": requestID(chat.id + "/" + action + "/" + String(recommended) + "/" + text),
        "action": action, "text": text, "recommended": recommended, "locale": "zh-CN",
      ]
      self.chat = try await read(path + "/sessions/" + chat.id, body)
      if action == "speak" { draft = "" }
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
        if reader == accountID { trialNotice = TrialNotice(error) }
      } catch AccountError.response(_, "turn_in_progress", _) {
        if reader == accountID { issue = "上一句还没回，等一下再发吧。" }
      } catch AccountError.response(404, _, _), AccountError.response(_, "revision_changed", _) {
        if reader == accountID {
          if expectedRevision != nil && chat == nil { markUnavailable() }
          else { issue = "这一幕更新了，重新选一幕聊吧。" }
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
    Text("我上集猜对了吗？").font(.headline)
    revealList()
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
      if revealed.isEmpty {
        Text("这集还没有你猜过的内容。").foregroundStyle(.secondary)
      }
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
