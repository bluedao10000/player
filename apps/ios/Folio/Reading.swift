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
        WorkOverview(world: w, session: session)
      }
    case .person(let work, let slug, let session):
      RemotePage(path: "works/\(work)/characters/\(slug)") { (p: Person) in
        DetailScroll {
          HStack(alignment: .center, spacing: 16) {
            Artwork(path: p.person.image, monogram: p.person.title, imageAlignment: .top)
              .frame(width: 98, height: 118).clipShape(.rect(cornerRadius: 20))
            VStack(alignment: .leading, spacing: 6) {
              if let title = p.worldTitle {
                NavigationLink(title, value: Page.world(work, session)).font(.subheadline).foregroundStyle(sky)
              }
              Text(p.person.title).font(.title.bold()).accessibilityAddTraits(.isHeader)
              Text(p.person.subtitle).font(.subheadline).foregroundStyle(editorialMuted)
            }
          }
          CharacterActions(work: work, person: p, session: session)
          if let intro = p.intro, !intro.isEmpty { Prose(text: intro) }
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
  var label = "进入角色对话"
  @Environment(Shelf.self) private var shelf
  @Environment(\.openRoleplay) private var openRoleplay
  @State private var available = false

  var body: some View {
    Group {
      if available {
        Button { openRoleplay(.init(work: work, chapter: chapter, title: title), nil) } label: {
          Label(label, systemImage: "person.bubble").frame(minHeight: 44)
        }.buttonStyle(EditorialButtonStyle(prominent: true)).accessibilityIdentifier("chapter-roleplay-entry")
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

private struct WorkOverview: View {
  let world: World
  let session: String?
  @Environment(Shelf.self) private var shelf
  @Environment(\.readerCatalog) private var catalog
  @State private var newestFirst = true

  var body: some View {
    let work = world.work
    let chapters = world.chapters ?? world.stories.flatMap(\.chapters)
    let film = work.format == "film"
    let descending = newestFirst && !film
    let stories = world.stories.isEmpty ? [Storyline(title: film ? "片段" : "分集", chapters: chapters)] : world.stories
    let recent = shelf.activityConversations.filter { $0.work == work.slug }
    DetailScroll {
      Cover(path: work.image, title: work.title, label: work.edition, height: 202)
      VStack(spacing: 10) {
        if let latest = film ? chapters.first : chapters.last {
          RoleplayLink(work: work.slug, chapter: latest.slug, title: work.title,
            label: film ? "聊这部电影" : latest.episode.map { "聊第 \($0) 集" } ?? "聊最新一集")
        }
        ExplorationEntry(context: .init(work: work.slug, title: work.title, edition: work.edition, session: session))
      }
      if !world.characters.isEmpty {
        ReaderSection(title: "找角色聊聊") {
          ScrollView(.horizontal) {
            ChatPortraits(work: work, people: world.characters, chapters: chapters, session: session)
          }.scrollIndicators(.hidden)
        }
      }
      if !recent.isEmpty {
        ReaderSection(title: "接着聊") {
          ActivityConversationRows(conversations: Array(recent.prefix(3)), catalog: catalog,
            identifierPrefix: "work-conversation-")
        }
      }
      if !world.premise.isEmpty { Text(world.premise).lineLimit(3).foregroundStyle(editorialMuted) }
      if !film && chapters.count > 1 {
        Button(newestFirst ? "最新在前 ↓" : "正序 ↑") { newestFirst.toggle() }
          .font(.subheadline.weight(.medium)).foregroundStyle(sky).frame(minHeight: 44)
          .accessibilityIdentifier("work-episode-order")
      }
      ForEach(Array((descending ? Array(stories.reversed()) : stories).enumerated()), id: \.offset) { _, story in
        Links(title: story.title, items: descending ? Array(story.chapters.reversed()) : story.chapters) {
          .chapter(work.slug, $0, nil, session)
        }
      }
      Links(title: "角色资料", items: world.characters) { .person(work.slug, $0, session) }
    }.navigationTitle(work.title)
  }
}

private struct CharacterActions: View {
  let work: String
  let person: Person
  let session: String?
  @Environment(\.readerCatalog) private var catalog
  @Environment(\.openRoleplay) private var openRoleplay

  var body: some View {
    let source = catalog?.items.first { $0.slug == work }
    let title = person.worldTitle ?? person.person.title
    let people = source?.characters ?? []
    let cast = people.contains { $0.slug == person.person.slug } ? people : people + [person.person]
    let lookup = ChatCast(work: work, title: title, chapters: person.chapters + (source?.chapters ?? []),
      people: cast, showing: [person.person])
    ChatCastLinks(cast: lookup) { routes in
      VStack(spacing: 10) {
        if let route = routes[person.person.slug], let episode = route.episode {
          Button { openRoleplay(route, nil) } label: {
            Label("和\(person.person.title)说话 · 第 \(episode) 集", systemImage: "person.bubble")
          }
          .buttonStyle(EditorialButtonStyle(prominent: true))
          .accessibilityIdentifier("character-roleplay-entry")
        }
        ExplorationEntry(context: .init(work: work, title: title, edition: person.edition ?? "",
          location: person.person.title, person: person.person.title, session: session,
          characterTopics: person.characterTopics, portrait: person.person.image, personSlug: person.person.slug))
        NavigationLink("进入作品对话", value: Page.exploration(.init(work: work, title: title,
          edition: person.edition ?? "", session: session)))
          .font(.subheadline).foregroundStyle(sky).frame(minHeight: 44)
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

struct Reader: View {
  let work: String
  let data: Chapter
  let initialAnchor: String?
  let session: String?
  @Environment(Shelf.self) private var shelf
  private var source: Passage? {
    guard let initialAnchor else { return nil }
    return data.blocks.first { $0.anchor == initialAnchor || $0.anchors.contains(initialAnchor) }
  }

  private var item: SavedChapter {
    let current = source?.anchor ?? shelf.records.recent.first { $0.work == work && $0.slug == data.chapter.slug }?.anchor
    return SavedChapter(
      work: work, slug: data.chapter.slug, title: data.chapter.title, worldTitle: data.worldTitle,
      anchor: current,
      href: data.chapter.href,
      percent: 100 * (data.blocks.firstIndex { $0.anchor == current } ?? 0)
        / max(data.blocks.count - 1, 1),
      excerpt: String((data.blocks.first { $0.anchor == current }?.text ?? "").prefix(160)))
  }
  private var saved: Bool { shelf.records.saved.contains { $0.id == item.id } }

  var body: some View {
    DetailScroll {
      Cover(path: data.chapter.image, title: data.chapter.title,
        label: data.chapter.subtitle, height: 204)
      RoleplayLink(work: work, chapter: data.chapter.slug, title: data.worldTitle)
      ExplorationEntry(context: .init(
        work: work, title: data.worldTitle, edition: data.edition ?? "",
        chapter: data.chapter.slug, location: data.chapter.title, session: session
      ))
      if let intro = data.chapter.intro, !intro.isEmpty {
        Text(intro).font(.title3.weight(.medium)).foregroundStyle(sky)
      }
      if let block = source {
        Prose(text: block.text)
          .accessibilityIdentifier("passage-" + block.key)
        ForEach(data.illustrations.filter { $0.block == block.key }, id: \.image) { pic in
          Artwork(path: pic.image).aspectRatio(1.55, contentMode: .fit).clipShape(
            .rect(cornerRadius: 15)
          ).accessibilityLabel(pic.name)
        }
      }
      Links(title: "本集场景", items: data.scenes) { .scene(work, $0, session) }
      if let next = data.next {
        NavigationLink(value: Page.chapter(work, next.slug, nil, session)) {
          EntryRow(title: next.title,
            subtitle: next.subtitle.isEmpty ? "下一集" : "下一集 · " + next.subtitle,
            image: next.image)
            .padding(.horizontal, 12)
            .editorialCard(cornerRadius: 14)
        }
      }
    }
    .onAppear { shelf.remember(item) }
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
