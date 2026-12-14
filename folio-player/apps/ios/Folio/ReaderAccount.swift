import Foundation
import Security
import StoreKit
import SwiftUI

enum AccountError: LocalizedError {
  case message(String)
  case response(status: Int, code: String?, message: String)

  var errorDescription: String? {
    switch self {
    case .message(let value), .response(_, _, let value): value
    }
  }
}

private enum SessionVault {
  static func query(sandbox: Bool, guest: Bool) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "Folio") + ".reader" + (sandbox ? ".sandbox" : ""),
      kSecAttrAccount as String: guest ? "chat-trial" : "session",
    ]
  }
  static func read(sandbox: Bool, guest: Bool = false) -> String? {
    var q = query(sandbox: sandbox, guest: guest)
    q[kSecReturnData as String] = true
    var item: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess, let data = item as? Data
    else { return nil }
    return String(data: data, encoding: .utf8)
  }
  static func write(_ value: String?, sandbox: Bool, guest: Bool = false) throws {
    let query = query(sandbox: sandbox, guest: guest)
    guard let value else {
      let status = SecItemDelete(query as CFDictionary)
      guard status == errSecSuccess || status == errSecItemNotFound else {
        throw AccountError.message("退出登录失败，请重试。")
      }
      return
    }
    let bytes = Data(value.utf8)
    let status = SecItemUpdate(
      query as CFDictionary, [kSecValueData as String: bytes] as CFDictionary)
    if status == errSecItemNotFound {
      var q = query
      q[kSecValueData as String] = bytes
      q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
      if SecItemAdd(q as CFDictionary, nil) == errSecSuccess { return }
    } else if status == errSecSuccess {
      return
    }
    throw AccountError.message("登录状态保存失败，请重试。")
  }
}

struct RemoteRecord: Codable {
  let href, title, work: String
  let anchor, excerpt: String?
  let percent: Int?
  let recordedAt: Int64
  var chapter: SavedChapter? {
    let parts = href.split(separator: "/").map(String.init)
    let world: String
    let slug: String
    if parts.count == 2, parts[0] == "story" {
      world = "tidepost"
      slug = parts[1]
    } else if parts.count == 4, parts[0] == "work", parts[2] == "chapter" {
      world = parts[1]
      slug = parts[3]
    } else {
      return nil
    }
    return SavedChapter(
      work: world, slug: slug, title: title, worldTitle: work, anchor: anchor, href: href,
      percent: percent, excerpt: excerpt, recordedAt: recordedAt)
  }
}
struct ReaderState: Codable {
  let id: String
  let email: String?
  let plan: String
  let pending, wechatLinked: Bool
  let appleLinked, mobileWechatLinked: Bool?
  let bookmarks, positions: [RemoteRecord]
}
struct MemberInfo: Decodable {
  let plan, periodEnd: String
  let periodStart: String?
  let credits: Int
  struct StoreOrder: Decodable, Identifiable {
    let id, plan, purchased_at: String
    let currency: String?
    let price_milli: Int64?
    let refunded: Bool
  }
  let storeOrders: [StoreOrder]?
  let usedMicro: Int64
  struct CreditUsage: Decodable, Identifiable {
    let id, reason, recordedAt: String
    let microcredits: Int64
  }
  let creditUsage: [CreditUsage]?
  struct Plan: Decodable { let id: String; let credits: Int }
  let plans: [Plan]?
}

struct ActivityConversation: Decodable, Hashable, Identifiable, Sendable {
  let kind, work, sessionId: String
  let updatedAt: Int64
  let chapter, scene: String?
  let revision: Int64?
  let episode: Int?
  let characterName: String?

  var id: String {
    kind == "roleplay" ? "\(kind)/\(work)/\(chapter ?? "")/\(sessionId)" : "\(kind)/\(work)/\(sessionId)"
  }
  func page(title: String) -> Page { .resumeConversation(self, title) }
}

struct ActivityGuess: Decodable, Hashable, Identifiable, Sendable {
  let work, chapter: String
  let revision, updatedAt: Int64
  let predictionIndex: Int
  let episode: Int?
  let revealChapter: String?
  let revealEpisode: Int?
  let watched: Bool?

  var id: String { "\(work)/\(chapter)/\(revision)" }
  func page(title: String) -> Page { .guessDetail(self, title) }
}

