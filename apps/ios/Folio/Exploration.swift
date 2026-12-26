import SwiftUI

struct ExplorationContext: Hashable {
  let work, title, edition: String
  var chapter = ""
  var scene = ""
  var location = ""
  var person: String?
  var session: String?
  var initialPrompt: String?
  // A discovery recommendation is a destination, never proof of having read it.
  var recommendedEpisode: Int?
  var earlierOnly = false
  var strictSession = false
  var episodeCompanionOnly = false
  var characterTopics: [String]?
  var portrait: String?
  var personSlug: String?

  static func episodeCompanion(work: String, title: String, edition: String, chapter: String, episode: Int) -> Self {
    Self(work: work, title: title, edition: edition, chapter: chapter,
      recommendedEpisode: episode, episodeCompanionOnly: true)
  }

  var draftKey: String {
    let key = [path, chapter, scene, person ?? "", session ?? "", earlierOnly ? "prior" : ""].joined(separator: "/")
    return episodeCompanionOnly ? key + "/episode-companion" : key
  }

  func confirmsEpisode(_ current: RoleplayEpisode) -> Bool {
    current.status == "aired" && current.watched == true && current.episode == recommendedEpisode
  }

  func ownsCompanionScope(chapter: String, scene: String, contextKind: String?) -> Bool {
    chapter == self.chapter && scene.isEmpty && contextKind == "chapter"
  }

  func focus(confirmed: Bool, previous: String, previousScene: String) -> (chapter: String, scene: String) {
    if episodeCompanionOnly { return confirmed ? (chapter, "") : ("", "") }
    if recommendedEpisode != nil && (!confirmed || earlierOnly) {
      return previous == chapter ? ("", "") : (previous, previousScene)
    }
    return chapter.isEmpty ? (previous, previousScene) : (chapter, scene)
  }

  var path: String { "exploration/" + work }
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
    return text.replacingOccurrences(of: "\r\n", with: "\n")
      .replacingOccurrences(of: #"〔c[0-9]+(?:[\s,，、;；]+c[0-9]+)*〕"#,
        with: "", options: .regularExpression)
      .replacingOccurrences(of: #"(?:\.{3,}|…+)+"#, with: "……", options: .regularExpression)
      .replacingOccurrences(of: #"(?:\r?\n[ \t]*){3,}"#, with: "\n\n", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines)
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
       parts == ["work", work.slug, "chapter", slug],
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
  let canRetry: Bool
  fileprivate let media: [ExplorationMedia]

  private enum CodingKeys: String, CodingKey {
    case id, question, answer, chapter, scene, status, cards, contextKind, media, followUps, streamAttempt, errorCode
  }

  init(from decoder: Decoder) throws {
    let box = try decoder.container(keyedBy: CodingKeys.self)
    id = try box.decode(String.self, forKey: .id)
    question = try box.decode(String.self, forKey: .question)
    answer = ConversationCopy.prose(try box.decode(String.self, forKey: .answer))
    chapter = try box.decode(String.self, forKey: .chapter)
    scene = try box.decode(String.self, forKey: .scene)
    status = try box.decode(Status.self, forKey: .status)
    let attempt = try box.decodeIfPresent(Int.self, forKey: .streamAttempt)
    let code = try box.decodeIfPresent(String.self, forKey: .errorCode)
    canRetry = status == .failed && (attempt ?? 1) < 2 && code != "unsafe_output" && code != "scope_changed"
    let references = try box.decodeIfPresent([ExplorationCard].self, forKey: .cards) ?? []
    var ids = Set<String>(), links = Set<String>()
    cards = references.filter { card in
      ids.insert(card.id).inserted && (card.href.isEmpty || links.insert(card.href).inserted)
    }
    let suggestions = (try? box.decode([String].self, forKey: .followUps)) ?? []
    var seen = Set([question])
    followUps = Array(suggestions.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty && $0.count <= 28 && !$0.contains("[[") && !$0.contains("〔") && seen.insert($0).inserted }
      .prefix(1))
    contextKind = try box.decodeIfPresent(String.self, forKey: .contextKind)
    let items = (try? box.decodeIfPresent([ExplorationMediaItem].self, forKey: .media)) ?? []
    media = items.compactMap(\.value).filter(\.displayable)
  }
}

enum ExplorationRestore {
  // Recover links only while loading. A sent question stays tied to its original
  // session, including after a lost response. Never retry it in another chat.
  @MainActor
  static func load(session: String?, savingPosition: Bool, pendingQuestion: Bool,
    strictSession: Bool = false,
    request: (String?) async throws -> Data
  ) async throws -> Data {
    if strictSession && (session ?? "").isEmpty { throw unavailable }
    do {
      return try await request(session)
    } catch AccountError.response(404, let code, let message) {
      let oldServer = code == nil && !savingPosition
      guard !strictSession, !pendingQuestion, (session != nil && code == "session_unavailable") || oldServer else {
        throw AccountError.response(status: 404, code: code, message: message)
      }
      try Task.checkCancellation()
      return try await request(nil)
    }
  }

