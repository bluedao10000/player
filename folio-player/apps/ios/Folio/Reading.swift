import SwiftUI

struct Destination: View {
  let page: Page
  let openPage: (Page) -> Void
  var onRecommendationChanged: @MainActor () -> Void = {}
  var openLibrary: @MainActor () -> Void = {}
  var body: some View {
    switch page {
    case .lookup:
      ReaderWebPage(openPage: openPage)
    case .episodeRoleplay(let work, let chapter, let title, let expectedRevision, let selection):
      EpisodeRoleplayEntry(work: work, chapter: chapter, title: title, expectedRevision: expectedRevision,
        selection: selection, onRecommendationChanged: onRecommendationChanged, openLibrary: openLibrary)
        .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
    case .exploration(let context):
      ExplorationScreen(context: context, openPage: openPage, openLibrary: openLibrary)
    case .resumeConversation(let activity, let title):
      if activity.kind == "roleplay", let chapter = activity.chapter {
        EpisodeRoleplayEntry(work: activity.work, chapter: chapter, title: title,
          openLibrary: openLibrary, restoration: activity)
          .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
      } else if activity.kind == "exploration" {
        ExplorationScreen(context: .init(work: activity.work, title: title, edition: "",
          chapter: activity.chapter ?? "", scene: activity.scene ?? "",
          session: activity.sessionId, strictSession: true), openPage: openPage, openLibrary: openLibrary)
      } else {
        DetailScroll {
          Text("这段对话暂时打不开。").foregroundStyle(editorialMuted)
          NavigationLink("查看作品", value: Page.world(activity.work)).frame(minHeight: 44)
          Button("返回书库", action: openLibrary).frame(minHeight: 44)
        }.navigationTitle(title)
      }
    case .guessDetail(let guess, let title):
      ActivityGuessDetail(guess: guess, title: title)
    case .world(let work, let session):
      RemotePage(path: "works/" + work) { (w: World) in
        let context = ExplorationContext(work: work, title: w.work.title, edition: w.work.edition, session: session)
        ExplorationDetail(context: context) {
          Cover(path: w.work.image, title: w.work.title, label: w.work.edition, height: 268)
          if !w.premise.isEmpty { Prose(text: w.premise) }
        } details: {
          Links(title: "角色", items: w.characters) { .person(work, $0, session) }
          ForEach(Array(w.stories.enumerated().reversed()), id: \.offset) { _, story in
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
          Cover(path: p.person.image, title: p.person.title, label: p.person.subtitle, height: 294)
          if let intro = p.intro, !intro.isEmpty { Prose(text: intro) }
          ExplorationEntry(context: .init(work: work, title: p.worldTitle ?? p.person.title,
            edition: p.edition ?? "", location: p.person.title, person: p.person.title, session: session))
          CharacterRoleplayLink(work: work, person: p)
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
        ExplorationDetail(context: context) {
          Cover(path: s.scene.image ?? s.chapter.image, title: s.scene.title,
            label: s.scene.subtitle, height: 222)
          Prose(text: s.text)
        } details: {
          NavigationLink(value: Page.chapter(work, s.chapter.slug, s.anchor, session)) {
            Label("回到章节", systemImage: "text.book.closed")
          }.buttonStyle(EditorialButtonStyle(fullWidth: false))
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

private struct RoleplayLink: View {
  let work, chapter, title: String
  @Environment(Shelf.self) private var shelf
  @Environment(\.openRoleplay) private var openRoleplay
  @State private var available = false

  var body: some View {
    Group {
      if available {
        Button { openRoleplay(.init(work: work, chapter: chapter, title: title), nil) } label: {
          Label("找角色聊", systemImage: "person.bubble").frame(minHeight: 44)
        }.accessibilityIdentifier("chapter-roleplay-entry")
      } else {
        Color.clear.frame(height: 0).task(id: shelf.accountReady) {
          guard shelf.accountReady else { return }
          if let data = try? await shelf.call("roleplay/\(work)/\(chapter)/status"),
             let status = try? JSONDecoder().decode(RoleplayEpisode.self, from: data) {
            available = status.status == "aired"
          }
        }
      }
    }
  }
}

private struct CharacterRoleplayLink: View {
  let work: String
  let person: Person
  @Environment(Shelf.self) private var shelf
  @Environment(\.openRoleplay) private var openRoleplay
  @State private var availableChapter: String?

  var body: some View {
    Group {
      if let availableChapter {
        Button {
          openRoleplay(.init(work: work, chapter: availableChapter, title: person.worldTitle ?? person.person.title,
            selection: .character(person.person.slug)), nil)
        } label: {
          Label("和\(person.person.title)说话", systemImage: "person.bubble")
        }
        .buttonStyle(EditorialButtonStyle(fullWidth: false))
        .accessibilityIdentifier("character-roleplay-entry")
      } else {
        Color.clear.frame(height: 0).accessibilityHidden(true)
          .task(id: shelf.accountReady) { await findAvailableChapter() }
      }
    }
  }

  private func findAvailableChapter() async {
    guard shelf.accountReady else { return }
    let query = [URLQueryItem(name: "character", value: person.person.slug)]
    for chapter in person.chapters.reversed().prefix(8) {
      guard !Task.isCancelled else { return }
      if let data = try? await shelf.call("roleplay/\(work)/\(chapter.slug)/status", query: query),
         let status = try? JSONDecoder().decode(RoleplayEpisode.self, from: data),
         status.status == "aired", status.characterAvailable == true, !Task.isCancelled {
        availableChapter = chapter.slug
        return
      }
    }
  }
}

struct DetailScroll<Content: View>: View {
  @ViewBuilder let content: Content
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 22) { content }
        .frame(maxWidth: 704, alignment: .leading)
        .padding(.horizontal, 18).padding(.top, 10).padding(.bottom, 24)
        .frame(maxWidth: .infinity)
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
        VStack(spacing: 0) {
          ForEach(items) { entry in
            if entry.id != items.first?.id { EditorialDivider(leading: 12) }
            NavigationLink(value: page(entry.slug)) {
              EntryRow(title: entry.title, subtitle: entry.subtitle, image: entry.image)
                .padding(.horizontal, 12)
            }.accessibilityIdentifier("entry-" + entry.slug)
          }
        }.editorialCard(cornerRadius: 14)
      }
    }
  }
}

struct Prose: View {
  let text: String
  @ScaledMetric(relativeTo: .body) private var leading = 8.0

  var body: some View {
    Text(text).font(.system(.body, design: .serif)).lineSpacing(leading)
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

  @State private var showOriginal = false
  private func question(_ text: String, choice: Bool = false) -> some View {
    NavigationLink(value: Page.exploration(.init(work: work, title: data.worldTitle,
      edition: data.edition ?? "", chapter: data.chapter.slug, location: data.chapter.title,
      session: session, initialPrompt: choice ? text + " 这样会怎样？" : text))) {
      HStack {
        Text(text).multilineTextAlignment(.leading)
        Spacer()
        Image(systemName: "arrow.up.right").foregroundStyle(sky)
      }.padding(14).editorialCard(cornerRadius: 15)
    }
  }

  @ViewBuilder private func editorial(_ guide: EditionGuide) -> some View {
    ReaderSection(title: "这集聊什么") {
      ForEach(guide.questions, id: \.self) { question($0) }
    }
    DisclosureGroup("剧情回顾 · 含本集剧透") {
      ForEach(guide.recap, id: \.self) { Prose(text: $0).padding(.top, 12) }
    }.tint(sky)
    Text("角色解读 · 含本集情节").font(.caption).foregroundStyle(sky)
    ReaderSection(title: guide.motiveTitle) { Prose(text: guide.motive) }
    ReaderSection(title: "再看一眼") {
      ForEach(guide.details, id: \.self) { Prose(text: $0) }
      if let text = guide.connection { Prose(text: text) }
    }
    ReaderSection(title: "换成你呢？") {
      ForEach(guide.choices, id: \.self) { question($0, choice: true) }
    }
    Text("AI 辅助编辑与配图 · 角色解读仅供讨论").font(.caption).foregroundStyle(.secondary)
    if let url = URL(string: guide.source), url.scheme == "https", url.host == "bgm.tv" {
      Link("分集资料 ↗", destination: url).foregroundStyle(sky)
    }
    Button(showOriginal ? "收起原文" : "展开原文") { showOriginal.toggle() }.foregroundStyle(sky)
  }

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
            Cover(path: data.chapter.image, title: data.chapter.title,
              label: data.chapter.subtitle, height: 204)
            if let intro = data.chapter.intro, !intro.isEmpty {
              Text(intro).font(.title3.weight(.medium)).foregroundStyle(sky)
            }
            RoleplayLink(work: work, chapter: data.chapter.slug, title: data.worldTitle)
            ExplorationEntry(context: .init(
              work: work, title: data.worldTitle, edition: data.edition ?? "",
              chapter: data.chapter.slug, location: data.chapter.title, session: session
            ))
            if let guide = data.guide {
              editorial(guide)
            }
            ForEach(data.guide == nil || showOriginal || initialAnchor != nil ? data.blocks : []) { block in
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
                Label("选一选，故事会怎么走？", systemImage: "sparkles").frame(maxWidth: .infinity)
              }.buttonStyle(EditorialButtonStyle(prominent: true))
            }
            Links(title: "本章场景", items: data.scenes) { .scene(work, $0, session) }
            if let previous = data.guide?.previous {
              NavigationLink("← 上一集", value: Page.chapter(work, previous, nil, session))
            }
            if let slug = data.guide?.next {
              NavigationLink("下一集 →", value: Page.chapter(work, slug, nil, session))
            } else if let next = data.next {
              NavigationLink(value: Page.chapter(work, next.slug, nil, session)) {
                EntryRow(title: next.title,
                  subtitle: next.subtitle.isEmpty ? "下一篇" : "下一篇 · " + next.subtitle,
                  image: next.image)
                  .padding(.horizontal, 12)
                  .editorialCard(cornerRadius: 14)
              }
            }
          }
          .frame(maxWidth: 648, alignment: .leading)
          .padding(.horizontal, 18).padding(.top, 10)
          .padding(.bottom, viewport.size.height * 0.6)
          .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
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
      NavigationLink(value: Page.world(work, session)) { Label("查看作品目录", systemImage: "books.vertical") }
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
        ConversationReaderLine(text: branch.options[selected])
        Prose(text: branch.replies[selected])
        Button("试试另一个选择") { selected = -1 }.buttonStyle(EditorialButtonStyle(fullWidth: false))
      } else {
        ForEach(branch.options.indices, id: \.self) { i in
          Button(branch.options[i]) { selected = i }.buttonStyle(EditorialButtonStyle())
        }
      }
    }.navigationTitle("剧情互动")
  }
}
