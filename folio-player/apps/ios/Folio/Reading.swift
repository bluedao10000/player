import SwiftUI

struct Destination: View {
  let page: Page
  var body: some View {
    switch page {
    case .episodeRoleplay(let work, let chapter, let title):
      DetailScroll { EpisodeRoleplayEntry(work: work, chapter: chapter, isolated: true) }
        .navigationTitle(title)
    case .exploration(let context):
      ExplorationScreen(context: context)
    case .world(let work, let session):
      RemotePage(path: "works/" + work) { (w: World) in
        let context = ExplorationContext(work: work, title: w.work.title, edition: w.work.edition, session: session)
        ExplorationDetail(context: context) { session in
          Cover(path: w.work.image, title: w.work.title, label: w.work.edition)
          ExplorationEntry(context: context.inSession(session))
          Prose(text: w.premise)
          Links(title: "角色", items: w.characters) { .person(work, $0, session) }
          ForEach(Array(w.stories.enumerated()), id: \.offset) { _, story in
            Links(title: story.title, items: story.chapters) { .chapter(work, $0, nil, session) }
          }
          Links(title: "场景", items: w.scenes) { .scene(work, $0, session) }
          if let setting = w.setting, !setting.isEmpty {
            ReaderSection(title: "世界观") { Prose(text: setting) }
          }
        }.navigationTitle(w.work.title)
      }
    case .person(let work, let slug, let session):
      RemotePage(path: "works/\(work)/characters/\(slug)") { (p: Person) in
        DetailScroll {
          Cover(path: p.person.image, title: p.person.title, label: p.person.subtitle, height: 360)
          ExplorationEntry(context: .init(work: work, title: p.worldTitle ?? p.person.title,
            edition: p.edition ?? "", location: p.person.title, person: p.person.title, session: session))
          if let intro = p.intro { Prose(text: intro) }
          Links(title: "出场章节", items: p.chapters) { .chapter(work, $0, nil, session) }
          Links(title: "相关场景", items: p.scenes) { .scene(work, $0, session) }
        }.navigationTitle(p.person.title)
          .toolbar { WorldMenu(work: work, href: p.person.href, session: session) }
      }
    case .scene(let work, let slug, let session):
      RemotePage(path: "works/\(work)/scenes/\(slug)") { (s: Scene) in
        let context = ExplorationContext(
          work: work, title: s.worldTitle ?? s.scene.title, edition: s.edition ?? "",
          chapter: s.chapter.slug, scene: s.scene.slug, location: s.scene.title, session: session
        )
        ExplorationDetail(context: context) { session in
          Cover(
            path: s.scene.image ?? s.chapter.image, title: s.scene.title, label: s.scene.subtitle)
          Prose(text: s.text)
          EpisodeRoleplayEntry(work: work, chapter: s.chapter.slug)
          ExplorationEntry(context: context.inSession(session))
          NavigationLink(value: Page.chapter(work, s.chapter.slug, s.anchor, session)) {
            Label("回到章节", systemImage: "text.book.closed").frame(maxWidth: .infinity)
          }.buttonStyle(.bordered).tint(sky)
          Links(title: "本幕角色", items: s.cast) { .person(work, $0, session) }
        }.navigationTitle(s.scene.title)
          .toolbar { WorldMenu(work: work, href: s.scene.href, session: session) }

      }
    case .chapter(let work, let slug, let anchor, let session):
      RemotePage(path: "works/\(work)/chapters/\(slug)") { (c: Chapter) in
        Reader(work: work, data: c, initialAnchor: anchor, session: session)
      }
    }
  }
}

struct DetailScroll<Content: View>: View {
  @ViewBuilder let content: Content
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) { content }
        .frame(maxWidth: 760).padding(18).frame(maxWidth: .infinity)
    }
    .background(ink.ignoresSafeArea())
    .buttonStyle(.plain).navigationBarTitleDisplayMode(.inline)
  }
}

struct Links: View {
  let title: String
  let items: [Entry]
  let page: (String) -> Page
  var body: some View {
    if !items.isEmpty {
      ReaderSection(title: title) {
        ForEach(items) { entry in
          NavigationLink(value: page(entry.slug)) {
            EntryRow(title: entry.title, subtitle: entry.subtitle, image: entry.image)
          }.accessibilityIdentifier("entry-" + entry.slug)
        }
      }
    }
  }
}

