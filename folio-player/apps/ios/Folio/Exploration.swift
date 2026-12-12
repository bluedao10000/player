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

private func explorationDestination(_ href: String, in work: String, session: String) -> Page? {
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

private struct ExplorationCard: Decodable, Identifiable {
  let id, kind, title, text, href, source: String
  let assertionType: String?

  func destination(in work: String, session: String) -> Page? {
    explorationDestination(href, in: work, session: session)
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

private struct ExplorationMedia: Decodable, Identifiable {
  enum Kind: String, Decodable { case person, relation, scene }
  struct Art: Decodable {
    let assetId, image, sourceKind, credit: String

    var label: String {
      switch sourceKind {
      case "ai_guide": "AI 导读插画"
      case "official_art": "官方立绘"
      case "official_still": "官方剧照"
      default: "编辑素材"
      }
    }
  }
  struct Person: Decodable, Identifiable {
    let slug, name, href: String
    let art: Art
    var id: String { slug }
  }

  let id: String
  let kind: Kind
  let afterParagraph: Int
  let sourceHref: String
  let person: Person?
  let people: [Person]?
  let phase, line, quote: String?
  let art: Art?

  var displayable: Bool {
    guard afterParagraph > 0 else { return false }
    switch kind {
    case .person: return person != nil && line?.isEmpty == false
    case .relation:
      return people?.count == 2 && people?[0].slug != people?[1].slug && phase?.isEmpty == false && line?.isEmpty == false
    case .scene: return quote?.isEmpty == false
    }
  }
}

private struct ExplorationMediaItem: Decodable {
  let value: ExplorationMedia?
  init(from decoder: Decoder) { value = try? ExplorationMedia(from: decoder) }
}

private struct ExplorationTurn: Decodable, Identifiable {
  enum Status: String, Decodable { case running, completed, interrupted, failed }
  let id, question, answer, chapter, scene: String
  let status: Status
  let cards: [ExplorationCard]?
  let contextKind: String?
  let media: [ExplorationMedia]

  private enum CodingKeys: String, CodingKey {
    case id, question, answer, chapter, scene, status, cards, contextKind, media
  }

  init(from decoder: Decoder) throws {
    let box = try decoder.container(keyedBy: CodingKeys.self)
    id = try box.decode(String.self, forKey: .id)
    question = try box.decode(String.self, forKey: .question)
    answer = try box.decode(String.self, forKey: .answer)
    chapter = try box.decode(String.self, forKey: .chapter)
    scene = try box.decode(String.self, forKey: .scene)
    status = try box.decode(Status.self, forKey: .status)
    cards = try box.decodeIfPresent([ExplorationCard].self, forKey: .cards)
    contextKind = try box.decodeIfPresent(String.self, forKey: .contextKind)
    let items = (try? box.decodeIfPresent([ExplorationMediaItem].self, forKey: .media)) ?? []
    media = items.compactMap(\.value).filter(\.displayable)
  }

  var paragraphs: [String] {
    var groups: [[String]] = []
    var lines: [String] = []
    for line in answer.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n") {
      if line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        if !lines.isEmpty { groups.append(lines); lines = [] }
      } else {
        lines.append(line)
      }
    }
    if !lines.isEmpty { groups.append(lines) }
    return groups.map { $0.joined(separator: "\n") }
  }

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

struct ConversationReaderLine: View {
  let text: String
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      Text("你").font(.caption.weight(.semibold)).foregroundStyle(sky)
      Text(text).font(.body).foregroundStyle(starlight).textSelection(.enabled)
    }
    .padding(.horizontal, 14).padding(.vertical, 10)
    .background(surfaceElevated, in: .rect(cornerRadius: 14))
    .overlay {
      RoundedRectangle(cornerRadius: 14).strokeBorder(hairline, lineWidth: 1)
        .allowsHitTesting(false)
    }
    .padding(.leading, textSize.isAccessibilitySize ? 0 : 26)
    .frame(maxWidth: .infinity, alignment: .trailing)
  }
}