  static var unavailable: AccountError {
    .response(status: 404, code: "session_unavailable", message: "这段对话暂时打不开。")
  }

  static func validate(session: String, expected: String?) throws {
    guard !session.isEmpty, session == expected else { throw unavailable }
  }
}

private struct ExplorationHistory: Decodable {
  let sessionId, chapter, scene: String
  let contextKind: String?
  let turns: [ExplorationTurn]
}

private enum EpisodeCompanionScopeError: Error {
  case changed
}

private struct ExplorationSessions: Decodable {
  struct Item: Decodable, Identifiable {
    let id, title: String
  }
  let sessions: [Item]
}

struct ExplorationQuestion {
  var id = UUID().uuidString.lowercased()
  let question, chapter, scene: String
  var contextKind: String? = nil

  var retryFailed = false

  static func retry(_ turn: ExplorationTurn) -> Self {
    // Work-wide requests sent an empty chapter. The response carries a resolved reading anchor.
    Self(id: turn.id, question: turn.question, chapter: turn.contextKind == "work" ? "" : turn.chapter,
         scene: turn.scene, contextKind: turn.contextKind, retryFailed: true)
  }

  var body: [String: Any] {
    var value: [String: Any] = ["id": id, "question": question, "chapter": chapter, "scene": scene,
      "contextKind": contextKind ?? (scene.isEmpty ? (chapter.isEmpty ? "work" : "chapter") : "scene")]
    if retryFailed { value["retryFailed"] = true }
    return value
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
          artwork(p.art, width: 48)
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
            Text(line).font(.footnote)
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
          if let line = item.line { Text(line).font(.footnote) }
        }
      case .scene:
        let layout = textSize.isAccessibilitySize
          ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
          : AnyLayout(HStackLayout(alignment: .center, spacing: 10))
        layout {
          if let art = item.art { artwork(art, width: 48) }
          if let quote = item.quote { Text(quote).font(.footnote) }
        }
      }
      if let page = explorationDestination(item.sourceHref, in: work, session: session) {
        NavigationLink(value: page) {
          Label("回到这一段", systemImage: "arrow.right")
            .font(.subheadline).foregroundStyle(sky)
            .frame(minHeight: 44)
        }
        .buttonStyle(.plain)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .font(.footnote).foregroundStyle(editorialMuted)
    .padding(10).background(surface, in: .rect(cornerRadius: 12))
    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(hairline, lineWidth: 0.5))
    .accessibilityIdentifier("exploration-media-" + item.kind.rawValue)
  }
}

struct ExplorationEntry: View {
  let context: ExplorationContext

  private var label: String {
    if let person = context.person { return "和 Folio 聊聊" + person }
    if !context.scene.isEmpty { return "和 Folio 聊聊这一幕" }
    return context.chapter.isEmpty ? "和 Folio 聊剧情" : "和 Folio 聊聊这一集"
  }

  var body: some View {
    NavigationLink(value: Page.exploration(context)) {
      Label(label, systemImage: "bubble.left.and.bubble.right")
    }
    .buttonStyle(EditorialButtonStyle())
    .accessibilityIdentifier("exploration-entry")
  }
}

struct ExplorationDetail<Reading: View, Details: View>: View {
  let context: ExplorationContext
  @ViewBuilder let reading: Reading
  @ViewBuilder let details: Details

  var body: some View {
    DetailScroll {
      reading
      ExplorationEntry(context: context)
      details
    }
  }
}

