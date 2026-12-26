import CryptoKit
import SwiftUI

// Published scenes may use a cast alias instead of the public character slug.
struct ChatCast: Equatable {
  struct Chapter: Equatable {
    let slug: String
    let episode: Int?
  }

  let work: String
  let title: String
  let chapters: [Chapter]
  let ids: [String: String]
  let revision: Int64?

  init(work: String, title: String, chapters: [Entry], people: [Entry],
       showing: [Entry], latest: LatestEpisodeRelease.Recommendation? = nil) {
    self.work = work
    self.title = title
    revision = latest?.revision
    var seen = Set<String>()
    var ordered = [Chapter]()
    if let item = latest?.episode, item.work == work {
      ordered.append(Chapter(slug: item.chapter, episode: item.episode))
      seen.insert(item.chapter)
    }
    for chapter in chapters.reversed() where seen.insert(chapter.slug).inserted {
      ordered.append(Chapter(slug: chapter.slug, episode: chapter.episode))
      if ordered.count == 12 { break }
    }
    self.chapters = ordered
    let visible = Set(showing.map(\.slug))
    ids = Self.identities(people).filter { visible.contains($0.value) }
  }

  static func identities(_ people: [Entry]) -> [String: String] {
    let names = Dictionary(grouping: people, by: \.title)
    let unique = Dictionary(grouping: people, by: \.slug).filter {
      $0.value.count == 1 && $0.key.range(of: #"^[a-z0-9][a-z0-9_-]{0,159}\z"#, options: .regularExpression) != nil
    }
    var ids = unique.mapValues { $0[0].slug }
    var aliases: [String: [String]] = [:]
    for person in people where ids[person.slug] != nil && !person.title.isEmpty && names[person.title]?.count == 1 {
      let digest = SHA256.hash(data: Data(person.title.utf8)).prefix(6)
      let alias = "cast-" + digest.map { String(format: "%02x", $0) }.joined()
      aliases[alias, default: []].append(person.slug)
    }
    for (alias, owners) in aliases where owners.count == 1 && ids[alias] == nil { ids[alias] = owners[0] }
    return ids
  }

  @MainActor
  func resolve(using shelf: Shelf, update: ([String: RoleplayLaunch]) -> Void) async {
    var routes: [String: RoleplayLaunch] = [:]
    for chapter in chapters {
      let remaining = ids.compactMap { routes[$0.value] == nil ? $0.key : nil }.sorted()
      guard !remaining.isEmpty, !Task.isCancelled else { return }
      guard chapter.slug.range(of: #"^[a-z0-9][a-z0-9_-]{0,159}\z"#, options: .regularExpression) != nil else { continue }
      for start in stride(from: 0, to: remaining.count, by: 100) {
        let batch = remaining[start...].prefix(100)
        let query = [URLQueryItem(name: "characters", value: batch.joined(separator: ","))]
        do {
          let data = try await shelf.call("roleplay/\(work)/\(chapter.slug)/status", query: query)
          guard !Task.isCancelled else { return }
          let status = try JSONDecoder().decode(RoleplayEpisode.self, from: data)
          guard let scope = EpisodeWatchScope(work: work, chapter: chapter.slug, status: status),
                chapter.episode == nil || chapter.episode == scope.episode else { continue }
          let previousCount = routes.count
          for id in status.characters ?? [] where batch.contains(id) {
            guard let slug = ids[id], routes[slug] == nil else { continue }
            routes[slug] = .init(work: work, chapter: chapter.slug, title: title, episode: scope.episode,
              revision: scope.revision, selection: .character(id))
          }
          if routes.count > previousCount { update(routes) }
        } catch AccountError.response(404, _, _) {
          continue
        } catch { return }
      }
    }
  }
}

struct ChatCastLinks<Content: View>: View {
  let cast: ChatCast
  @ViewBuilder let content: ([String: RoleplayLaunch]) -> Content
  @Environment(Shelf.self) private var shelf
  @State private var routes: [String: RoleplayLaunch] = [:]

  var body: some View {
    content(routes)
      .task(id: shelf.accountReady ? cast : nil) {
        routes = [:]
        guard shelf.accountReady else { return }
        await cast.resolve(using: shelf) { routes = $0 }
      }
  }
}

struct ChatPortraits: View {
  let work: Work
  let people: [Entry]
  let chapters: [Entry]
  var latest: LatestEpisodeRelease.Recommendation?
  var selection: [Entry]?
  var session: String?
  @Environment(\.openRoleplay) private var openRoleplay
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let visible = selection.map { Array($0.prefix(2)) } ?? people
    ChatCastLinks(cast: ChatCast(work: work.slug, title: work.title, chapters: chapters,
      people: people, showing: visible, latest: latest)) { links in
      HStack(alignment: .top, spacing: 8) {
        ForEach(visible) { person in
          let profile = Page.person(work.slug, person.slug, session)
          if let route = links[person.slug], let episode = route.episode {
            Button { openRoleplay(route, nil) } label: {
              portrait(person, caption: "聊第 \(episode) 集", live: true)
            }
            .accessibilityLabel("和\(person.title)聊《\(work.title)》第 \(episode) 集")
            .accessibilityIdentifier("chat-cast-\(work.slug)-\(person.slug)")
            .contextMenu {
              NavigationLink("了解角色", value: profile)
            }
          } else {
            NavigationLink(value: profile) {
              portrait(person, caption: selection == nil ? "了解角色" : work.title, live: false)
            }.accessibilityIdentifier("cast-profile-\(work.slug)-\(person.slug)")
          }
        }
      }
    }
  }

  private func portrait(_ person: Entry, caption: String, live: Bool) -> some View {
    VStack(spacing: 4) {
      Artwork(path: person.image, monogram: person.title, imageAlignment: .top)
        .frame(width: 60, height: 60).clipShape(Circle()).padding(3)
        .overlay(Circle().strokeBorder(live ? LinearGradient(colors: [sakura, sky], startPoint: .topLeading,
          endPoint: .bottomTrailing) : LinearGradient(colors: [hairline], startPoint: .top, endPoint: .bottom),
          lineWidth: live ? 2 : 1))
        .overlay(alignment: .bottomTrailing) {
          if live {
            Image(systemName: "bubble.left.fill").font(.caption2.bold()).foregroundStyle(ink)
              .frame(width: 20, height: 20).background(sakura, in: Circle()).accessibilityHidden(true)
          }
        }
      Text(person.title).font(.subheadline.weight(.semibold)).foregroundStyle(starlight)
      Text(caption).font(.caption).monospacedDigit().foregroundStyle(live ? sky : editorialMuted)
    }
    .lineLimit(1).frame(width: textSize.isAccessibilitySize ? 154 : 86)
    .contentShape(Rectangle())
  }
}