struct ConversationComposerFrame<Content: View>: View {
  let focused: Bool
  @ViewBuilder let content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: 8) { content }
      .padding(.horizontal, 12).padding(.vertical, 9)
      .background(surface, in: .rect(cornerRadius: 16))
      .overlay {
        RoundedRectangle(cornerRadius: 16)
          .strokeBorder(focused ? sky.opacity(0.65) : hairline, lineWidth: 1)
          .allowsHitTesting(false)
      }
  }
}

private struct ExplorationSettingCard: View {
  let item: ExplorationMedia
  let work, session: String
  @Environment(\.dynamicTypeSize) private var textSize

  private func artwork(_ art: ExplorationMedia.Art, width: CGFloat) -> some View {
    VStack(spacing: 3) {
      if let url = LibraryAPI.companionImage(art.image) {
        AsyncImage(url: url) { image in
          image.resizable().scaledToFit()
        } placeholder: {
          Color.secondary.opacity(0.12)
        }
        .frame(width: width, height: width)
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .accessibilityLabel(art.label)
      }
      Text(art.label).font(.caption2).foregroundStyle(.secondary)
    }
  }

  @ViewBuilder private func person(_ p: ExplorationMedia.Person) -> some View {
    if let page = explorationDestination(p.href, in: work, session: session) {
      NavigationLink(value: page) {
        VStack(spacing: 3) {
          artwork(p.art, width: 52)
          Text(p.name).font(.caption.weight(.semibold))
        }
      }.buttonStyle(.plain)
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      switch item.kind {
      case .person:
        if let identity = item.person, let line = item.line {
          let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 12))
          layout {
            person(identity)
            Text(line).font(.subheadline)
          }
        }
      case .relation:
        if let people = item.people, people.count == 2 {
          let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 10))
          layout {
            person(people[0])
            Text(item.phase ?? "").font(.caption.weight(.semibold)).foregroundStyle(sky)
            person(people[1])
          }
          if let line = item.line { Text(line).font(.subheadline) }
        }
      case .scene:
        let layout = textSize.isAccessibilitySize
          ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
          : AnyLayout(HStackLayout(alignment: .center, spacing: 10))
        layout {
          if let art = item.art { artwork(art, width: 68) }
          if let quote = item.quote { Text(quote).font(.subheadline) }
        }
      }
      if let page = explorationDestination(item.sourceHref, in: work, session: session) {
        NavigationLink(value: page) {
          Label("回到这一段", systemImage: "arrow.up.right")
            .font(.subheadline).foregroundStyle(sky)
            .frame(minHeight: 44)
        }
        .buttonStyle(.plain)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(12)
    .editorialCard(cornerRadius: 12)
    .accessibilityIdentifier("exploration-media-" + item.kind.rawValue)
  }
}

struct ExplorationEntry: View {
  let context: ExplorationContext

  var body: some View {
    NavigationLink(value: Page.exploration(context)) {
      Label("聊这部", systemImage: "bubble.left.and.bubble.right")
    }
    .buttonStyle(EditorialButtonStyle(prominent: true, fullWidth: false))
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
          VStack(alignment: .leading, spacing: 8) {
            if !context.location.isEmpty {
              Text(context.location).font(.subheadline).foregroundStyle(sky)
            }
            if shelf.token == nil {
              Text("登录后开始聊")
                .font(.system(.title2, design: .serif, weight: .semibold))
                .accessibilityIdentifier("exploration-login")
            }
          }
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
  @Environment(\.dynamicTypeSize) private var textSize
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
    .safeAreaInset(edge: .bottom, spacing: 0) { composer }
    .scrollDismissesKeyboard(.interactively)
    .task(id: "\(phase)-\(busy)-\(refresh)-\(selected ?? "")") {
      guard phase == .active, !busy else { return }
      await restore()
    }
  }

