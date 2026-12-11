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

private struct RoleplayEpisode: Decodable {
  struct Scene: Decodable, Identifiable {
    let id, characterName, label, prompt: String
    let readerIdentity: String?
    var identityLabel: String { readerIdentity.map { "代入" + $0 } ?? "以自己身份" }
  }
  struct Previous: Decodable {
    let id, scene: String
  }
  struct Note: Decodable {
    let text: String
    let evidence: [RoleplayEvidence]
  }
  struct Followup: Decodable {
    let outcome, reason: String
    let prediction: RoleplayPrediction?
    let evidence: [RoleplayEvidence]
    var label: String {
      switch outcome {
      case "confirmed": "已印证"
      case "refuted": "已推翻"
      default: "仍待验证"
      }
    }
  }
  struct Editorial: Decodable {
    let predictions: [RoleplayPrediction]?
    let commentary, facts: [Note]?
    let followups: [Followup]?
  }

  let episode: Int
  let status: String
  let watched: Bool?
  let entries: [Scene]?
  let sessions: [Previous]?
  let editorial: Editorial?
}
private struct RoleplayEvidence: Decodable, Identifiable {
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
private struct RoleplayPrediction: Decodable, Identifiable {
  let title, support, counterpoint, watch: String
  var id: String { title }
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
  @State private var episode: RoleplayEpisode?
  @State private var availabilityChecked = false
  @State private var chat: RoleplaySession?
  @State private var draft = ""
  @State private var issue: String?
  @State private var busy = false
  @State private var signIn = false
  @State private var attempted: (operation: String, id: String)?

  private var path: String { "roleplay/\(work)/\(chapter)" }
  private var accountID: String { shelf.user?.id ?? "" }

  var body: some View {
    if let episode {
      ReaderSection(title: "看完这集，找角色聊聊") {
        Text("第 \(episode.episode) 集 · " + (episode.status == "aired" ? "已播出" : "待播出"))
          .foregroundStyle(sky)
        if episode.status == "aired" && episode.watched != true {
          roleButton("我看完本集了") {
            if shelf.user == nil { signIn = true }
            else { loadEpisode(confirm: true) }
          }
        }
        if let chat {
          roleButton("返回场景列表") { loadEpisode() }
          dialogue(chat)
        } else if episode.watched == true {
          ForEach(episode.entries ?? []) { scene in
            Text(scene.characterName + " · " + scene.label + " · " + scene.identityLabel + " · 同人演绎")
            roleButton(scene.prompt) {
              perform {
                let body = ["id": requestID("scene/" + scene.id), "scene": scene.id,
                            "readerIdentity": scene.readerIdentity ?? ""]
                chat = try await read(path + "/sessions", body)
              }
            }
            if let previous = episode.sessions?.first(where: { $0.scene == scene.id }) {
              roleButton("打开上次对话") {
                perform { chat = try await read(path + "/sessions/" + previous.id) }
              }
            }
          }
          if let editorial = episode.editorial {
            if let entries = editorial.predictions, !entries.isEmpty {
              Text("下集怎么走").font(.headline)
              predictions(entries)
            }
            if let notes = editorial.commentary, !notes.isEmpty {
              Text("这一幕为什么过不去").font(.headline)
              passages(notes)
            }
            if let notes = editorial.facts, !notes.isEmpty {
              Text("已播事实").font(.headline)
              passages(notes)
            }
            if let followups = editorial.followups, !followups.isEmpty {
              Text("上集猜测回看").font(.headline)
              ForEach(Array(followups.enumerated()), id: \.offset) { _, item in
                Text(item.label + (item.prediction.map { " · " + $0.title } ?? "")).font(.subheadline)
                Text(item.reason)
                evidence(item.evidence)
                if let prior = item.prediction { predictions([prior]) }
              }
            }
          }
        }
        if busy { ProgressView().accessibilityLabel("请稍候") }
        if let issue { Text(issue).foregroundStyle(.red) }
      }
      .sheet(isPresented: $signIn) { DetailScroll { ReaderAccountPanel() } }
    } else if isolated {
      if availabilityChecked {
        Text("这集角色场景暂未开放。").accessibilityIdentifier("roleplay-unavailable")
      } else {
        ProgressView().accessibilityLabel("正在加载本集")
      }
    }
    Color.clear.frame(height: 0).task(id: path + "/" + accountID) {
      chat = nil
      episode = nil
      availabilityChecked = false
      issue = nil
      attempted = nil
      defer { if !Task.isCancelled { availabilityChecked = true } }
      if let status: RoleplayEpisode = try? await read(path + "/status") {
        guard !Task.isCancelled else { return }
        episode = status
        if status.status == "aired" && shelf.user != nil {
          let watched: RoleplayEpisode? = try? await read(path)
          if !Task.isCancelled, let watched { episode = watched }
        }
      }
    }
  }

