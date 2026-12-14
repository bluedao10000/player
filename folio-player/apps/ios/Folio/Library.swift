import Foundation
import SwiftUI

struct Work: Decodable, Identifiable, Sendable {
    let slug, title, edition, intro, href: String
    let image: String?
    let companionTopics: [String]?
    let characters, chapters: [Entry]?
    var id: String { slug }

    var editionYear: Int {
        guard let year = edition.range(of: #"(?<![0-9])(?:19|20)[0-9]{2}(?![0-9])"#, options: .regularExpression)
        else { return 0 }
        return Int(edition[year]) ?? 0
    }

    var isOriginal: Bool { edition.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("原创") }

    var orderedCharacters: [Entry] {
        let indexed = Array((characters ?? []).enumerated())
        let sorted = indexed.sorted { left, right in
            let first = intro.range(of: left.element.title)?.lowerBound ?? intro.endIndex
            let second = intro.range(of: right.element.title)?.lowerBound ?? intro.endIndex
            return first == second ? left.offset < right.offset : first < second
        }
        return sorted.map { $0.element }
    }
}

struct Entry: Decodable, Identifiable, Sendable {
    let slug, title, subtitle, href: String
    let intro, image: String?
    let companionTopics: [String]?
    var id: String { slug }
}

private struct ReaderCatalogKey: EnvironmentKey {
    static let defaultValue: Catalog? = nil
}

extension EnvironmentValues {
    var readerCatalog: Catalog? {
        get { self[ReaderCatalogKey.self] }
        set { self[ReaderCatalogKey.self] = newValue }
    }
}

struct Catalog: Decodable, Sendable {
    let items: [Work]

    var orderedWorks: [Work] {
        let indexed: [(work: Work, year: Int, index: Int)] = items.enumerated().map { index, work in
            (work: work, year: work.editionYear, index: index)
        }
        let sorted = indexed.sorted { left, right in
            if left.year == right.year { return left.index < right.index }
            return left.year > right.year
        }
        return sorted.map { $0.work }
    }

    var featuredWorks: [Work] {
        let ordered = orderedWorks
        guard let lead = ordered.first else { return [] }
        let leadYear = lead.editionYear
        let classic = items.first {
            let year = $0.editionYear
            return $0.slug != lead.slug && !$0.isOriginal && year != 0 && year != leadYear
        }
        let original = items.first(where: \.isOriginal)
        let preferred: [Work?] = [lead, classic, original]
        let candidates = preferred.compactMap { $0 } + ordered
        var seen = Set<String>()
        return Array(candidates.filter { seen.insert($0.slug).inserted }.prefix(3))
    }

    func matchingWorks(_ query: String) -> [Work] {
        items.filter { Catalog.matches(query, in: $0.title, $0.edition) }
    }

    func entryGroups(_ kind: CatalogEntryKind, query: String, work: String?) -> [CatalogGroup] {
        orderedWorks.compactMap { item in
            guard work == nil || work == item.slug else { return nil }
            let entries = kind.entries(in: item).filter {
                Catalog.matches(query, in: $0.title, $0.subtitle, item.title)
            }
            return entries.isEmpty ? nil : CatalogGroup(work: item, entries: entries)
        }
    }

    func artwork(for chapter: SavedChapter) -> String? {
        guard let work = items.first(where: { $0.slug == chapter.work }) else { return nil }
        return work.chapters?.first(where: { $0.slug == chapter.slug })?.image ?? work.image
    }

    private static func matches(_ value: String, in fields: String...) -> Bool {
        let query = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return query.isEmpty || fields.contains { $0.localizedCaseInsensitiveContains(query) }
    }
}

enum CatalogEntryKind {
    case character, chapter

    func entries(in work: Work) -> [Entry] {
        switch self {
        case .character: work.orderedCharacters
        case .chapter: work.chapters ?? []
        }
    }
}

struct CatalogGroup: Identifiable {
    let work: Work
    let entries: [Entry]
    var id: String { work.slug }
}

struct CatalogItem: Identifiable {
    let work: Work
    let entry: Entry
    var id: String { work.slug + "/" + entry.slug }
}
struct Storyline: Decodable { let title: String; let chapters: [Entry] }
struct World: Decodable {
    let work: Work
    let premise: String
    let setting: String?
    let stories: [Storyline]
    let characters, scenes: [Entry]
}
struct Person: Decodable {
    let person: Entry
    let worldTitle, edition: String?
    let intro: String?
    let chapters, scenes: [Entry]
}
struct Scene: Decodable {
    let scene, chapter: Entry
    let text: String
    let anchor: String?
    let cast: [Entry]
    let worldTitle, edition: String?
}
struct Passage: Decodable, Identifiable {
    let key, text: String
    let anchors: [String]
    var id: String { key }
    var anchor: String { anchors.first ?? "reading-" + key }
}
struct Illustration: Decodable { let block, image, name: String }
struct Branch: Decodable {let scene, image: String; let options, replies: [String]}
struct EditionGuide: Decodable {
    let questions, recap, details, choices: [String]
    let motiveTitle, motive, source: String
    let connection, previous, next: String?
}
struct Chapter: Decodable {
    let guide: EditionGuide?
    let play: Branch?
    let worldTitle: String
    let edition: String?
    let chapter: Entry
    let blocks: [Passage]
    let illustrations: [Illustration]
    let scenes: [Entry]
    let next: Entry?
}

enum LibraryAPI {
    private static let imageHosts: Set<String> = ["img.codeiy.com"]