struct ExplorationScreen: View {
  let context: ExplorationContext
  let openPage: (Page) -> Void
  var openLibrary: @MainActor () -> Void = {}
  @Environment(Shelf.self) private var shelf

  var body: some View {
    ChatAccess(draftKey: context.draftKey, draftScope: context.path, initialSession: context.session) { draft, session, signIn in
      ExplorationConversation(context: context, openPage: openPage, openLibrary: openLibrary,
        draft: draft, session: session, signIn: signIn)
    }
    .id(shelf.chatLifetime)
    .navigationTitle("聊聊《" + context.title + "》")
    .navigationBarTitleDisplayMode(.inline)
  }
}

private struct ExplorationConversation: View {
  let context: ExplorationContext
  let openPage: (Page) -> Void
  let openLibrary: @MainActor () -> Void
  @Environment(\.scenePhase) private var phase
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
  @State private var refresh = 0
  @State private var confirmed = false
  @State private var stream: ExplorationStream?
  @State private var sources: ExplorationTurn?
  @State private var pendingLink: Page?
  @State private var sent = 0
  @State private var feedback: String?
  @State private var initialised = false
  @State private var checkedEpisode = false
  @State private var watchScope: EpisodeWatchScope?
  @State private var watchFailure = false
  @State private var visible = false
  @State private var started: ContinuousClock.Instant?
  @State private var chosenSession: String?
  @State private var unavailable = false
  @State private var checkedCompanionSession = false

  private var firstGuestQuestion: Bool { !context.strictSession && shelf.isGuest && !shelf.hasChatIdentity }
  private var sessionID: String? {
    if context.episodeCompanionOnly { return chosenSession }
    if context.strictSession { return chosenSession ?? context.session }
    return firstGuestQuestion ? nil : history?.sessionId ?? session ?? context.session
  }
  private var focus: (chapter: String, scene: String) {
    let prior = (history?.contextKind == "work" && context.recommendedEpisode == nil) ? "" : history?.chapter ?? ""
    if context.strictSession { return (prior, prior.isEmpty ? "" : history?.scene ?? "") }
    return context.focus(confirmed: confirmed, previous: prior, previousScene: history?.scene ?? "")
  }
  private var focusChapter: String { focus.chapter }
  private var focusScene: String { focus.scene }
  private var gated: Bool { context.recommendedEpisode != nil && !confirmed }
  private var scopeLabel: String {
    if let episode = context.recommendedEpisode, confirmed { return "第 \(episode) 集" }
    if !focusChapter.isEmpty {
      let entry = work?.chapters?.first { $0.slug == focusChapter }
      let label = entry?.subtitle ?? ""
      if !focusScene.isEmpty { return label.isEmpty ? "这一幕" : label + " · 这一幕" }
      if !label.isEmpty { return label }
      return entry?.title ?? (gated || context.location.isEmpty ? "按已读进度" : context.location)
    }
    if gated {
      return context.earlierOnly ? "仅聊此前剧情" : "按已读进度"
    }
    return context.person.map { "聊聊" + $0 } ?? "聊整部作品"
  }

  private var running: ExplorationTurn? { history?.turns.last { $0.status == .running } }
  private var blocked: Bool {
    let missingHistory = history == nil && !firstGuestQuestion && !context.episodeCompanionOnly
    let waitingForChapter = context.episodeCompanionOnly
      && (gated || !checkedCompanionSession || (chosenSession != nil && history == nil))
    return busy || attempt != nil || missingHistory || waitingForChapter || trialNotice?.requiresLogin == true
  }
  private var last: ExplorationTurn? { history?.turns.last }
  private var companionSessionKey: String {
    shelf.chatDraftStoragePrefix + context.path + "/episode-companion/" + context.chapter
  }

  private var companion: CompanionContext? {
    guard !gated, let name = context.person, let slug = context.personSlug,
          let people = work?.characters, ChatCast.identities(people)[slug] == slug else { return nil }
    return CompanionContext(key: context.work + "/" + slug, name: name,
      session: sessionID ?? context.draftKey, focused: composerFocused)
  }

