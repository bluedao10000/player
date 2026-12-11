import Foundation
import SwiftUI

struct Work: Decodable, Identifiable {
    let slug, title, edition, intro, href: String
    let image: String?
    let companionTopics: [String]?
    let characters, chapters: [Entry]?
    var id: String { slug }
}

struct Entry: Decodable, Identifiable {
    let slug, title, subtitle, href: String
    let intro, image: String?
    let companionTopics: [String]?
    var id: String { slug }
}

struct Catalog: Decodable { let items: [Work] }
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
struct Chapter: Decodable {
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
    private static let imageHosts: Set<String> = ["img.codeiy.com", "img.folio.example"]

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

    static func load<T: Decodable>(_ path: String, as: T.Type = T.self) async throws -> T {
        let url = origin.appending(path: "ios-data/v1/" + path)
        let (data, response) = try await URLSession.shared.data(from: url)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return try JSONDecoder().decode(T.self, from: data)
    }
}

enum Page: Hashable {
    case exploration(ExplorationContext)
    case episodeRoleplay(String, String, String)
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
