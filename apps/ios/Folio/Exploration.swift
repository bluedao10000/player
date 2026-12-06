import SwiftUI

struct ExplorationContext: Hashable {
  let work, title, edition: String
  var chapter = ""
  var scene = ""
  var location = ""
  var person: String?
  var session: String?

  func inSession(_ id: String?) -> Self {
    var context = self
    context.session = id
    return context
  }

  var path: String { "exploration/" + work }
  var position: [String: String] { ["chapter": chapter, "scene": scene, "contextKind": scene.isEmpty ? (chapter.isEmpty ? "work" : "chapter") : "scene"] }
}

private struct ExplorationCard: Decodable, Identifiable {
  let id, kind, title, text, href, source: String
  let assertionType: String?

  func destination(in work: String, session: String) -> Page? {
    guard href.hasPrefix("/"), !href.hasPrefix("//"),
      let url = URLComponents(string: href),
      url.host == nil, url.scheme == nil, url.query == nil
    else { return nil }
    let parts = url.path.split(separator: "/").map(String.init)
    guard parts.allSatisfy({
      $0.range(of: #"^[a-z0-9]+(-[a-z0-9]+)*$"#, options: .regularExpression) != nil
    }) else { return nil }
    if parts.count == 2 {
      switch parts[0] {
      case "work": return .world(parts[1], parts[1] == work ? session : nil)
      case "story": return .chapter(work, parts[1], url.fragment, session)
      case "character": return .person(work, parts[1], session)
      default: return nil
      }
    }
    guard parts.count == 4, parts[0] == "work" else { return nil }
    let selected = parts[1] == work ? session : nil
    return switch parts[2] {
    case "chapter": .chapter(parts[1], parts[3], url.fragment, selected)
    case "scene": .scene(parts[1], parts[3], selected)
    case "character": .person(parts[1], parts[3], selected)
    default: nil
    }
  }

  var label: String {
    switch kind {
    case "character", "person": "角色"
    case "relation": "关系"
    case "scene": "场景"
    case "chapter": "章节"
    case "work": "版本"
    case "evidence": "片段"
    case "assertion" where assertionType == "interpretation": "延伸理解"
    case "assertion" where assertionType == "fact": "剧情片段"
    default: "相关内容"
    }
  }
}

private struct ExplorationTurn: Decodable, Identifiable {
  enum Status: String, Decodable { case running, completed, interrupted, failed }
  let id, question, answer, chapter, scene: String
  let status: Status
  let cards: [ExplorationCard]?
  let contextKind: String?

  var statusLabel: String? {
    switch status {
    case .running: "正在翻剧情…"
    case .completed: nil
    case .interrupted: "已停止"
    case .failed: "这次没能发出去"
    }
  }
}

private struct ExplorationHistory: Decodable {
  let sessionId, chapter, scene: String
  let contextKind: String?
  let turns: [ExplorationTurn]
}

private struct ExplorationSessions: Decodable {
  struct Item: Decodable, Identifiable {
    let id, title: String
  }
  let sessions: [Item]
}

private struct ExplorationQuestion {
  let id = UUID().uuidString.lowercased()
  let question, chapter, scene: String
  var contextKind: String? = nil

  var body: [String: String] {
    ["id": id, "question": question, "chapter": chapter, "scene": scene,
      "contextKind": contextKind ?? (scene.isEmpty ? (chapter.isEmpty ? "work" : "chapter") : "scene")]
  }
}

struct ExplorationEntry: View {
  let context: ExplorationContext

  var body: some View {
    NavigationLink(value: Page.exploration(context)) {
      Label("聊这部", systemImage: "bubble.left.and.bubble.right")
    }
    .buttonStyle(EditorialButtonStyle(prominent: true))
    .accessibilityIdentifier("exploration-entry")
  }
}

struct ExplorationDetail<Reading: View>: View {
  let context: ExplorationContext
  @ViewBuilder let reading: (String?) -> Reading
  @Environment(Shelf.self) private var shelf
  @Environment(\.scenePhase) private var phase

  var body: some View {
    if let reader = shelf.user, shelf.token != nil {
      ExplorationConversation(context: context, phase: phase, reading: reading)
        .id(reader.id)
    } else {
      DetailScroll { reading(context.session) }
    }
  }
}

struct ExplorationScreen: View {
  let context: ExplorationContext
  @Environment(Shelf.self) private var shelf
  @Environment(\.scenePhase) private var phase

