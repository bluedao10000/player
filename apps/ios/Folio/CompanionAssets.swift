import CryptoKit
import UIKit

// Same immutable bundles and publish switch as the web companion registry.
struct CompanionManifest: Decodable {
  struct Entry: Decodable, Equatable {
    let workId, characterId, assetVersion, packSha256: String
    let packUrl, atlasUrl, fallbackUrl: String
    let atlasSha256, fallbackSha256: String
    var key: String { workId + "/" + characterId }
  }

  private struct Record: Decodable {
    let entry: Entry?
    init(from decoder: Decoder) throws { entry = try? Entry(from: decoder) }
  }

  private let schemaVersion: Int
  private let enabled: Bool
  private let packs: [String: Record]

  func entry(for key: String) -> Entry? {
    guard schemaVersion == 1, enabled, let entry = packs[key]?.entry, entry.key == key,
          !entry.assetVersion.isEmpty, entry.packSha256.count == 64 else { return nil }
    return entry
  }
}

struct CompanionPack: Decodable {
  struct Display: Decodable {
    let targetHeightPx, minHeightPx, maxHeightPx, narrowCompactAvatarPx: CGFloat
    let frameHeightPx, footPadPx: CGFloat
    let standingHeightPx: CGFloat?
  }
  struct Action: Decodable {
    let tag: String
    let loop: Bool
    let holdLastMs, blinkFrameIndex, organicBlinkMinMs, organicBlinkMaxMs: Int?
    let frameDurationsMs: [Int]
    let travelBodyWidths: CGFloat
    let stridePhaseWeights, travelPhaseWeights: [CGFloat]?
    let anchorOffsets: [[CGFloat]]?
  }
  struct Mapping: Decodable {
    let action, fallbackAction: String
    let stepDistanceBodyWidths: CGFloat?
  }
  struct Mood: Decodable {
    let defaultIntent: String
    let hasDedicatedFrames: Bool
  }
  struct Config: Decodable {
    let schemaVersion: Int
    let workId, characterId, assetVersion, baseFacing, defaultAction: String
    let display: Display
    let actions: [String: Action]
    let intentMap: [String: Mapping]
    let moodMap: [String: Mood]
  }
  struct Atlas: Decodable {
    struct Frame: Decodable {
      struct Rect: Decodable { let x, y, w, h: Int }
      let frame: Rect
      let duration: Int
    }
    struct Tag: Decodable { let name: String; let from, to: Int }
    struct Meta: Decodable {
      struct Size: Decodable { let w, h: Int }
      let size: Size
      let frameTags: [Tag]
    }
    let frames: [Frame]
    let meta: Meta
  }

  let schemaVersion: Int
  let assetKey, assetVersion, packSha256, atlasSha256, fallbackSha256: String
  let atlasUrl, fallbackUrl: String
  let config: Config
  let atlas: Atlas

  func matches(_ entry: CompanionManifest.Entry) -> Bool {
    let size = atlas.meta.size
    let display = config.display
    return schemaVersion == 1 && config.schemaVersion == 1 && assetKey == entry.key &&
      config.workId == entry.workId && config.characterId == entry.characterId &&
      assetVersion == entry.assetVersion && config.assetVersion == assetVersion &&
      packSha256 == entry.packSha256 && atlasSha256 == entry.atlasSha256 &&
      fallbackSha256 == entry.fallbackSha256 && atlasUrl == entry.atlasUrl && fallbackUrl == entry.fallbackUrl &&
      ["left", "right"].contains(config.baseFacing) && (1...8192).contains(display.standingHeightPx ?? display.frameHeightPx) &&
      (1...8192).contains(size.w) && (1...8192).contains(size.h) && size.w * size.h <= 16_777_216 &&
      (1...256).contains(atlas.frames.count) && atlas.frames.allSatisfy {
        let r = $0.frame
        return r.x >= 0 && r.y >= 0 && r.w > 0 && r.h > 0 && r.w <= size.w - r.x && r.h <= size.h - r.y
      } && atlas.meta.frameTags.allSatisfy { $0.from >= 0 && $0.to >= $0.from && $0.to < atlas.frames.count }
      && action(config.defaultAction) != nil
  }