    static let origin: URL = {
        #if FOLIO_DEV
        let fallback = "http://127.0.0.1:4310"
        #else
        let fallback = "https://www.codeiy.com"
        #endif
        if let override = ProcessInfo.processInfo.environment["FOLIO_SITE_URL"],
           let url = URL(string: override), url.host != nil, ["https", "http"].contains(url.scheme) {
            return url
        }
        return URL(string: fallback)!
    }()

    static let sandboxAccounts: URL = {
        #if DEBUG || FOLIO_SANDBOX
        if let override = ProcessInfo.processInfo.environment["FOLIO_SANDBOX_ACCOUNT_URL"],
           let url = URL(string: override), url.scheme == "https", url.host != nil {
            return url
        }
        #endif
        return URL(string: "https://ios-sandbox.codeiy.com")!
    }()

    static func image(_ path: String?) -> URL? {
        guard let path, let url = URL(string: path),
              url.scheme == "https", let host = url.host, imageHosts.contains(host), url.port == nil,
              url.user == nil, url.password == nil, url.fragment == nil,
              url.path.range(of: #"^/i/([a-f0-9]{64}|[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12})$"#,
                             options: .regularExpression) != nil else { return nil }
        return url
    }

    static func originalImage(for url: URL) -> URL? {
        guard image(url.absoluteString) != nil,
              var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let items = parts.queryItems, items.contains(where: { $0.name == "w" }),
              items.allSatisfy({ $0.name == "w" || $0.name == "format" }) else { return nil }
        parts.query = nil
        return parts.url
    }

    static func companionImage(_ path: String) -> URL? {
        let prefix = "/art/companion/"
        if path.hasPrefix(prefix) && path.range(of: #"^/art/companion/[a-f0-9]{64}\.webp$"#,
                                               options: .regularExpression) != nil {
            let digest = path.dropFirst(prefix.count).dropLast(5)
            return origin.appending(path: "reader-auth/companion-art/" + digest + "/thumbnail")
        }
        if let url = image(path) { return url }
        guard path.range(of: #"^/art/[a-zA-Z0-9_./~-]+$"#, options: .regularExpression) != nil,
              !path.contains("..") else { return nil }
        return origin.appending(path: "reader-auth/companion-legacy-art/" + path.dropFirst(5))
    }

    static func load<T: Decodable>(_ path: String, as: T.Type = T.self,
                                  cachePolicy: URLRequest.CachePolicy = .useProtocolCachePolicy,
                                  timeoutInterval: TimeInterval = 60) async throws -> T {
        let url = origin.appending(path: "ios-data/v1/" + path)
        let request = URLRequest(url: url, cachePolicy: cachePolicy, timeoutInterval: timeoutInterval)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return try JSONDecoder().decode(T.self, from: data)
    }
}

enum Page: Hashable {
    case lookup
    case exploration(ExplorationContext)
    case episodeRoleplay(String, String, String, expectedRevision: Int64? = nil, selection: RoleplaySelection = .episode)
    case resumeConversation(ActivityConversation, String)
    case guessDetail(ActivityGuess, String)
    case world(String, String? = nil)
    case person(String, String, String? = nil)
    case chapter(String, String, String? = nil, String? = nil)
    case scene(String, String, String? = nil)
}

struct SavedChapter: Codable, Identifiable {
    let work, slug, title, worldTitle: String
    var anchor: String?
    var href: String? = nil
    var percent: Int? = nil
    var excerpt: String? = nil
    var recordedAt: Int64? = nil
    var canonical: String { href ?? (work == "tidepost" ? "/story/" + slug : "/work/" + work + "/chapter/" + slug) }
    var id: String { work + "/" + slug }
    var page: Page { .chapter(work, slug, anchor) }
}