  var body: some View {
    Group {
      if let reader = shelf.user, shelf.token != nil {
        ExplorationConversation<EmptyView>(context: context, phase: phase, reading: nil)
          .id(reader.id)
      } else {
        DetailScroll {
          if shelf.token == nil {
            Text("登录后开始聊").font(.headline)
              .accessibilityIdentifier("exploration-login")
          }
          if !context.location.isEmpty { Text(context.location).foregroundStyle(sky) }
          ReaderAccountPanel()
        }
      }
    }
    .navigationTitle("聊聊《" + context.title + "》")
    .navigationBarTitleDisplayMode(.inline)
  }
}

private struct ExplorationConversation<Reading: View>: View {
  let context: ExplorationContext
  let phase: ScenePhase
  let reading: ((String?) -> Reading)?
  @Environment(Shelf.self) private var shelf
  @State private var history: ExplorationHistory?
  @State private var selected: String?
  @State private var sessions: [ExplorationSessions.Item] = []
  @State private var showSessions = false
  @State private var listIssue: String?
  @State private var createId: String?
  @State private var attempt: ExplorationQuestion?
  @State private var draft = ""
  @FocusState private var composerFocused: Bool
  @State private var issue: String?
  @State private var busy = false
  @State private var positionSaved = false
  @State private var refresh = 0
  @State private var revealHistory = 0

  private var running: ExplorationTurn? { history?.turns.first { $0.status == .running } }

  var body: some View {
    ScrollViewReader { scroll in
      DetailScroll {
        if reading == nil || revealHistory > 0 {
          historyContent.id("exploration-history")
        }
        reading?(history?.sessionId ?? selected ?? context.session)
      }
      .onChange(of: revealHistory) {
        scroll.scrollTo("exploration-history", anchor: .top)
      }
    }
    .safeAreaInset(edge: .bottom) { composer }
    .scrollDismissesKeyboard(.interactively)
    .task(id: "\(phase)-\(busy)-\(refresh)-\(selected ?? "")") {
      guard phase == .active, !busy else { return }
      await restore()
    }
  }