struct ReaderActivityPage: Decodable {
  let conversations: [ActivityConversation]
  let guesses: [ActivityGuess]
  let nextCursor: String?

  func appending(_ page: Self) -> Self {
    Self(conversations: Self.merge(page.conversations, into: conversations, updatedAt: \.updatedAt),
      guesses: Self.merge(page.guesses, into: guesses, updatedAt: \.updatedAt), nextCursor: page.nextCursor)
  }

  func updated(with fetched: Self, more: Bool) -> Self {
    more ? appending(fetched) : fetched
  }

  static func merge<Item: Identifiable>(
    _ fresh: [Item], into previous: [Item], updatedAt: KeyPath<Item, Int64>
  ) -> [Item] where Item.ID == String {
    var latest: [String: Item] = [:]
    for item in previous + fresh {
      if let existing = latest[item.id], existing[keyPath: updatedAt] > item[keyPath: updatedAt] { continue }
      latest[item.id] = item
    }
    return latest.values.sorted { left, right in
      let leftTime = left[keyPath: updatedAt]
      let rightTime = right[keyPath: updatedAt]
      return leftTime == rightTime ? left.id < right.id : leftTime > rightTime
    }
  }
}

@MainActor @Observable final class Shelf {
  struct Records: Codable {
    var saved: [SavedChapter] = []
    var recent: [SavedChapter] = []
  }
  private struct Write: Codable, Identifiable {
    var id = UUID()
    let item: SavedChapter
    let saved: Bool?
  }
  private struct Cache: Codable {
    var records = Records()
    var writes: [Write] = []
  }
  private(set) var records: Records
  private(set) var user: ReaderState?
  private(set) var member: MemberInfo?
  private(set) var token: String?
  private(set) var readerGeneration = 0
  // Keep the draft across a guest upgrade, but never across a sign-out.
  private(set) var chatLifetime = 0
  private struct GuestGrant: Codable {
    let id, token: String
  }
  private var trial: GuestGrant?
  private var provisioning: Task<Void, Error>?
  var isGuest: Bool { accountReady && token == nil }
  var chatStoragePrefix: String {
    "folio.chat." + (sandbox ? "sandbox." : "") + (user?.id ?? "guest") + "/"
  }
  var chatDraftStoragePrefix: String {
    if let trial, token == nil { return chatStoragePrefix + "trial/" + trial.id + "/" }
    return chatStoragePrefix
  }
  var hasChatIdentity: Bool { user != nil || trial != nil }
  private(set) var weeklyFollows: Set<String>?
  private(set) var activityConversations: [ActivityConversation] = []
  private(set) var activityGuesses: [ActivityGuess] = []
  private(set) var activityLoading = false
  private(set) var activityFailed = false
  var activityHasMore: Bool { activityNextCursor != nil }
  var issue: String?
  private let defaults = UserDefaults.standard
  private var guestKey: String { sandbox ? "folio.native.shelf.v1.sandbox" : "folio.native.shelf.v1" }
  private(set) var sandbox = false
  private(set) var accountReady = false
  private var cache = Cache()
  private var syncing = false
  private var scheduled: Task<Void, Never>?
  private var membershipRequest = 0
  private var weeklyFollowsWrite = 0
  private var changingWeeklyFollows = false
  private var activityNextCursor: String?
  private var activityPageCount = 0
  init() {
    records = Self.restore(Records.self, key: "folio.native.shelf.v1") ?? Records()
  }
  func loadAccountEnvironment() async {
    guard !accountReady else { return }
    #if FOLIO_SANDBOX
    sandbox = true
    #elseif !FOLIO_DEV
    if case .verified(let app) = try? await AppTransaction.shared {
      sandbox = app.environment == .sandbox
    }
    #endif
    records = Self.restore(Records.self, key: guestKey) ?? Records()
    token = SessionVault.read(sandbox: sandbox)
    if token == nil, let stored = SessionVault.read(sandbox: sandbox, guest: true) {
      trial = try? JSONDecoder().decode(GuestGrant.self, from: Data(stored.utf8))
    }
    accountReady = true
  }
  private static func restore<T: Decodable>(_ type: T.Type, key: String) -> T? {
    UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(type, from: $0) }
  }
  private func startTrial() async throws {
    if let provisioning { return try await provisioning.value }
    let request = Task {
      let data = try await call("guest/session", [:])
      let grant = try JSONDecoder().decode(GuestGrant.self, from: data)
      guard isGuest, UUID(uuidString: grant.id) != nil, grant.token.count == 64 else {
        throw AccountError.message("试聊暂时没连上，请重试。")
      }
      let stored = String(decoding: try JSONEncoder().encode(grant), as: UTF8.self)
      try SessionVault.write(stored, sandbox: sandbox, guest: true)
      trial = grant
    }
    provisioning = request
    defer { provisioning = nil }
    try await request.value
  }

  func chatCall(_ path: String, _ body: [String: Any]? = nil, explorationSession: String? = nil,
                query: [URLQueryItem] = [], start: Bool = false,
                whileCurrent: @MainActor () -> Bool = { true }) async throws -> Data {
    let guestRequest = isGuest
    guard whileCurrent() else { throw CancellationError() }
    if guestRequest, trial == nil, start { try await startTrial() }
    try Task.checkCancellation()
    guard whileCurrent(), guestRequest == isGuest, hasChatIdentity else { throw CancellationError() }
    do {
      return try await call(path, body, explorationSession: explorationSession, query: query, useGuest: true)
    } catch AccountError.response(401, nil, _) where guestRequest && isGuest {
      // A quota response has its own code and must not revoke or replace the guest.
      defer { try? SessionVault.write(nil, sandbox: sandbox, guest: true) }
      trial = nil
      readerGeneration += 1
      clearActivity()
      throw AccountError.message("上次试聊已过期，请重新开始。")
    }
  }

  func call(
    _ path: String, _ body: [String: Any]? = nil, explorationSession: String? = nil,
    query: [URLQueryItem] = [], useGuest: Bool = false
  ) async throws -> Data {
    let usedToken = token
    let guest = useGuest && usedToken == nil ? trial : nil
    var req = try readerRequest(path, explorationSession: explorationSession, query: query, useGuest: useGuest)
    req.timeoutInterval = path.hasPrefix("roleplay/") && body != nil ? 42 : 20
    if let body {
      req.httpMethod = "POST"
      req.httpBody = try JSONSerialization.data(withJSONObject: body)
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    let (data, res) = try await URLSession.shared.data(for: req)
    guard let http = res as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    guard token == usedToken, guest == nil || guest?.id == trial?.id else { throw CancellationError() }
    if http.statusCode == 401 && usedToken != nil && !path.hasPrefix("native/link/") { try leave() }
    guard (200..<300).contains(http.statusCode) else {
      let error = (try? JSONSerialization.jsonObject(with: data)) as? [String: String]
      throw AccountError.response(status: http.statusCode, code: error?["code"],
        message: error?["error"] ?? "网络暂时连不上，请稍后重试。")
    }
    return data
  }

  func readerRequest(_ path: String, explorationSession: String?, query: [URLQueryItem] = [],
                     useGuest: Bool) throws -> URLRequest {
    guard accountReady else { throw AccountError.message("账户正在准备，请稍后重试。") }
    let origin = sandbox ? LibraryAPI.sandboxAccounts : LibraryAPI.origin
    let url = origin.appending(path: "ios-account/" + path)
    var req = URLRequest(url: url)
    var queryItems = query
    if let explorationSession { queryItems.append(URLQueryItem(name: "session", value: explorationSession)) }
    if !queryItems.isEmpty, var components = URLComponents(url: url, resolvingAgainstBaseURL: false) {
      components.queryItems = queryItems
      if let selected = components.url { req.url = selected }
    }
    req.httpShouldHandleCookies = false
    let usedToken = token
    let guest = useGuest && usedToken == nil ? trial : nil
    if let usedToken {
      req.setValue("Bearer " + usedToken, forHTTPHeaderField: "Authorization")
    } else if let guest {
      req.setValue(guest.token, forHTTPHeaderField: "X-Guest-Token")
      req.setValue(guest.id, forHTTPHeaderField: "X-Reader-ID")
    }
    if let user { req.setValue(user.id, forHTTPHeaderField: "X-Reader-ID") }
    return req
  }

  func login(_ path: String, body: [String: Any]) async throws {
    let previous = token
    if let provisioning { _ = await provisioning.result }
    guard token == previous else { throw CancellationError() }
    let data = try await call(path, body, useGuest: true)
    if token == nil {
      struct Grant: Decodable { let token: String }
      let value = try JSONDecoder().decode(Grant.self, from: data).token
      guard value.count == 64 else { throw URLError(.cannotParseResponse) }
      try SessionVault.write(value, sandbox: sandbox)
      clearActivity()
      token = value
      trial = nil
      try? SessionVault.write(nil, sandbox: sandbox, guest: true)
    }
    try await refresh()
  }
  func refresh() async throws {
    guard token != nil else { return }
    let updated = try JSONDecoder().decode(ReaderState.self, from: try await call("state"))
    if user?.id != updated.id {
      if user != nil { chatLifetime += 1 }
      cache = Self.restore(Cache.self, key: cacheKey(updated.id)) ?? Cache()
      clearReaderState()
    }
    user = updated
    if !updated.pending {
      records = Records(
        saved: updated.bookmarks.compactMap(\.chapter),
        recent: updated.positions.compactMap(\.chapter))
      for w in cache.writes { apply(w) }
      persist()
      schedule()
    }
    try await refreshMembership()
  }
  func refreshWeeklyFollows() async throws {
    try await updateWeeklyFollows(nil)
  }
  func setWeeklyFollowing(_ work: String, following: Bool) async throws {
    try await updateWeeklyFollows(["work": work, "following": following])
  }
  private func updateWeeklyFollows(_ body: [String: Any]?) async throws {
    guard let reader = user?.id else { throw AccountError.message("登录后可以追番。") }
    struct Result: Decodable { let works: [String] }
    let account = readerGeneration
    if changingWeeklyFollows {
      if body == nil { return }
      throw AccountError.message("正在更新追番，请稍候。")
    }
    if body != nil {
      changingWeeklyFollows = true
      weeklyFollowsWrite += 1
    }
    let version = weeklyFollowsWrite
    defer {
      if body != nil && account == readerGeneration {
        changingWeeklyFollows = false
      }
    }
    let data = try await call("weekly-follows", body)
    let result = try JSONDecoder().decode(Result.self, from: data)
    try Task.checkCancellation()
    if user?.id == reader && account == readerGeneration && version == weeklyFollowsWrite {
      weeklyFollows = Set(result.works)
    }
  }
  private func clearReaderState() {
    readerGeneration += 1
    changingWeeklyFollows = false
    weeklyFollows = nil
    clearActivity()
  }

  func loadActivity(more: Bool = false) async {
    guard accountReady, hasChatIdentity, !activityLoading else { return }
    guard !more || activityNextCursor != nil else { return }
    let owner = readerGeneration
    activityLoading = true
    activityFailed = false
    defer {
      if owner == readerGeneration { activityLoading = false }
    }
    do {
      var cursor = more ? activityNextCursor : nil
      let previous = ReaderActivityPage(conversations: activityConversations, guesses: activityGuesses,
        nextCursor: activityNextCursor)
      let window = more ? 1 : max(1, activityPageCount)
      var fetched = ReaderActivityPage(conversations: [], guesses: [], nextCursor: nil)
      var visited = Set<String>()
      var pageCount = 0
      // Re-fetch the loaded window so removed items disappear. Allow a couple
      // of extra requests if some pages have no available entries.
      for _ in 0..<(window + 2) {
        if let cursor { visited.insert(cursor) }
        let query = cursor.map { [URLQueryItem(name: "cursor", value: $0)] } ?? []
        let data = try await chatCall("activity", query: query)
        try Task.checkCancellation()
        guard owner == readerGeneration else { return }
        let page = try JSONDecoder().decode(ReaderActivityPage.self, from: data)
        fetched = fetched.appending(page)
        cursor = page.nextCursor.flatMap { $0.isEmpty || visited.contains($0) ? nil : $0 }
        if !page.conversations.isEmpty || !page.guesses.isEmpty { pageCount += 1 }
        if cursor == nil || pageCount >= window { break }
      }
      let updated = previous.updated(with: fetched, more: more)
      activityConversations = updated.conversations
      activityGuesses = updated.guesses
      activityPageCount = more ? activityPageCount + pageCount : pageCount
      activityNextCursor = cursor
    } catch {
      if owner == readerGeneration && !Task.isCancelled && !(error is CancellationError) {
        activityFailed = true
      }
    }
  }

  private func clearActivity() {
    activityLoading = false
    activityFailed = false
    activityNextCursor = nil
    activityPageCount = 0
    activityConversations = []
    activityGuesses = []
  }
  func refreshMembership() async throws {
    guard token != nil else { return }
    membershipRequest += 1
    let request = membershipRequest
    let summary = try JSONDecoder().decode(MemberInfo.self, from: try await call("membership"))
    if request == membershipRequest { member = summary }
  }
  func decide(_ merge: Bool) async throws {
    let guest = Self.restore(Records.self, key: guestKey) ?? Records()
    _ = try await call(
      "merge",
      [
        "choice": merge ? "merge" : "skip", "bookmarks": merge ? guest.saved.map(payload) : [],
        "positions": merge ? guest.recent.map(payload) : [],
      ])
    try await refresh()
  }
  func logout() async throws {
    if !cache.writes.isEmpty { try await flush() }
    if token != nil { _ = try await call("logout", [:]) }
    try leave()
  }
  func handleAppleRevocation() async {
    guard user?.appleLinked == true, let active = token else { return }
    _ = try? await call("logout", [:])
    if token == active { try? leave() }
  }

  func deleteAccount(expectedReader: String) async throws {
    guard token != nil, user?.id == expectedReader else { throw CancellationError() }
    let key = cacheKey(expectedReader)
    _ = try await call("native/account/delete", ["confirm": true])
    defaults.removeObject(forKey: key)
    for stored in defaults.dictionaryRepresentation().keys where stored.hasPrefix(chatStoragePrefix) {
      defaults.removeObject(forKey: stored)
    }
    try leave()
  }

  private func leave() throws {
    defer {
      scheduled?.cancel()
      clearReaderState()
      chatLifetime += 1
      token = nil
      user = nil
      member = nil
      cache = Cache()
      records = Self.restore(Records.self, key: guestKey) ?? Records()
    }
    try SessionVault.write(nil, sandbox: sandbox)
  }
  private func cacheKey(_ id: String) -> String { "folio.account." + (sandbox ? "sandbox." : "") + id }
  private func payload(_ item: SavedChapter) -> [String: Any] {
    [
      "href": item.canonical, "title": item.title, "work": item.worldTitle,
      "anchor": item.anchor ?? "",
      "percent": item.percent ?? 0, "excerpt": item.excerpt ?? "",
      "recordedAt": item.recordedAt ?? 1,
    ]
  }
  private func apply(_ w: Write) {
    if let saved = w.saved {
      records.saved.removeAll { $0.id == w.item.id }
      if saved { records.saved.insert(w.item, at: 0) }
    } else {
      records.recent.removeAll { $0.id == w.item.id }
      records.recent.insert(w.item, at: 0)
      records.recent = Array(records.recent.prefix(100))
    }
  }
  func toggle(_ item: SavedChapter) {
    update(item, saved: !records.saved.contains { $0.id == item.id })
  }
  func remember(_ item: SavedChapter) {
    if records.recent.first?.id == item.id && records.recent.first?.anchor == item.anchor { return }
    update(item, saved: nil)
  }
  private func update(_ original: SavedChapter, saved: Bool?) {
    if token != nil && user == nil { return }
    var item = original
    item.recordedAt = Int64(Date().timeIntervalSince1970 * 1000)
    let w = Write(item: item, saved: saved)
    apply(w)
    if let user, !user.pending {
      cache.writes.removeAll { $0.item.id == item.id && ($0.saved == nil) == (saved == nil) }
      cache.writes.append(w)
    }
    persist()
    schedule()
  }
  private func persist() {
    if let user, !user.pending {
      cache.records = records
      if let d = try? JSONEncoder().encode(cache) { defaults.set(d, forKey: cacheKey(user.id)) }
    } else if let d = try? JSONEncoder().encode(records) {
      defaults.set(d, forKey: guestKey)
    }
  }
  private func schedule() {
    guard !cache.writes.isEmpty, !syncing else { return }
    scheduled?.cancel()
    scheduled = Task {
      do {
        try await Task.sleep(for: .milliseconds(300))
        try await flush()
      } catch is CancellationError {} catch { issue = error.localizedDescription }
    }
  }
  func flush() async throws {
    guard !syncing, let owner = user?.id else { return }
    syncing = true
    defer { syncing = false }
    while let w = cache.writes.first, user?.id == owner {
      var body = payload(w.item)
      if let saved = w.saved { body["saved"] = saved }
      _ = try await call(w.saved == nil ? "progress" : "bookmark", body)
      guard user?.id == owner else { return }
      cache.writes.removeAll { $0.id == w.id }
      persist()
    }
  }
}