  private var historyContent: some View {
    LazyVStack(alignment: .leading, spacing: 19) {
      VStack(alignment: .leading, spacing: 10) {
        if !context.edition.isEmpty || !context.location.isEmpty {
          Text([context.edition, context.location].filter { !$0.isEmpty }.joined(separator: " · "))
            .font(.subheadline).foregroundStyle(sky)
        }
        DisclosureGroup(isExpanded: $showSessions) {
          VStack(alignment: .leading, spacing: 4) {
            Button(createId == nil ? "新对话" : "重试") { createSession() }
              .disabled(busy || attempt != nil)
              .buttonStyle(EditorialButtonStyle(fullWidth: false))
            ForEach(sessions) { item in
              Button {
                if item.id != history?.sessionId { select(item.id) }
              } label: {
                Label(item.title,
                  systemImage: item.id == history?.sessionId ? "checkmark.circle.fill" : "bubble")
                  .frame(minHeight: 44, alignment: .leading)
              }
              .disabled(busy || attempt != nil)
              .buttonStyle(.plain)
            }
            if let listIssue {
              Text(listIssue).font(.footnote)
              Button("刷新") { Task { await listSessions() } }
                .buttonStyle(EditorialButtonStyle(fullWidth: false))
            }
          }.padding(.top, 8)
        } label: {
          Label("我的对话", systemImage: "text.bubble").font(.subheadline.weight(.semibold))
            .frame(minHeight: 36, alignment: .leading)
        }
        .tint(sky)
        .task(id: showSessions) {
          if showSessions { await listSessions() }
        }
        if context.chapter.isEmpty, context.person == nil, let history, !history.chapter.isEmpty {
          NavigationLink(value: history.scene.isEmpty
            ? Page.chapter(context.work, history.chapter, nil, history.sessionId)
            : Page.scene(context.work, history.scene, history.sessionId)) {
            Label("接着读", systemImage: "arrow.turn.up.right")
          }
          .buttonStyle(EditorialButtonStyle(fullWidth: false))
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if history == nil && issue == nil { ProgressView("正在加载对话…") }
      if history?.turns.isEmpty == true {
        Text("想聊哪段剧情，或者哪个角色？")
          .font(.system(.title2, design: .serif, weight: .semibold))
          .foregroundStyle(starlight)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(16).editorialCard(cornerRadius: 16, glow: true)
      }
      ForEach(Array((history?.turns ?? []).reversed())) { turn in
        EditorialDivider()
        turnContent(turn)
      }
    }
  }

  private func turnContent(_ turn: ExplorationTurn) -> some View {
    VStack(alignment: .leading, spacing: 13) {
      ConversationReaderLine(text: turn.question)
      if !turn.answer.isEmpty {
        let answerID = turn.id == history?.turns.last?.id ? "exploration-latest-answer" : "exploration-answer"
        Text("剧情陪聊").font(.caption.weight(.semibold)).foregroundStyle(sakura)
        if turn.media.isEmpty {
          Prose(text: turn.answer).accessibilityIdentifier(answerID)
        } else if let history {
          VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(turn.paragraphs.enumerated()), id: \.offset) { index, paragraph in
              Prose(text: paragraph)
              ForEach(turn.media.filter { $0.afterParagraph == index + 1 }) { item in
                ExplorationSettingCard(item: item, work: context.work, session: history.sessionId)
              }
            }
          }
          .accessibilityIdentifier(answerID)
        }
      }
      if let status = turn.statusLabel {
        Label(status, systemImage: turn.status == .running ? "ellipsis.bubble" : "info.circle")
          .font(.footnote).foregroundStyle(turn.status == .running ? sky : coralDanger)
      }
      if (turn.status == .interrupted || turn.status == .failed) && running == nil && attempt == nil {
        Button("再问一次") {
          send(ExplorationQuestion(question: turn.question, chapter: turn.chapter, scene: turn.scene, contextKind: turn.contextKind))
        }
        .buttonStyle(EditorialButtonStyle(fullWidth: false))
        .disabled(busy)
      }
      if let cards = turn.cards, !cards.isEmpty {
        VStack(alignment: .leading, spacing: 10) {
          Label("出处与延伸", systemImage: "books.vertical")
            .font(.footnote.weight(.semibold)).foregroundStyle(sky)
          ForEach(cards) { card in sourceCard(card) }
        }
        .padding(.top, 4)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func sourceCard(_ card: ExplorationCard) -> some View {
    VStack(alignment: .leading, spacing: 5) {
      Text(card.label).font(.caption).foregroundStyle(sky)
      if let history, let destination = card.destination(in: context.work, session: history.sessionId) {
        NavigationLink(value: destination) {
          HStack(alignment: .firstTextBaseline) {
            Text(card.title).font(.subheadline.weight(.semibold))
            Spacer(minLength: 4)
            Image(systemName: "arrow.up.right")
              .font(.caption.weight(.semibold)).foregroundStyle(sky).accessibilityHidden(true)
          }
          .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("exploration-card-" + card.kind)
      } else {
        Text(card.title).font(.subheadline.weight(.semibold))
      }
      if !card.text.isEmpty { Text(card.text).font(.subheadline).foregroundStyle(starlight) }
      if !card.source.isEmpty { Text(card.source).font(.caption).foregroundStyle(.secondary) }
    }
    .padding(.horizontal, 12).padding(.vertical, 9)
    .frame(maxWidth: .infinity, alignment: .leading)
    .editorialCard(cornerRadius: 12)
  }

  private var composer: some View {
    ConversationComposerFrame(focused: composerFocused) {
      if let issue {
        VStack(alignment: .leading, spacing: 2) {
          Text(issue).font(.footnote).foregroundStyle(coralDanger)
          if attempt == nil {
            Button("重试") { refresh += 1 }
              .buttonStyle(EditorialButtonStyle(fullWidth: false))
          }
        }
      }
      TextField(context.person.map { "想问\($0)什么？" } ??
        (context.scene.isEmpty ? "想聊哪段剧情？" : "想问这幕里的什么？"), text: $draft, axis: .vertical)
        .font(.body)
        .padding(.horizontal, 3).padding(.vertical, 6)
        .frame(minHeight: 34)
        .focused($composerFocused)
        .lineLimit(1...3)
        .disabled(busy || attempt != nil)
        .accessibilityIdentifier("exploration-question")
      let controls = textSize.isAccessibilitySize
        ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 6))
        : AnyLayout(HStackLayout(alignment: .center, spacing: 8))
      controls {
        if let running {
          Button("停止") { perform("/interrupt", ["id": running.id]) }
            .buttonStyle(EditorialButtonStyle(fullWidth: false))
            .disabled(busy)
        } else if let attempt {
          if !busy {
            Button("继续编辑") { self.attempt = nil }
              .buttonStyle(EditorialButtonStyle(fullWidth: false))
          }
          Button(busy ? "正在发送…" : "重新发送") { send(attempt) }
            .buttonStyle(EditorialButtonStyle(prominent: true, fullWidth: false))
            .disabled(busy)
        } else {
          Button {
            ask()
          } label: {
            Label("发送", systemImage: "arrow.up").labelStyle(.titleAndIcon)
          }
          .buttonStyle(EditorialButtonStyle(prominent: true, fullWidth: false))
          .disabled(busy || history == nil || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
      }
      .frame(maxWidth: .infinity, alignment: .trailing)
    }
    .frame(maxWidth: 704)
    .padding(.horizontal, 12).padding(.vertical, 6)
    .frame(maxWidth: .infinity)
    .background(ink.ignoresSafeArea(edges: .bottom))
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