  var body: some View {
    ConversationThread(latest: attempt?.id ?? last?.id, sent: sent, companion: companion) {
      messages
    } composer: {
      composer
    }
    .toolbar {
      ToolbarItem(placement: .principal) { ConversationTitle(title: context.title, scope: scopeLabel) }
      ToolbarItem(placement: .topBarTrailing) {
        Menu {
          if !shelf.isGuest && !context.episodeCompanionOnly && (!context.strictSession || history != nil) {
            Button("我的对话", systemImage: "text.bubble") { showSessions = true }
            Button("新对话", systemImage: "plus.bubble") { createSession() }
              .disabled(busy || attempt != nil || running != nil)
          } else if shelf.isGuest && (!context.strictSession || history != nil) {
            Button("登录保存对话", systemImage: "person") { signIn = true }
          }
          if !focusChapter.isEmpty {
            NavigationLink("回到章节", value: Page.chapter(context.work, focusChapter, nil, sessionID))
          }
        } label: { Image(systemName: "ellipsis.circle").frame(width: 44, height: 44) }
        .accessibilityLabel("对话选项")
      }
    }
    .sheet(isPresented: $showSessions) {
      EditorialSheet(title: "我的对话") { sessionList }
        .presentationDetents([.medium, .large])
    }
    .sheet(item: $sources, onDismiss: {
      if let pendingLink { openPage(pendingLink) }
      pendingLink = nil
    }) { turn in
      EditorialSheet(title: "回看线索") {
        if turn.cards.isEmpty { Text("这句是 AI 陪聊的解读，没有附带出处。") }
        ForEach(turn.cards) { card in sourceCard(card) }
      }.presentationDetents([.medium, .large])
    }
    .onAppear {
      visible = true
      guard !initialised else { return }
      initialised = true
      if draft.isEmpty, let prompt = context.initialPrompt { draft = prompt }
    }
    .onDisappear { visible = false }
    .task(id: "\(phase)-\(busy)-\(firstGuestQuestion)-\(refresh)") {
      guard phase == .active, !busy else { return }
      if gated && !context.earlierOnly && !checkedEpisode { await checkWatchScope() }
      guard !firstGuestQuestion else { return }
      if context.strictSession && !shelf.hasChatIdentity {
        unavailable = true
        return
      }
      if context.episodeCompanionOnly {
        guard confirmed else { return }
        if !checkedCompanionSession {
          checkedCompanionSession = true
          let saved = UserDefaults.standard.string(forKey: companionSessionKey) ?? session
          chosenSession = saved.flatMap { UUID(uuidString: $0) == nil ? nil : $0 }
        }
        guard chosenSession != nil else { return }
      }
      await restore()
    }
  }

  @ViewBuilder private var messages: some View {
    if unavailable {
      Text("这段对话暂时打不开。").foregroundStyle(editorialMuted)
        .accessibilityIdentifier("activity-exploration-unavailable")
      VStack(alignment: .leading, spacing: 4) {
        Button("重试原对话") { refresh += 1 }.frame(minHeight: 44)
        if !context.chapter.isEmpty {
          NavigationLink("查看原章节", value: Page.chapter(context.work, context.chapter)).frame(minHeight: 44)
        }
        NavigationLink("查看作品", value: Page.world(context.work)).frame(minHeight: 44)
        Button("返回书库", action: openLibrary).frame(minHeight: 44)
      }.foregroundStyle(sky)
    } else if history == nil && !firstGuestQuestion && !context.episodeCompanionOnly && attempt == nil && issue == nil {
      ProgressView("正在加载对话…")
    }
    if gated && !context.earlierOnly {
      if let watchScope {
        Button(watchScope.confirmTitle) { confirmEpisode(watchScope) }
          .font(.subheadline.weight(.semibold)).monospacedDigit().frame(minHeight: 44)
          .disabled(busy || attempt != nil || running != nil)
          .accessibilityIdentifier("exploration-confirm-episode")
      } else if watchFailure {
        Button("重试查看本集") { refresh += 1 }
          .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
      }
    }
    if (firstGuestQuestion || history?.turns.isEmpty == true || (context.episodeCompanionOnly && history == nil))
      && attempt == nil {
      VStack(alignment: .leading, spacing: 14) {
        HStack(spacing: 12) {
          Artwork(path: context.portrait ?? work?.image, monogram: context.person).frame(width: 52, height: 64).clipShape(.rect(cornerRadius: 8))
          Text(context.person.map { "跟 Folio 聊\($0)" } ?? "哪一幕让你惦记到现在？")
            .font(editorialTitle(.headline, size: 18, dynamicTypeSize: textSize))
        }
        if shelf.isGuest {
          Text(TrialPrompt.explanation).font(.footnote).monospacedDigit().foregroundStyle(editorialMuted)
          TrialPrompt(notice: nil, signIn: $signIn)
        }
        if !context.episodeCompanionOnly || confirmed { suggestions(openingQuestions) }
      }
    }
    ForEach(Array((history?.turns ?? []).enumerated()), id: \.element.id) { index, turn in
      if index > 0, let previous = history?.turns[index - 1],
         previous.chapter != turn.chapter || previous.scene != turn.scene || previous.contextKind != turn.contextKind {
        Text(turn.contextKind == "work" ? "聊整部作品" :
              work?.chapters?.first(where: { $0.slug == turn.chapter })?.subtitle ?? "换了一幕")
          .font(.caption).monospacedDigit().foregroundStyle(editorialMuted).frame(maxWidth: .infinity)
      }
      turnContent(turn).conversationTurn(turn.id)
    }
    if let attempt, history?.turns.contains(where: { $0.id == attempt.id }) != true {
      VStack(alignment: .leading, spacing: 14) {
        ConversationReaderLine(text: attempt.question)
        if let issue {
          ConversationRetry(reason: issue) { send(attempt) } edit: {
            draft = attempt.question; self.attempt = nil; self.issue = nil; composerFocused = true
          }
        } else { ResponseWait(label: "正在回看剧情…", started: started) }
      }.conversationTurn(attempt.id)
    }
  }

