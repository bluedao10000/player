import SwiftUI

struct ExplorationContext: Hashable {
  let work, title, edition: String
  var chapter = ""
  var scene = ""
  var location = ""
  var person: String?
  var session: String?
  var initialPrompt: String?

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

enum ConversationCopy {
  // Old histories can contain a delimiter inside a sentence, even mid-stream.
  // Only server-checked followUps may become tappable suggestions.
  static func prose(_ raw: String) -> String {
    var text = raw
    if let marker = text.range(of: "[[FOLLOWUPS]]", options: .caseInsensitive) {
      text = String(text[..<marker.lowerBound])
    } else if let tail = text.range(of: "[[", options: .backwards),
              "[[FOLLOWUPS]]".hasPrefix(text[tail.lowerBound...].uppercased()) {
      text = String(text[..<tail.lowerBound])
    }
    return text.replacingOccurrences(of: #"〔c[0-9]+(?:[\s,，、;；]+c[0-9]+)*〕"#,
      with: "", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
  }
}

struct ExplorationCard: Decodable, Identifiable {
  let id, kind, title, text, href, source: String
  let assertionType: String?

  func destination(in work: String, session: String) -> Page? {
    explorationDestination(href, in: work, session: session)
  }

  func displayTitle(in work: Work?) -> String {
    let value = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let parts = URLComponents(string: href)?.path.split(separator: "/").map(String.init) ?? []
    let slug = parts.last ?? ""
    if kind == "evidence", let work,
       parts == ["story", slug] || parts == ["work", work.slug, "chapter", slug],
       let chapter = work.chapters?.first(where: { $0.slug == slug }),
       !chapter.title.isEmpty, chapter.title != slug {
      return chapter.title
    }
    if value.isEmpty || value == slug ||
      (kind == "evidence" && value.range(of: #"^[a-z0-9]+(-[a-z0-9]+)*$"#, options: .regularExpression) != nil) {
      return "回看这一段"
    }
    return value
  }

  var label: String {
    switch kind {
    case "character", "person": "角色"
    case "relation": "关系"
    case "scene": "场景"
    case "chapter": "章节"
    case "work": "相关作品"
    case "evidence": "片段"
    case "assertion" where assertionType == "interpretation": "剧情解读"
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

struct ExplorationTurn: Decodable, Identifiable {
  enum Status: String, Decodable { case running, completed, interrupted, failed }
  let id, question, answer, chapter, scene: String
  let status: Status
  let cards: [ExplorationCard]
  let followUps: [String]
  let contextKind: String?
  fileprivate let media: [ExplorationMedia]

  private enum CodingKeys: String, CodingKey {
    case id, question, answer, chapter, scene, status, cards, contextKind, media, followUps
  }

  init(from decoder: Decoder) throws {
    let box = try decoder.container(keyedBy: CodingKeys.self)
    id = try box.decode(String.self, forKey: .id)
    question = try box.decode(String.self, forKey: .question)
    answer = ConversationCopy.prose(try box.decode(String.self, forKey: .answer))
    chapter = try box.decode(String.self, forKey: .chapter)
    scene = try box.decode(String.self, forKey: .scene)
    status = try box.decode(Status.self, forKey: .status)
    let references = try box.decodeIfPresent([ExplorationCard].self, forKey: .cards) ?? []
    var ids = Set<String>(), links = Set<String>()
    cards = references.filter { card in
      ids.insert(card.id).inserted && (card.href.isEmpty || links.insert(card.href).inserted)
    }
    let suggestions = (try? box.decode([String].self, forKey: .followUps)) ?? []
    var seen = Set([question])
    followUps = Array(suggestions.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty && $0.count <= 160 && !$0.contains("[[") && !$0.contains("〔") && seen.insert($0).inserted }
      .prefix(2))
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
    case .running: "正在回看剧情…"
    case .completed: nil
    case .interrupted: "已停止"
    case .failed: "这次没能收到回答"
    }
  }
}

enum ExplorationRestore {
  // Recover links only while loading. A sent question stays tied to its original
  // session, including after a lost response. Never retry it in another chat.
  @MainActor
  static func load(session: String?, savingPosition: Bool, pendingQuestion: Bool,
    request: (String?) async throws -> Data
  ) async throws -> Data {
    do {
      return try await request(session)
    } catch AccountError.response(404, let code, let message) {
      let oldServer = code == nil && !savingPosition
      guard !pendingQuestion, (session != nil && code == "session_unavailable") || oldServer else {
        throw AccountError.response(status: 404, code: code, message: message)
      }
      try Task.checkCancellation()
      return try await request(nil)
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
    Text(text).font(.body).lineSpacing(3).foregroundStyle(starlight).textSelection(.enabled)
      .padding(.horizontal, 16).padding(.vertical, 11)
      .background(sky.opacity(0.16), in: .rect(topLeadingRadius: 18, bottomLeadingRadius: 18, bottomTrailingRadius: 5, topTrailingRadius: 18))
      .padding(.leading, textSize.isAccessibilitySize ? 0 : 36)
      .frame(maxWidth: .infinity, alignment: .trailing)
      .accessibilityLabel("你，" + text)
  }
}

struct ConversationSpeaker: View {
  var character: String?
  var portrait: String?
  var body: some View {
    HStack(spacing: 8) {
      if let portrait {
        Artwork(path: portrait).frame(width: 30, height: 30).clipShape(Circle())
          .accessibilityHidden(true)
      } else {
        Image("FolioPlane").resizable().scaledToFit().frame(width: 20, height: 20).accessibilityHidden(true)
      }
      if let character {
        Text(character).font(.subheadline.weight(.semibold)).foregroundStyle(starlight)
        Text("角色演绎").font(.caption).foregroundStyle(sakura)
      } else {
        Text("Folio 时光").font(.footnote.weight(.medium)).foregroundStyle(.secondary)
      }
    }.accessibilityElement(children: .combine)
  }
}

struct ConversationComposerFrame<Content: View>: View {
  let focused: Bool
  @ViewBuilder let content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: 4) { content }
      .padding(.leading, 14).padding(.trailing, 6).padding(.vertical, 5)
      .background(surface, in: .rect(cornerRadius: 24))
      .overlay {
        RoundedRectangle(cornerRadius: 24)
          .strokeBorder(focused ? sky : hairline, lineWidth: 1)
          .allowsHitTesting(false)
      }
  }
}

struct ConversationSendStyle: ButtonStyle {
  @Environment(\.isEnabled) private var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.labelStyle(.iconOnly).font(.body.bold()).frame(width: 44, height: 44)
      .foregroundStyle(enabled ? ink : starlight.opacity(0.52))
      .background(enabled ? sakura : surfaceElevated, in: Circle())
      .opacity(configuration.isPressed ? 0.7 : 1)
  }
}

private struct ExplorationSettingCard: View {
  let item: ExplorationMedia
  let work, session: String
  @Environment(\.dynamicTypeSize) private var textSize