  @ViewBuilder private func dialogue(_ chat: RoleplaySession) -> some View {
    let name = chat.entry?.characterName ?? "旧场景"
    Text(name).font(.headline)
    if let entry = chat.entry {
      Text(entry.label + " · " + entry.identityLabel + " · 同人演绎").foregroundStyle(sky)
    }
    if let opening = chat.opening { Prose(text: opening) }
    ForEach(chat.state.turns) { turn in
      if let text = turn.text { Prose(text: "你  " + text) }
      if let answer = turn.answer { Prose(text: name + "  " + answer) }
    }
    if chat.revisionChanged {
      Text("这个场景已有调整。请返回本集选择场景。")
    } else {
      switch chat.state.mode {
      case "acting":
        TextField("想对角色说什么？", text: $draft, axis: .vertical)
          .accessibilityIdentifier("roleplay-question")
        Button("发送") { send("speak", draft.trimmingCharacters(in: .whitespacesAndNewlines)) }
          .buttonStyle(EditorialButtonStyle(prominent: true))
          .disabled(busy || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draft.count > 1500)
        if !chat.state.turns.contains(where: { $0.text != nil }), let prompt = chat.entry?.prompt {
          roleButton(prompt) { send("speak", prompt, recommended: true) }
        }
        roleButton("查看依据") { send("verify") }
        roleButton("分析下集") { send("predict") }
      case "checking":
        Text("刚才的角色对白是同人演绎。可回看以下已播场景。")
        if let anchors = chat.evidence, !anchors.isEmpty { evidence(anchors) }
        else { Text("本场景暂未提供可回看的依据。") }
        roleButton("回到" + name) { send("resume") }
      case "analysis":
        if let entries = chat.predictions, !entries.isEmpty { predictions(entries) }
        else { Text("本集暂未发布下集推测。") }
        roleButton("回到" + name) { send("resume") }
      default:
        Text("对话已结束。")
      }
      if chat.state.mode != "ended" { roleButton("结束对话") { send("exit") } }
    }
  }

  private func roleButton(_ title: String, action: @escaping () -> Void) -> some View {
    Button(title, action: action).buttonStyle(EditorialButtonStyle(prominent: false)).disabled(busy)
  }

  @ViewBuilder private func evidence(_ anchors: [RoleplayEvidence]) -> some View {
    ForEach(anchors) { anchor in
      if let url = anchor.destination { Link(anchor.label, destination: url).tint(sky) }
      if let quote = anchor.quote { Text("原文「" + quote + "」") }
    }
  }

  @ViewBuilder private func predictions(_ items: [RoleplayPrediction]) -> some View {
    ForEach(items) { item in
      Text(item.title).font(.subheadline.bold())
      Text("支持  " + item.support)
      Text("反证  " + item.counterpoint)
      Text("下集观察点  " + item.watch)
    }
  }

  @ViewBuilder private func passages(_ items: [RoleplayEpisode.Note]) -> some View {
    ForEach(Array(items.enumerated()), id: \.offset) { _, note in
      Prose(text: note.text)
      evidence(note.evidence)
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
    return try JSONDecoder().decode(Value.self, from: data)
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
      } catch let error as AccountError {
        if reader == accountID { issue = error.localizedDescription }
      } catch {
        if reader == accountID { issue = "角色对话暂时不可用，请重试。" }
      }
    }
  }
}