  private var sessionList: some View {
    VStack(alignment: .leading, spacing: 4) {
      Button(createId == nil ? "新对话" : "重试") { createSession() }
        .frame(minHeight: 44).disabled(busy || attempt != nil || running != nil)
      ForEach(sessions) { item in
        Button {
          if item.id != history?.sessionId { select(item.id) }
          showSessions = false
        } label: {
          Label(item.title, systemImage: item.id == history?.sessionId ? "checkmark.circle" : "bubble")
            .frame(minHeight: 44, alignment: .leading)
        }.disabled(busy || attempt != nil)
      }
      if let listIssue {
        Text(listIssue).font(.footnote)
        Button("刷新") { Task { await listSessions() } }
      }
    }.task { await listSessions() }
  }

  private var openingQuestions: [String] {
    if gated && focusChapter.isEmpty { return ["这部作品讲了什么？", "有哪些角色值得留意？"] }
    if context.person != nil {
      return ChatSuggestions.unique(context.characterTopics ?? [], limit: 4)
    }
    if !focusScene.isEmpty { return ["这一幕里，谁最言不由衷？", "这一幕哪个细节最像伏笔？"] }
    let topics = focusChapter.isEmpty ? work?.companionTopics :
      work?.chapters?.first { $0.slug == focusChapter }?.companionTopics
    if let topics, !topics.isEmpty { return ChatSuggestions.unique(topics, limit: 4) }
    return focusChapter.isEmpty ? ["谁最让你意外？", "这部作品哪个细节最像伏笔？"] :
      ["这段里谁最让人心疼？", "这一集哪个细节最像伏笔？"]
  }

  @ViewBuilder private func suggestions(_ questions: [String]) -> some View {
    if !blocked && running == nil && !questions.isEmpty {
      DraftSuggestions(questions: questions, draft: $draft, focused: $composerFocused, limit: 600)
    }
  }