  private func artwork(_ art: ExplorationMedia.Art, width: CGFloat) -> some View {
    VStack(spacing: 3) {
      if let url = LibraryAPI.companionImage(art.image) {
        ReaderArtworkImage(url: url) { phase in
          switch phase {
          case .success(let image): image.resizable().scaledToFit()
          case .empty: ProgressView().controlSize(.small)
          default: Image("FolioPlane").resizable().scaledToFit().padding(8)
          }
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

  private var label: String {
    if let person = context.person { return "聊聊" + person }
    if !context.scene.isEmpty { return "聊聊这一幕" }
    return context.chapter.isEmpty ? "聊聊这部作品" : "聊聊这一章"
  }

  var body: some View {
    NavigationLink(value: Page.exploration(context)) {
      Label(label, systemImage: "bubble.left.and.bubble.right")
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
    if shelf.user != nil, shelf.token != nil {
      ChatAccess { draft, session, signIn in
        ExplorationConversation(context: context, phase: phase, reading: reading,
          draft: draft, session: session, signIn: signIn)
      }.id(shelf.readerGeneration)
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
    ChatAccess { draft, session, signIn in
      ExplorationConversation<EmptyView>(context: context, phase: phase, reading: nil,
        draft: draft, session: session, signIn: signIn)
    }
    .id(shelf.chatLifetime)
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
  @Environment(\.readerCatalog) private var catalog
  private var work: Work? { catalog?.items.first { $0.slug == context.work } }
  @State private var history: ExplorationHistory?
  @Binding var draft: String
  @Binding var session: String?
  @Binding var signIn: Bool
  @State private var trialNotice: TrialNotice?
  @State private var sessions: [ExplorationSessions.Item] = []
  @State private var showSessions = false
  @State private var listIssue: String?
  @State private var createId: String?
  @State private var attempt: ExplorationQuestion?
  @FocusState private var composerFocused: Bool
  @State private var issue: String?
  @State private var busy = false
  @State private var positionSaved = false
  @State private var refresh = 0
  @State private var revealHistory = 0
  @State private var inlineStarted = false

  private var firstGuestQuestion: Bool { shelf.isGuest && !shelf.hasChatIdentity }
  private var sessionID: String? {
    firstGuestQuestion ? nil : history?.sessionId ?? session ?? context.session
  }

  // A chapter entry takes precedence over the last place in a resumed chat, as in ask().
  private var focusChapter: String {
    if !context.chapter.isEmpty { return context.chapter }
    return history?.contextKind == "work" ? "" : history?.chapter ?? ""
  }

  private var focusScene: String {
    context.chapter.isEmpty ? history?.scene ?? "" : context.scene
  }

  private var scopeLabel: String {
    if let person = context.person { return "聊聊" + person }
    guard !focusChapter.isEmpty else { return "聊整部作品" }
    let entry = work?.chapters?.first { $0.slug == focusChapter }
    let label = entry?.subtitle ?? ""
    if !focusScene.isEmpty { return label.isEmpty ? "这一幕" : label + " · 这一幕" }
    if !label.isEmpty { return label }
    return entry?.title ?? (context.location.isEmpty ? "这一集" : context.location)
  }

  private var running: ExplorationTurn? { history?.turns.first { $0.status == .running } }

  var body: some View {
    ScrollViewReader { scroll in
      DetailScroll {
        if reading == nil || revealHistory > 0 {
          historyContent.id("exploration-history")
        }
        reading?(sessionID)
      }
      .onChange(of: revealHistory) {
        scroll.scrollTo("exploration-history", anchor: .top)
      }
      .onChange(of: history?.turns.last?.id) { _, id in
        if let id { scroll.scrollTo(id, anchor: .top) }
      }
    }
    .toolbar {
      if reading == nil {
        ToolbarItem(placement: .principal) {
          VStack(spacing: 1) {
            Text(context.title).font(.subheadline.weight(.semibold))
            Text(scopeLabel).font(.caption2).foregroundStyle(.secondary)
              .accessibilityIdentifier("exploration-scope")
          }.lineLimit(1)
        }
      }
    }
    .safeAreaInset(edge: .bottom, spacing: 0) { composer }
    .scrollDismissesKeyboard(.interactively)
    .onAppear {
      if draft.isEmpty, let prompt = context.initialPrompt { draft = prompt }
    }
    .onChange(of: composerFocused) {
      if composerFocused && reading != nil { inlineStarted = true }
    }
    .task(id: "\(phase)-\(busy)-\(firstGuestQuestion)-\(refresh)-\(shelf.isGuest ? "" : session ?? "")-\(inlineStarted)") {
      guard phase == .active, !busy, !firstGuestQuestion, reading == nil || inlineStarted else { return }
      await restore()
    }
  }

  private var historyContent: some View {
    LazyVStack(alignment: .leading, spacing: 19) {
      VStack(alignment: .leading, spacing: 10) {
        if reading != nil {
          Text(scopeLabel)
            .font(.subheadline).foregroundStyle(sky)
        }
        if !shelf.isGuest { sessionList }
        if context.chapter.isEmpty, context.person == nil, let history, !history.chapter.isEmpty {
          NavigationLink(value: history.scene.isEmpty
            ? Page.chapter(context.work, history.chapter, nil, history.sessionId)
            : Page.scene(context.work, history.scene, history.sessionId)) {
            Label("回到上次读的地方", systemImage: "arrow.turn.up.right")
          }
          .buttonStyle(EditorialButtonStyle(fullWidth: false))
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if history == nil && !firstGuestQuestion && issue == nil { ProgressView("正在加载对话…") }
      if firstGuestQuestion || history?.turns.isEmpty == true {
        VStack(alignment: .leading, spacing: 12) {
          HStack(spacing: 10) {
            Artwork(path: work?.image).frame(width: 46, height: 58).clipShape(.rect(cornerRadius: 10))
            Text(context.person.map { "聊聊\($0)？" } ?? "哪一幕让你惦记到现在？")
              .font(.headline).foregroundStyle(starlight)
          }
          suggestions(openingQuestions)
        }
      }
      if shelf.isGuest && trialNotice == nil {
        VStack(alignment: .leading, spacing: 2) {
          if history?.turns.isEmpty != false {
            Text(TrialPrompt.explanation).font(.footnote).foregroundStyle(.secondary)
          }
          TrialPrompt(notice: nil, signIn: $signIn)
        }
      }
      ForEach(history?.turns ?? []) { turn in
        turnContent(turn).id(turn.id)
      }
    }
  }

  private var sessionList: some View {
    DisclosureGroup(isExpanded: $showSessions) {
      VStack(alignment: .leading, spacing: 4) {
        Button(createId == nil ? "另开一段对话" : "重试新建对话") { createSession() }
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
      Label("查看聊天记录", systemImage: "text.bubble").font(.subheadline.weight(.semibold))
        .frame(minHeight: 36, alignment: .leading)
    }
    .tint(sky)
    .task(id: showSessions) {
      if showSessions { await listSessions() }
    }
  }

  private var openingQuestions: [String] {
    if let person = context.person { return ["哪件事最能看出\(person)的脾气？", "用\(person)的口吻打个招呼吧"] }
    if !focusScene.isEmpty { return ["这一幕里，谁最言不由衷？", "这一幕哪个细节最像伏笔？"] }
    let topics = focusChapter.isEmpty ? work?.companionTopics :
      work?.chapters?.first { $0.slug == focusChapter }?.companionTopics
    if let topics, !topics.isEmpty { return Array(topics.prefix(2)) }
    return focusChapter.isEmpty ? ["谁最让你意外？", "这部作品哪个细节最像伏笔？"] :
      ["这段里谁最让人心疼？", "这一集哪个细节最像伏笔？"]
  }

  private func suggestions(_ questions: [String]) -> some View {
    ForEach(questions, id: \.self) { question in
      Button {
        draft = question
        composerFocused = true
      } label: {
        HStack(spacing: 8) {
          Image(systemName: "arrow.turn.down.right").font(.caption).accessibilityHidden(true)
          Text(question).multilineTextAlignment(.leading)
        }
        .font(.subheadline.weight(.medium)).foregroundStyle(sky)
        .padding(.horizontal, 13).padding(.vertical, 8).frame(minHeight: 44)
        .background(sky.opacity(0.08), in: .rect(cornerRadius: 16))
      }
      .buttonStyle(.plain)
      .disabled(busy || attempt != nil || running != nil || !draft.isEmpty)
      .accessibilityHint("点一下填入问题，可以修改后再发送")
    }
  }

  private func turnContent(_ turn: ExplorationTurn) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      ConversationReaderLine(text: turn.question)
      if !turn.answer.isEmpty {
        let latest = turn.id == history?.turns.last?.id
        ConversationSpeaker()
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(turn.paragraphs.enumerated()), id: \.offset) { index, paragraph in
              Text(paragraph)
                .font(.body).lineSpacing(4).foregroundStyle(starlight).textSelection(.enabled)
                .accessibilityIdentifier(latest && index == 0 ? "exploration-latest-answer" : "exploration-answer")
              ForEach(turn.media.filter { $0.afterParagraph == index + 1 }) { item in
                ExplorationSettingCard(item: item, work: context.work, session: history?.sessionId ?? "")
              }
            }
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
      if !turn.cards.isEmpty {
        DisclosureGroup {
          ForEach(turn.cards) { card in sourceCard(card) }
        } label: {
          Label("回看线索", systemImage: "book")
            .font(.subheadline.weight(.medium)).frame(minHeight: 44)
        }
        .tint(.secondary)
        .accessibilityIdentifier("exploration-sources")
      }
      if turn.id == history?.turns.last?.id, turn.status == .completed, !turn.answer.isEmpty {
        suggestions(Array(turn.followUps.prefix(1)))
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
            Text(card.displayTitle(in: work)).font(.subheadline.weight(.semibold))
            Spacer(minLength: 4)
            Image(systemName: "arrow.up.right")
              .font(.caption.weight(.semibold)).foregroundStyle(sky).accessibilityHidden(true)
          }
          .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("exploration-card-" + card.kind)
      } else {
        Text(card.displayTitle(in: work)).font(.subheadline.weight(.semibold))
      }
      if !card.text.isEmpty {
        Text(card.text).font(.subheadline).foregroundStyle(.secondary)
          .lineLimit(card.destination(in: context.work, session: "") == nil ? nil : 2)
      }
      if card.kind == "web" && !card.source.isEmpty { Text(card.source).font(.caption).foregroundStyle(.secondary) }
    }
    .padding(.horizontal, 12).padding(.vertical, 9)
    .frame(maxWidth: .infinity, alignment: .leading)
    .editorialCard(cornerRadius: 12)
  }

  private var composer: some View {
    ConversationComposerFrame(focused: composerFocused) {
      if let trialNotice {
        TrialPrompt(notice: trialNotice, signIn: $signIn)
      }
      if let issue {
        VStack(alignment: .leading, spacing: 2) {
          Text(issue).font(.footnote).foregroundStyle(coralDanger)
          if attempt == nil {
            Button("重试") { self.issue = nil; refresh += 1 }
              .buttonStyle(EditorialButtonStyle(fullWidth: false))
          }
        }
      }
      if draft.count > 600 {
        Text("一次最多发 600 字，请分开说。").font(.footnote).foregroundStyle(coralDanger)
      }
      let controls = textSize.isAccessibilitySize || attempt != nil
        ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 6))
        : AnyLayout(HStackLayout(alignment: .center, spacing: 8))
      controls {
        TextField(context.person.map { "想问\($0)什么？" } ??
          (context.scene.isEmpty ? "想聊哪段剧情？" : "这一幕，哪里没看懂？"), text: $draft, axis: .vertical)
          .font(.body)
          .padding(.horizontal, 3).padding(.vertical, 6)
          .frame(minHeight: 34)
          .focused($composerFocused)
          .lineLimit(1...3)
          .disabled(busy || attempt != nil)
          .accessibilityIdentifier("exploration-question")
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
            Label("发送", systemImage: "arrow.up").labelStyle(.iconOnly)
          }
          .buttonStyle(ConversationSendStyle())
          .disabled(busy || (history == nil && !firstGuestQuestion) || trialNotice?.requiresLogin == true || draft.count > 600 || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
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
    guard history != nil || firstGuestQuestion, !busy, running == nil, attempt == nil else { return }
    let question = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !question.isEmpty, question.count <= 600 else { return }
    composerFocused = false
    if reading != nil { revealHistory += 1 }
    send(ExplorationQuestion(
      question: context.person.map { "关于\($0)：\(question)" } ?? question,
      chapter: focusChapter,
      scene: focusScene,
      contextKind: context.chapter.isEmpty ? history?.contextKind : nil
    ))
  }

  private func restore() async {
    repeat {
      do {
        let savePosition = !positionSaved && !context.chapter.isEmpty
        let generation = shelf.readerGeneration
        let data = try await ExplorationRestore.load(
          session: sessionID,
          savingPosition: savePosition, pendingQuestion: attempt != nil
        ) { session in
          guard generation == shelf.readerGeneration, shelf.hasChatIdentity else { throw CancellationError() }
          return try await shelf.chatCall(context.path + (savePosition ? "/position" : ""),
            savePosition ? context.position : nil, explorationSession: session)
        }
        try Task.checkCancellation()
        let value = try JSONDecoder().decode(ExplorationHistory.self, from: data)
        let runningID = running?.id
        history = value
        if shelf.isGuest, session != value.sessionId { session = value.sessionId }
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
        if case AccountError.response(let status, let code, _) = error, (400..<500).contains(status) {
          if status == 404 {
            if code == "session_unavailable" {
              issue = "这段聊天记录暂时打不开。你的问题还在，可以重试。"
            } else {
              issue = context.chapter.isEmpty ? "这部作品暂时还聊不了，稍后再试试。" : "这一段暂时聊不了，可以先回去读。"
            }
          } else { issue = error.localizedDescription }
          return
        }
        issue = "聊天记录没加载出来，请检查网络后重试。"
        guard running != nil else { return }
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
      if !(error is CancellationError) { listIssue = "没能打开聊天记录，请重试。" }
    }
  }

  private func select(_ id: String, history newHistory: ExplorationHistory? = nil) {
    session = id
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
    let owner = shelf.readerGeneration
    Task {
      defer { busy = false }
      guard owner == shelf.readerGeneration, shelf.user != nil else { return }
      do {
        let data = try await shelf.call(context.path + "/sessions",
          ["id": id, "chapter": chapter, "scene": scene])
        let value = try JSONDecoder().decode(ExplorationHistory.self, from: data)
        select(value.sessionId, history: value)
        await listSessions()
      } catch {
        if !(error is CancellationError) { listIssue = "没能打开聊天记录，请重试。" }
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
    trialNotice = nil
    let owner = shelf.readerGeneration
    Task {
      defer { busy = false }
      guard owner == shelf.readerGeneration else { return }
      do {
        let data = try await shelf.chatCall(context.path + suffix, body,
          explorationSession: sessionID, start: suffix.isEmpty)
        history = try JSONDecoder().decode(ExplorationHistory.self, from: data)
        if shelf.isGuest { session = history?.sessionId }
        if suffix.isEmpty {
          attempt = nil
          draft = ""
        }
      } catch let error as AccountError where shelf.isGuest && TrialNotice(error) != nil {
        trialNotice = TrialNotice(error)
        attempt = nil
      } catch {
        if !(error is CancellationError) {
          issue = (error as? AccountError)?.errorDescription ?? "还没收到确认。请检查网络后重试。"
        }
      }
    }
  }
}