  func action(_ name: String) -> (Action, Atlas.Tag)? {
    guard let action = config.actions[name],
          let tag = atlas.meta.frameTags.first(where: { $0.name == action.tag }) else { return nil }
    return (action, tag)
  }

  func resolve(_ intent: String) -> String {
    guard let mapping = config.intentMap[intent] else { return config.defaultAction }
    return [mapping.action, mapping.fallbackAction].first { action($0) != nil } ?? config.defaultAction
  }
}

struct CompanionAssets {
  let pack: CompanionPack
  let frames: [CGImage]
  let still: CGImage
}

actor CompanionStore {
  static let shared = CompanionStore()
  private static let root = "/published/v1/companions/"
  private static let media = "https://media.codeiy.com"
  private var manifest: (value: CompanionManifest, expires: Date)?

  private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
  }

  private let session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    config.timeoutIntervalForResource = 10
    return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
  }()

  static func url(_ raw: String) -> URL? {
    let path = raw.hasPrefix(media + "/") ? String(raw.dropFirst(media.count)) : raw
    guard !path.contains("..") else { return nil }
    if path.hasPrefix(root), path.range(of: #"^/[a-zA-Z0-9._/-]+\z"#, options: .regularExpression) != nil {
      #if FOLIO_DEV
      if ["127.0.0.1", "localhost", "[::1]"].contains(LibraryAPI.origin.host) {
        return LibraryAPI.origin.appending(path: String(path.dropFirst()))
      }
      #endif
      return URL(string: media + path)
    }
    if raw.range(of: #"^(https://img\.codeiy\.com)?/i/[a-f0-9]{64}\z"#, options: .regularExpression) != nil {
      return URL(string: raw.hasPrefix("/") ? "https://img.codeiy.com" + raw : raw)
    }
    return nil
  }

  private func fetch(_ path: String, maxBytes: Int) async throws -> Data {
    try Task.checkCancellation()
    guard let url = Self.url(path) else { throw URLError(.badURL) }
    let (data, response) = try await session.data(from: url)
    try Task.checkCancellation()
    guard (response as? HTTPURLResponse)?.statusCode == 200, data.count <= maxBytes else {
      throw URLError(.badServerResponse)
    }
    return data
  }

  func entry(for key: String) async throws -> CompanionManifest.Entry? {
    if let manifest, manifest.expires > Date() { return manifest.value.entry(for: key) }
    let data = try await fetch(Self.root + "manifest.json", maxBytes: 4 * 1024 * 1024)
    let value = try JSONDecoder().decode(CompanionManifest.self, from: data)
    manifest = (value, Date().addingTimeInterval(60))
    return value.entry(for: key)
  }

  private func image(_ path: String, digest: String, limit: Int) async throws -> CGImage {
    let data = try await fetch(path, maxBytes: limit * 1024 * 1024)
    guard SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == digest,
          let image = UIImage(data: data)?.cgImage, image.width <= 8192, image.height <= 8192,
          image.width * image.height <= 16_777_216 else { throw URLError(.cannotDecodeContentData) }
    return image
  }

  func load(_ entry: CompanionManifest.Entry) async throws -> CompanionAssets {
    guard Self.url(entry.atlasUrl) != nil, Self.url(entry.fallbackUrl) != nil else { throw URLError(.badURL) }
    let data = try await fetch(entry.packUrl, maxBytes: 1024 * 1024)
    let pack = try JSONDecoder().decode(CompanionPack.self, from: data)
    guard pack.matches(entry), let (_, idle) = pack.action(pack.config.defaultAction) else {
      throw URLError(.cannotParseResponse)
    }
    if let atlas = try? await image(entry.atlasUrl, digest: entry.atlasSha256, limit: 8),
       atlas.width == pack.atlas.meta.size.w, atlas.height == pack.atlas.meta.size.h {
      let frames = pack.atlas.frames.compactMap { item in
        let r = item.frame
        return atlas.cropping(to: CGRect(x: r.x, y: r.y, width: r.w, height: r.h))
      }
      if frames.count == pack.atlas.frames.count {
        return CompanionAssets(pack: pack, frames: frames, still: frames[idle.from])
      }
    }
    let fallback = try await image(entry.fallbackUrl, digest: entry.fallbackSha256, limit: 2)
    return CompanionAssets(pack: pack, frames: [], still: fallback)
  }
}