struct Prose: View {
  let text: String
  var body: some View {
    Text(text).font(.system(.body, design: .serif)).lineSpacing(8)
      .foregroundStyle(starlight)
      .frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
  }
}

private struct ParagraphOffsets: PreferenceKey {
  static let defaultValue: [String: CGFloat] = [:]
  static func reduce(value: inout [String: CGFloat], nextValue: () -> [String: CGFloat]) {
    value.merge(nextValue(), uniquingKeysWith: { _, new in new })
  }
}

struct Reader: View {
  let work: String
  let data: Chapter
  let initialAnchor: String?
  let session: String?
  @Environment(Shelf.self) private var shelf
  @State private var tracking = false
  @State private var current: String?

  private var item: SavedChapter {
    SavedChapter(
      work: work, slug: data.chapter.slug, title: data.chapter.title, worldTitle: data.worldTitle,
      anchor: current,
      href: data.chapter.href,
      percent: 100 * (data.blocks.firstIndex { $0.anchor == current } ?? 0)
        / max(data.blocks.count - 1, 1),
      excerpt: String((data.blocks.first { $0.anchor == current }?.text ?? "").prefix(160)))
  }
  private var saved: Bool { shelf.records.saved.contains { $0.id == item.id } }

  var body: some View {
    GeometryReader { viewport in
      ScrollViewReader { proxy in
        ScrollView {
          VStack(alignment: .leading, spacing: 22) {
            Cover(
              path: data.chapter.image, title: data.chapter.title, label: data.chapter.subtitle,
              height: 240)
            EpisodeRoleplayEntry(work: work, chapter: data.chapter.slug)
            ExplorationEntry(context: .init(
              work: work, title: data.worldTitle, edition: data.edition ?? "",
              chapter: data.chapter.slug, location: data.chapter.title, session: session
            ))
            if let intro = data.chapter.intro { Text(intro).foregroundStyle(sky).font(.headline) }
            ForEach(data.blocks) { block in
              Prose(text: block.text)
                .background(
                  GeometryReader { geo in
                    Color.clear.preference(
                      key: ParagraphOffsets.self,
                      value: [block.key: geo.frame(in: .named("reading")).minY])
                  }
                )
                .id(block.key)
                .accessibilityIdentifier("passage-" + block.key)
              ForEach(data.illustrations.filter { $0.block == block.key }, id: \.image) { pic in
                Artwork(path: pic.image).aspectRatio(1.55, contentMode: .fit).clipShape(
                  .rect(cornerRadius: 15)
                ).accessibilityLabel(pic.name)
              }
            }
            if let branch = data.play {
              NavigationLink {
                StoryBranch(branch: branch, slug: data.chapter.slug)
              } label: {
                Label("进入剧情", systemImage: "sparkles").frame(maxWidth: .infinity)
              }.buttonStyle(EditorialButtonStyle(prominent: true))
            }
            Links(title: "本章场景", items: data.scenes) { .scene(work, $0, session) }
            if let next = data.next {
              NavigationLink(value: Page.chapter(work, next.slug, nil, session)) {
                EntryRow(
                  title: next.title,
                  subtitle: next.subtitle.isEmpty ? "下一篇" : "下一篇 · " + next.subtitle, image: next.image)
              }
            }
          }.frame(maxWidth: 760).padding(18).padding(.bottom, viewport.size.height * 0.6).frame(
            maxWidth: .infinity)
        }
        .coordinateSpace(name: "reading")
        .onPreferenceChange(ParagraphOffsets.self) { positions in
          if tracking { recordPosition(positions) }
        }
        .task {
          let target =
            current ?? initialAnchor
            ?? shelf.records.recent.first(where: { $0.id == item.id })?.anchor
          if let target,
            let block = data.blocks.first(where: {
              $0.anchor == target || $0.anchors.contains(target)
            })
          {
            current = block.anchor
            await Task.yield()
            proxy.scrollTo(block.key, anchor: .top)
          } else {
            current = data.blocks.first?.anchor
          }
          shelf.remember(item)
          tracking = true
        }
        .onDisappear { tracking = false }
      }
    }
    .background(ink.ignoresSafeArea())
    .navigationTitle(data.chapter.title).navigationBarTitleDisplayMode(.inline)
    .buttonStyle(.plain)
    .toolbar {
      ToolbarItemGroup(placement: .topBarTrailing) {
        Button {
          shelf.toggle(item)
        } label: {
          Image(systemName: saved ? "bookmark.fill" : "bookmark")
        }.accessibilityLabel(saved ? "移出书架" : "加入书架")
        WorldMenu(work: work, href: data.chapter.href, session: session)
      }
    }
  }