  private var historyContent: some View {
    VStack(alignment: .leading, spacing: 18) {
      if !context.edition.isEmpty || !context.location.isEmpty {
        Text([context.edition, context.location].filter { !$0.isEmpty }.joined(separator: " · "))
          .foregroundStyle(sky)
      }
      DisclosureGroup("我的对话", isExpanded: $showSessions) {
        Button(createId == nil ? "新对话" : "重试") { createSession() }
          .disabled(busy || attempt != nil)
          .buttonStyle(.bordered)
        ForEach(sessions) { item in
          Button {
            if item.id != history?.sessionId { select(item.id) }
          } label: {
            Label(item.title,
              systemImage: item.id == history?.sessionId ? "checkmark.circle.fill" : "bubble")
          }
          .disabled(busy || attempt != nil)
          .buttonStyle(.bordered)
        }
        if let listIssue {
          Text(listIssue).font(.footnote)
          Button("刷新") { Task { await listSessions() } }
        }
      }
      .task(id: showSessions) {
        if showSessions { await listSessions() }
      }
      if context.chapter.isEmpty, context.person == nil, let history, !history.chapter.isEmpty {
        NavigationLink(value: history.scene.isEmpty
          ? Page.chapter(context.work, history.chapter, nil, history.sessionId)
          : Page.scene(context.work, history.scene, history.sessionId)) {
          Label("接着读", systemImage: "arrow.turn.up.right")
        }
        .buttonStyle(.bordered)
        .tint(sky)
      }
      if history == nil && issue == nil { ProgressView("正在加载对话…") }
      if history?.turns.isEmpty == true { Text("想聊哪段剧情，或者哪个角色？") }
      ForEach(Array((history?.turns ?? []).reversed())) { turn in
        VStack(alignment: .leading, spacing: 10) {
          Text(turn.question).font(.headline)
          if !turn.answer.isEmpty {
            Prose(text: turn.answer).accessibilityIdentifier(
              turn.id == history?.turns.last?.id ? "exploration-latest-answer" : "exploration-answer")
          }
          if let status = turn.statusLabel {
            Text(status).font(.footnote).foregroundStyle(turn.status == .running ? sky : coralDanger)
          }
          if (turn.status == .interrupted || turn.status == .failed) && running == nil && attempt == nil {
            Button("再问一次") {
              send(ExplorationQuestion(question: turn.question, chapter: turn.chapter, scene: turn.scene, contextKind: turn.contextKind))
            }
            .buttonStyle(.bordered)
            .disabled(busy)
          }
          ForEach(turn.cards ?? []) { card in
            VStack(alignment: .leading, spacing: 4) {
              Text(card.label).font(.caption).foregroundStyle(sky)
              if let history, let destination = card.destination(in: context.work, session: history.sessionId) {
                NavigationLink(value: destination) {
                  Label(card.title, systemImage: "arrow.up.right").font(.headline)
                }
                .buttonStyle(.bordered)
                .tint(sky)
                .accessibilityIdentifier("exploration-card-" + card.kind)
              } else {
                Text(card.title).font(.headline)
              }
              if !card.text.isEmpty { Text(card.text) }
              if !card.source.isEmpty { Text(card.source).font(.caption).foregroundStyle(sky) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .editorialCard(cornerRadius: 12)
          }
        }
        Divider()
      }
    }
  }

  private var composer: some View {
    VStack(alignment: .leading, spacing: 8) {
      if let issue {
        HStack {
          Text(issue).font(.footnote)
          if attempt == nil { Button("重试") { refresh += 1 } }
        }
      }
      HStack(alignment: .bottom) {
        TextField(context.person.map { "关于\($0)的问题" } ??
          (context.scene.isEmpty ? "关于这部作品的问题" : "关于这幕的问题"), text: $draft, axis: .vertical)
          .padding(.horizontal, 12).padding(.vertical, 8)
          .background(surfaceElevated, in: .rect(cornerRadius: 10))
          .overlay {
            RoundedRectangle(cornerRadius: 10)
              .strokeBorder(composerFocused ? sakura.opacity(0.32) : hairline, lineWidth: 1)
              .allowsHitTesting(false)
          }
          .focused($composerFocused)
          .lineLimit(1...4)
          .disabled(busy || attempt != nil)
          .accessibilityIdentifier("exploration-question")
        if let running {
          Button("停止") { perform("/interrupt", ["id": running.id]) }
            .disabled(busy)
        } else if let attempt {
          Button(busy ? "正在发送…" : "重新发送") { send(attempt) }.disabled(busy)
          if !busy {
            Button("继续编辑") { self.attempt = nil }
          }
        } else {
          Button("发送") { ask() }
            .disabled(busy || history == nil || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
      }
      .buttonStyle(EditorialButtonStyle(prominent: true, fullWidth: false))
    }
    .padding(12)
    .frame(maxWidth: .infinity)
    .background(surface.ignoresSafeArea(edges: .bottom))
  }

  private func ask() {
    guard let history, !busy, running == nil, attempt == nil else { return }
    let question = String(draft.trimmingCharacters(in: .whitespacesAndNewlines).prefix(600))
    guard !question.isEmpty else { return }
    composerFocused = false
    if reading != nil { revealHistory += 1 }
    send(ExplorationQuestion(
      question: context.person.map { "关于\($0)：\(question)" } ?? question,
      chapter: context.chapter.isEmpty ? history.chapter : context.chapter,
      scene: context.chapter.isEmpty ? history.scene : context.scene,
      contextKind: context.chapter.isEmpty ? history.contextKind : nil
    ))
  }

  private func restore() async {
    repeat {
      do {
        let savePosition = !positionSaved && !context.chapter.isEmpty
        let data = try await shelf.call(context.path + (savePosition ? "/position" : ""),
          savePosition ? context.position : nil,
          explorationSession: history?.sessionId ?? selected ?? context.session)
        try Task.checkCancellation()
        let value = try JSONDecoder().decode(ExplorationHistory.self, from: data)
        let runningID = running?.id
        history = value
        positionSaved = true
        if let attempt, value.turns.contains(where: { $0.id == attempt.id }) {
          self.attempt = nil
          draft = ""
        }
        if attempt == nil { issue = nil }
        if let runningID, value.turns.contains(where: { $0.id == runningID && $0.status == .completed }) {
          try? await shelf.refreshMembership()
        }
        guard value.turns.contains(where: { $0.status == .running }) else { return }
        try await Task.sleep(for: .seconds(1.5))
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled else { return }
        issue = error.localizedDescription
        do { try await Task.sleep(for: .seconds(5)) } catch { return }
      }
    } while !Task.isCancelled
  }

  private func listSessions() async {
    do {
      let data = try await shelf.call(context.path + "/sessions")
      sessions = try JSONDecoder().decode(ExplorationSessions.self, from: data).sessions
      listIssue = nil
    } catch {
      if !(error is CancellationError) { listIssue = error.localizedDescription }
    }
  }

  private func select(_ id: String, history newHistory: ExplorationHistory? = nil) {
    selected = id
    history = newHistory
    positionSaved = newHistory != nil
    attempt = nil
    draft = ""
    issue = nil
    createId = nil
  }

  private func createSession() {
    guard !busy else { return }
    busy = true
    listIssue = nil
    let id = createId ?? UUID().uuidString.lowercased()
    createId = id
    let chapter = context.chapter.isEmpty ? history?.chapter ?? "" : context.chapter
    let scene = context.chapter.isEmpty ? history?.scene ?? "" : context.scene
    Task {
      defer { busy = false }
      do {
        let data = try await shelf.call(context.path + "/sessions",
          ["id": id, "chapter": chapter, "scene": scene])
        let value = try JSONDecoder().decode(ExplorationHistory.self, from: data)
        select(value.sessionId, history: value)
        await listSessions()
      } catch {
        if !(error is CancellationError) { listIssue = error.localizedDescription }
      }
    }
  }

  private func send(_ question: ExplorationQuestion) {
    guard !busy else { return }
    attempt = question
    perform("", question.body)
  }

  private func perform(_ suffix: String, _ body: [String: String]) {
    guard !busy else { return }
    busy = true
    issue = nil
    Task {
      defer { busy = false }
      do {
        let data = try await shelf.call(context.path + suffix, body,
          explorationSession: history?.sessionId ?? selected ?? context.session)
        history = try JSONDecoder().decode(ExplorationHistory.self, from: data)
        if suffix.isEmpty {
          attempt = nil
          draft = ""
        }
      } catch {
        if !(error is CancellationError) { issue = error.localizedDescription }
      }
    }
  }
}