  private func turnContent(_ turn: ExplorationTurn) -> some View {
    let latest = turn.id == last?.id
    let live = turn.status == .running && stream?.id == turn.id ? stream : nil
    let preview = live?.answer ?? ""
    let answer = preview.isEmpty ? turn.answer : preview
    return VStack(alignment: .leading, spacing: 14) {
      ConversationReaderLine(text: turn.question)
      VStack(alignment: .leading, spacing: 8) {
        if !answer.isEmpty {
          DialogueWidth(fraction: 0.96, cap: 640) {
            VStack(alignment: .leading, spacing: 8) {
              ForEach(Array(answer.components(separatedBy: "\n\n").enumerated()), id: \.offset) { index, paragraph in
                DialogueText(text: paragraph)
                ForEach(turn.media.filter { $0.afterParagraph == index + 1 }) { item in
                  ExplorationSettingCard(item: item, work: context.work, session: history?.sessionId ?? "")
                }
              }
            }
          }
          .accessibilityElement(children: turn.media.isEmpty ? .combine : .contain)
          .accessibilityLabel("Folio 时光，" + answer)
          .accessibilityIdentifier(latest ? "exploration-latest-answer" : "exploration-answer")
          .accessibilityHidden(turn.status == .running)
          .contextMenu {
            ConversationOptions(text: answer, messageID: turn.id, character: false, source: { sources = turn }, feedback: $feedback)
          }
        }
        if turn.status == .running && answer.isEmpty {
          ResponseWait(label: live?.waiting ?? "正在回看剧情…", started: started)
        } else if turn.status == .interrupted {
          Text("已停止").font(.footnote).foregroundStyle(editorialMuted)
        } else if turn.status == .failed, running == nil, attempt == nil || attempt?.id == turn.id {
          let retrying = attempt?.id == turn.id
          let reason = retrying ? (issue ?? "正在重试…") : "这次没能收到回答。"
          ConversationRetry(reason: reason, retry: turn.canRetry ? { send(.retry(turn)) } : nil) {
            attempt = nil; issue = nil; draft = turn.question; composerFocused = true
          }.disabled(busy || !draft.isEmpty)
        }
        if latest && turn.status == .completed {
          if !turn.cards.isEmpty {
            Button { sources = turn } label: {
              Label("回看线索（\(turn.cards.count)）", systemImage: "book")
                .font(.footnote).monospacedDigit().foregroundStyle(sky)
                .padding(.horizontal, 10).padding(.vertical, 5).background(surface, in: Capsule()).frame(minHeight: 44)
            }.accessibilityIdentifier("exploration-sources")
          }
          if !answer.isEmpty { suggestions(ChatSuggestions.unique(turn.followUps, limit: 3)) }
        }
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }

  private func sourceCard(_ card: ExplorationCard) -> some View {
    VStack(alignment: .leading, spacing: 5) {
      Text(card.label).font(.caption).foregroundStyle(sky)
      if let history, let destination = card.destination(in: context.work, session: history.sessionId) {
        Button { pendingLink = destination; sources = nil } label: {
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
        AsideQuote(text: card.text)
      }
      if card.kind == "web" && !card.source.isEmpty { Text(card.source).font(.caption).foregroundStyle(.secondary) }
    }
    .padding(.horizontal, 12).padding(.vertical, 9)
    .frame(maxWidth: .infinity, alignment: .leading)
    .editorialCard(cornerRadius: 12)
  }

  @ViewBuilder private var composer: some View {
    if let trialNotice { TrialPrompt(notice: trialNotice, signIn: $signIn) }
    if let issue, attempt == nil {
      HStack {
        Text(issue).font(.footnote).foregroundStyle(coralDanger)
        Button("重试") { self.issue = nil; refresh += 1 }.frame(minHeight: 44)
      }
    }
    if let feedback {
      Text("已在本机标记 · " + feedback).font(.footnote).foregroundStyle(editorialMuted)
    }
    if !context.strictSession || history != nil {
      ConversationComposer(draft: $draft, placeholder: context.person.map { "关于\($0)，你想问 Folio 什么？" } ??
        (focusScene.isEmpty ? "想聊哪段剧情？" : "这一幕，哪里没看懂？"),
        identifier: "exploration-question", limit: 600, blocked: blocked, awaitingReceipt: attempt != nil,
        stop: running.map { turn in { perform("/interrupt", ["id": turn.id]) } },
        send: { ask(draft) }, focused: $composerFocused)
    }
  }

  private func ask(_ text: String) {
    guard !blocked, running == nil else { return }
    let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return }
    let prefix = context.person.map { "关于\($0)：" } ?? ""
    let question = value.hasPrefix(prefix) ? value : prefix + value
    guard question.unicodeScalars.count <= 600 else { issue = "问题太长，请分开说。"; return }
    composerFocused = false
    send(ExplorationQuestion(question: question, chapter: focusChapter, scene: focusScene))
  }

  private func checkWatchScope() async {
    let owner = shelf.readerGeneration
    do {
      let status = try await shelf.roleplayStatus(work: context.work, chapter: context.chapter)
      guard owner == shelf.readerGeneration, !Task.isCancelled else { return }
      guard status.episode == context.recommendedEpisode else { throw RoleplayEntryIssue.outOfSync }
      if let scope = EpisodeWatchScope(work: context.work, chapter: context.chapter, status: status) {
        let current = try await shelf.watchedEpisode(scope, status: status)
        guard owner == shelf.readerGeneration, !Task.isCancelled else { return }
        watchScope = scope
        confirmed = current != nil
      }
      checkedEpisode = true
      watchFailure = false
    } catch AccountError.response(404, _, _) {
      if owner == shelf.readerGeneration { checkedEpisode = true; watchFailure = false }
    } catch {
      if owner == shelf.readerGeneration && !Task.isCancelled && !(error is CancellationError) {
        watchFailure = true
      }
    }
  }

  private func confirmEpisode(_ scope: EpisodeWatchScope) {
    guard !busy, gated, scope == watchScope, visible else { return }
    busy = true
    Task {
      defer { busy = false }
      do {
        _ = try await shelf.confirmEpisodeWatch(scope, whileCurrent: { visible && gated })
        confirmed = true
      } catch is CancellationError {
        return
      } catch {
        watchScope = nil
        checkedEpisode = false
        watchFailure = true
      }
    }
  }

  private func accept(_ value: ExplorationHistory) {
    unavailable = false
    history = value
    session = value.sessionId
    if context.episodeCompanionOnly {
      UserDefaults.standard.set(value.sessionId, forKey: companionSessionKey)
    }
    if let attempt, let turn = value.turns.first(where: { $0.id == attempt.id }),
       !attempt.retryFailed || turn.status != .failed || !turn.canRetry {
      self.attempt = nil
    }
    if running?.id != stream?.id { stream = nil }
    if attempt == nil && running == nil { started = nil }
  }

  private func checkScope(_ value: ExplorationHistory, session target: String?) throws {
    if context.episodeCompanionOnly {
      guard !value.sessionId.isEmpty, value.sessionId == target,
        context.ownsCompanionScope(chapter: value.chapter, scene: value.scene, contextKind: value.contextKind),
        value.turns.allSatisfy({
          context.ownsCompanionScope(chapter: $0.chapter, scene: $0.scene,
            contextKind: $0.contextKind)
        }) else { throw EpisodeCompanionScopeError.changed }
    } else if context.strictSession {
      try ExplorationRestore.validate(session: value.sessionId, expected: target)
    }
  }

  private func restore() async {
    let owner = shelf.readerGeneration
    var triedStream: String?
    while !Task.isCancelled && owner == shelf.readerGeneration {
      do {
        // Opening a page is never an instruction to advance the reader's position.
        // Only a submitted question carries an explicitly selected or watched scope.
        let target = sessionID
        let data = try await ExplorationRestore.load(
          session: target, savingPosition: false, pendingQuestion: attempt != nil,
          strictSession: context.strictSession || context.episodeCompanionOnly
        ) { selected in
          try await shelf.chatCall(context.path, explorationSession: selected)
        }
        try Task.checkCancellation()
        guard owner == shelf.readerGeneration, !busy else { return }
        let previous = running?.id
        let value = try JSONDecoder().decode(ExplorationHistory.self, from: data)
        try checkScope(value, session: target)
        accept(value)
        if attempt == nil { issue = nil }
        if let previous, value.turns.contains(where: { $0.id == previous && $0.status == .completed }) {
          try? await shelf.refreshMembership()
        }
        guard let turn = running else { return }
        if triedStream != turn.id {
          triedStream = turn.id
          do {
            try await shelf.streamReply(path: context.path, session: value.sessionId, turn: turn.id) { live in
              if !Task.isCancelled && running?.id == turn.id { stream = live }
            }
            continue // Reload final text, sources, suggestions and billing state from the durable turn.
          } catch {
            guard !Task.isCancelled else { return }
            stream = nil
          }
        }
        try await Task.sleep(for: .milliseconds(1500))
      } catch {
        guard !Task.isCancelled, owner == shelf.readerGeneration, !(error is CancellationError) else { return }
        if error is EpisodeCompanionScopeError {
          clearCompanionSession()
          return
        }
        if case AccountError.response(let status, let code, _) = error, (400..<500).contains(status) {
          if context.episodeCompanionOnly {
            clearCompanionSession()
          } else if context.strictSession {
            history = nil
            stream = nil
            unavailable = true
          } else {
            issue = code == "session_unavailable" ? "这段对话暂时打不开。你的问题还在。" : error.localizedDescription
          }
          return
        }
        issue = "聊天记录没加载出来，请检查网络后重试。"
        guard running != nil else { return }
        do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
      }
    }
  }

  private func clearCompanionSession() {
    UserDefaults.standard.removeObject(forKey: companionSessionKey)
    chosenSession = nil
    session = nil
    history = nil
    stream = nil
    createId = nil
    if let attempt {
      draft = attempt.question
      self.attempt = nil
      issue = "本集对话已经变化，可以重新发送。"
    }
  }

  private func startCompanionSession() async throws -> String {
    let owner = shelf.readerGeneration
    let id = createId ?? UUID().uuidString.lowercased()
    createId = id
    let data = try await shelf.chatCall(context.path + "/sessions",
      ["id": id, "chapter": context.chapter, "scene": "", "contextKind": "chapter"])
    try Task.checkCancellation()
    guard owner == shelf.readerGeneration else { throw CancellationError() }
    let value = try JSONDecoder().decode(ExplorationHistory.self, from: data)
    try checkScope(value, session: id)
    chosenSession = id
    accept(value)
    createId = nil
    return id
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
    chosenSession = id
    session = id
    history = newHistory
    unavailable = false
    refresh += 1
    stream = nil
    attempt = nil
    feedback = nil
    issue = nil
    createId = nil
  }

  private func createSession() {
    guard !busy else { return }
    busy = true
    listIssue = nil
    let id = createId ?? UUID().uuidString.lowercased()
    createId = id
    let chapter = focusChapter
    let scene = focusScene
    let owner = shelf.readerGeneration
    Task {
      defer { busy = false }
      guard owner == shelf.readerGeneration, shelf.user != nil else { return }
      do {
        let data = try await shelf.call(context.path + "/sessions",
          ["id": id, "chapter": chapter, "scene": scene])
        let value = try JSONDecoder().decode(ExplorationHistory.self, from: data)
        select(value.sessionId, history: value)
        showSessions = false
      } catch {
        if !(error is CancellationError) { listIssue = "没能打开聊天记录，请重试。"; showSessions = true }
      }
    }
  }

  private func send(_ question: ExplorationQuestion) {
    guard !busy, running == nil, !context.strictSession || history != nil else { return }
    attempt = question
    started = .now
    draft = ""
    feedback = nil
    sent += 1
    perform("", question.body)
  }

  private func perform(_ suffix: String, _ body: [String: Any]) {
    guard !busy, !context.strictSession || history != nil else { return }
    guard !context.episodeCompanionOnly || confirmed else { return }
    busy = true
    issue = nil
    trialNotice = nil
    let owner = shelf.readerGeneration
    let target = sessionID
    Task {
      defer { busy = false }
      guard owner == shelf.readerGeneration else { return }
      do {
        var session = target
        if context.episodeCompanionOnly && session == nil && suffix.isEmpty {
          session = try await startCompanionSession()
        }
        let data = try await shelf.chatCall(context.path + suffix, body,
          explorationSession: session, start: suffix.isEmpty && !context.episodeCompanionOnly)
        guard owner == shelf.readerGeneration else { return }
        let value = try JSONDecoder().decode(ExplorationHistory.self, from: data)
        try checkScope(value, session: session)
        accept(value)
        if let attempt {
          issue = attempt.retryFailed ? "没能重新生成，可以编辑后再发。" : "还没收到确认，请重试。"
        }
      } catch EpisodeCompanionScopeError.changed {
        if owner == shelf.readerGeneration { clearCompanionSession() }
      } catch AccountError.response(404, "session_unavailable", _) where context.episodeCompanionOnly {
        if owner == shelf.readerGeneration { clearCompanionSession() }
      } catch let error as AccountError where shelf.isGuest && TrialNotice(error) != nil {
        trialNotice = TrialNotice(error)
        if let attempt { draft = attempt.question }
        attempt = nil
      } catch {
        if !(error is CancellationError) {
          issue = (error as? AccountError)?.errorDescription ?? "还没收到确认。请检查网络后重试。"
        }
      }
    }
  }
}