  private func recordPosition(_ positions: [String: CGFloat]) {
    guard
      let block = data.blocks.last(where: { (positions[$0.key] ?? .infinity) <= 45 })
        ?? data.blocks.first,
      current != block.anchor
    else { return }
    current = block.anchor
    shelf.remember(item)
  }
}

private struct WorldMenu: View {
  let work, href: String
  let session: String?
  var body: some View {
    Menu {
      NavigationLink(value: Page.world(work, session)) { Label("进入作品", systemImage: "books.vertical") }
      if href.hasPrefix("/"), !href.hasPrefix("//"),
        let link = URL(string: href, relativeTo: LibraryAPI.origin)?.absoluteURL
      {
        ShareLink(item: link) { Label("分享网页链接", systemImage: "square.and.arrow.up") }
      }
    } label: {
      Image(systemName: "ellipsis.circle")
    }
    .accessibilityLabel("作品与分享")
  }
}

private struct StoryBranch: View {
  let branch: Branch
  @AppStorage private var selected: Int
  init(branch: Branch, slug: String) {
    self.branch = branch
    _selected = AppStorage(wrappedValue: -1, "folio.branch." + slug)
  }
  var body: some View {
    DetailScroll {
      Artwork(path: branch.image).aspectRatio(1.05, contentMode: .fit).clipShape(
        .rect(cornerRadius: 20))
      Prose(text: branch.scene)
      if branch.options.indices.contains(selected), branch.replies.indices.contains(selected) {
        Text(branch.options[selected]).foregroundStyle(sky)
        Prose(text: branch.replies[selected])
        Button("换个做法") { selected = -1 }.buttonStyle(.bordered)
      } else {
        ForEach(branch.options.indices, id: \.self) { i in
          Button(branch.options[i]) { selected = i }.buttonStyle(.bordered)
        }
      }
    }.navigationTitle("剧情互动")
  }
}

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

@ViewBuilder private func episodeEvidence(_ anchors: [RoleplayEvidence]) -> some View {
  ForEach(anchors) { anchor in
    if let url = anchor.destination { Link(anchor.label, destination: url).tint(sky) }
    if let quote = anchor.quote { Text("原文「" + quote + "」") }
  }
}

@ViewBuilder private func predictionDetails(_ item: RoleplayPrediction) -> some View {
  Text("我为什么这么猜").font(.subheadline.bold())
  Text(item.support)
  Text("不过，有个地方说不通").font(.subheadline.bold())
  Text(item.counterpoint)
  Text("下集留意一下").font(.subheadline.bold())
  Text(item.watch)
}

@ViewBuilder private func pastPredictions(_ items: [RoleplayEpisode.Followup]) -> some View {
  if !items.isEmpty {
    Text("上集猜测回看").font(.headline)
    ForEach(Array(items.enumerated()), id: \.offset) { _, item in
      Text(revealLabel(item.outcome) + (item.prediction.map { " · " + $0.title } ?? ""))
        .font(.subheadline.bold())
      Text(item.reason)
      episodeEvidence(item.evidence)
      if let item = item.prediction { predictionDetails(item) }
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

private struct EpisodeRoleplayEntry: View {
  let work, chapter: String
  var isolated = false
  @Environment(Shelf.self) private var shelf
  @State private var signIn = false

  var body: some View {
    EpisodeRoleplayPanel(work: work, chapter: chapter, isolated: isolated, signIn: $signIn)
      .id(shelf.readerGeneration)
      .sheet(isPresented: $signIn) { DetailScroll { ReaderAccountPanel() } }
  }
}

private struct EpisodeRoleplayPanel: View {
  let work, chapter: String
  let isolated: Bool
  @Binding var signIn: Bool
  @Environment(Shelf.self) private var shelf
  @State private var episode: RoleplayEpisode?
  @State private var chat: RoleplaySession?
  @State private var draft = ""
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
    if let episode {
      ReaderSection(title: "看完这集，找角色聊聊") {
        EpisodeFollowButton(work: work, signIn: $signIn)
        Text("第 \(episode.episode) 集 · " + (episode.status == "aired" ? "已播出" : "待播出"))
          .foregroundStyle(sky)
        if let chat {
          roleButton("换一幕聊聊") { loadEpisode() }
          dialogue(chat)
        } else if episode.watched == true {
          if let notes = episode.editorial?.commentary, !notes.isEmpty { commentary(notes, episode: episode) }
          scenes(episode)
          if let editorial = episode.editorial {
            if let revision = episode.revision {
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
          Text(statusIssue).foregroundStyle(.secondary)
          roleButton("重新加载本集") { reload += 1 }
        } else if episode.status == "aired" && !loading {
          roleButton("我看完了") {
            if shelf.user == nil { signIn = true }
            else { loadEpisode(confirm: true) }
          }.accessibilityIdentifier("roleplay-confirm")
        }
        if busy || loading { ProgressView().accessibilityLabel("请稍候") }
        if let issue { Text(issue).foregroundStyle(.red) }
      }
    } else if let statusIssue {
      Text(statusIssue).foregroundStyle(.secondary)
      roleButton("重新加载本集") { reload += 1 }
    } else if isolated {
      if unavailable {
        Text("这集角色场景暂未开放。").accessibilityIdentifier("roleplay-unavailable")
      } else {
        ProgressView().accessibilityLabel("正在加载本集")
      }
    }
    Color.clear.frame(height: 0).task(id: "\(path)/\(shelf.accountReady)/\(reload)") {
      if shelf.accountReady { await loadStatus() }
    }
  }

  @ViewBuilder private func commentary(_ items: [RoleplayEpisode.Note], episode: RoleplayEpisode) -> some View {
    Text("这一集最想聊的一幕").font(.headline)
    ForEach(Array(items.enumerated()), id: \.offset) { _, note in
      if let hook = note.hook {
        VStack(alignment: .leading, spacing: 8) {
          Text(hook).font(.headline).accessibilityIdentifier("roleplay-commentary-hook")
          if let setup = note.setup { Text(setup) }
          episodeEvidence(note.setupEvidence ?? [])
          if let payoff = note.payoff { Text(payoff) }
          episodeEvidence(note.payoffEvidence ?? note.evidence)
          if let question = note.question,
             let scene = episode.entries?.first(where: { $0.id == note.sceneId }) {
            roleButton(question) { start(scene, prompt: question) }
              .accessibilityIdentifier("roleplay-commentary-question-" + scene.id)
          }
        }
      } else {
        Prose(text: note.text)
        episodeEvidence(note.evidence)
      }
    }
  }

  @ViewBuilder private func scenes(_ episode: RoleplayEpisode) -> some View {
    if !(episode.entries ?? []).isEmpty {
      Text("同人演绎 · 可回看原作").font(.caption).foregroundStyle(.secondary)
    }
    ForEach(episode.entries ?? []) { scene in
      roleButton("找" + scene.characterName + "聊聊") { start(scene, prompt: scene.prompt) }
        .accessibilityIdentifier("roleplay-scene-" + scene.id)
      if let previous = episode.sessions?.first(where: { $0.scene == scene.id }) {
        roleButton("接着上次聊") {
          perform {
            chat = try await read(path + "/sessions/" + previous.id)
            draft = ""
          }
        }
      }
    }
  }

  @ViewBuilder private func dialogue(_ chat: RoleplaySession) -> some View {
    let name = chat.entry?.characterName ?? "旧场景"
    Text(name).font(.headline)
    if let entry = chat.entry {
      Text(entry.identityLabel).font(.subheadline).foregroundStyle(sky)
    }
    if let opening = chat.opening { Prose(text: opening) }
    ForEach(chat.state.turns) { turn in
      if let text = turn.text { Prose(text: "你  " + text) }
      if let answer = turn.answer { Prose(text: name + "  " + answer) }
    }
    if chat.revisionChanged {
      Text("这一幕更新了，重新选一幕聊吧。")
    } else {
      switch chat.state.mode {
      case "acting":
        TextField("想对角色说什么？", text: $draft, axis: .vertical)
          .accessibilityIdentifier("roleplay-question")
        Button("发送") {
          let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
          send("speak", text, recommended: chat.entry?.prompt == text)
        }
          .buttonStyle(EditorialButtonStyle(prominent: true))
          .disabled(busy || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draft.unicodeScalars.count > 1500)
        if !chat.state.turns.contains(where: { $0.text != nil }), let prompt = chat.entry?.prompt, draft.isEmpty {
          roleButton("填入推荐问句") { draft = prompt }
        }
        roleButton("回看这一幕") { send("verify") }
        roleButton("聊聊下集的线索") { send("predict") }
      case "checking":
        Text("刚才那句是角色演绎。")
        if let anchors = chat.evidence, !anchors.isEmpty {
          Text("原片里能找到的是下面这几处。")
          episodeEvidence(anchors)
        } else {
          Text("这一幕还没找到能回看的片段。")
        }
        roleButton("回到" + name) { send("resume") }
      case "analysis":
        if let entries = chat.predictions, !entries.isEmpty { showPredictions(entries) }
        else { Text("我们还没放出对下集的猜想。") }
        roleButton("回到" + name) { send("resume") }
      default:
        Text("这段聊到这里啦。")
      }
      if chat.state.mode != "ended" { roleButton("先聊到这") { send("exit") } }
    }
  }

  private func roleButton(_ title: String, action: @escaping () -> Void) -> some View {
    Button(title, action: action).buttonStyle(EditorialButtonStyle(prominent: false)).disabled(busy)
  }

  @ViewBuilder private func showPredictions(_ items: [RoleplayPrediction]) -> some View {
    ForEach(Array(items.enumerated()), id: \.offset) { _, item in
      Text(item.title).font(.subheadline.bold())
      predictionDetails(item)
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
    let data = try await shelf.call(endpoint, body)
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
      episode = status
      if status.status == "aired" && shelf.user != nil { episode = try await read(path) }
    } catch is CancellationError {
      return
    } catch AccountError.response(404, _, _) {
      episode = nil
      unavailable = true
    } catch {
      guard !Task.isCancelled else { return }
      statusIssue = "这一集的陪聊内容没加载出来。"
    }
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
      episode = if confirm { try await read(path + "/confirm", ["watched": true]) }
      else { try await read(path) }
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
    let reader = accountID
    Task {
      defer { busy = false }
      do {
        try await operation()
        if reader == accountID { attempted = nil }
      } catch is CancellationError {
        return
      } catch AccountError.response(_, "turn_in_progress", _) {
        if reader == accountID { issue = "上一句还没回，等一下再发吧。" }
      } catch AccountError.response(404, _, _), AccountError.response(_, "revision_changed", _) {
        if reader == accountID { issue = "这一幕更新了，重新选一幕聊吧。" }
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
    Button(title, action: action).buttonStyle(EditorialButtonStyle(prominent: false))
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
    Text("上集我的猜想").font(.headline)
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
      VStack(alignment: .leading, spacing: 5) {
        if let guess, guess.closed != true {
          Button {
            selection = index
          } label: {
            Label(item.title, systemImage: selection == index ? "largecircle.fill.circle" : "circle")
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
    }
    if let guess {
      if guess.closed == true {
        Text("下集已经播出，猜想已截止。").foregroundStyle(.secondary)
      } else {
        TextField("想记下什么？（可选）", text: $note, axis: .vertical)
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
        Text("这集还没有和你的猜想相关的揭晓。").foregroundStyle(.secondary)
      }
      ForEach(Array(revealed.enumerated()), id: \.offset) { _, item in
        VStack(alignment: .leading, spacing: 5) {
          Text(revealLabel(item.outcome) + " · " + item.title).font(.subheadline.bold())
          if let note = item.myNote, !note.isEmpty { Text("你当时的理由 · " + note) }
          Text(item.reason)
          episodeEvidence(item.evidence)
        }.accessibilityIdentifier("roleplay-reveal-item")
      }
    } else if revealIssue {
      Text("暂时无法读取你的猜想。").foregroundStyle(.secondary)
      Button("重新加载揭晓") { revealReload += 1 }.buttonStyle(.bordered)
    } else {
      ProgressView().accessibilityLabel("正在加载揭晓")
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
