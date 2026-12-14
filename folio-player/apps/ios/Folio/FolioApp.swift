import AuthenticationServices
import StoreKit
import SwiftUI

@main
struct FolioApp: App {
  @State private var shelf = Shelf()
  @State private var store = StoreMembership()
  @State private var tab: FolioTab = .discover
  @State private var tabPaths: [FolioTab: [Page]] = [:]
  @State private var directorySection: DirectorySection = .works
  @State private var directoryQuery = ""
  @State private var activityFilter: ActivityFilter = .all
  @State private var catalog: ContentLoad<Catalog> = .loading
  @State private var catalogAttempt = 0
  @State private var catalogRequest: Task<Catalog, Error>?
  @State private var latestUpdates = LatestUpdates()
  @Environment(\.scenePhase) private var phase

  private struct ActivityRefreshKey: Equatable {
    let phase: ScenePhase
    let ready: Bool
    let readerGeneration: Int
    let hasIdentity: Bool
  }

  private var activityRoot: FolioTab? {
    guard tab == .discover || tab == .conversations, tabPaths[tab]?.isEmpty != false else { return nil }
    return tab
  }

  var body: some SwiftUI.Scene {
    WindowGroup {
      TabView(selection: $tab) {
        ForEach(FolioTab.allCases, id: \.self) { section in
          NavigationStack(path: path(for: section)) {
            root(section)
              .navigationDestination(for: Page.self) { page in
                Destination(page: page, openPage: { tabPaths[section, default: []].append($0) },
                  onRecommendationChanged: { latestUpdates.invalidate() },
                  openLibrary: { openDirectory(.works) })
                  .toolbar(.visible, for: .navigationBar)
                  .tint(page.isConversation ? starlight : sakura)
              }
          }
          // One owner for every depth, including a reading page pushed from the source sheet.
          .toolbar(tabPaths[section]?.last?.isConversation == true ? .hidden : .visible, for: .tabBar)
          .tabItem { Label(section.title, systemImage: section.icon) }
          .tag(section)
        }
      }
        .environment(\.readerCatalog, catalog.value)
        .environment(shelf).environment(store).tint(sakura).preferredColorScheme(.dark)
        .task(id: catalogAttempt) { await loadCatalog() }
        .task(id: phase) {
          await shelf.loadAccountEnvironment()
          if phase == .active && shelf.token != nil {
            do {
              try await shelf.flush()
              try await shelf.refresh()
            } catch { shelf.issue = error.localizedDescription }
          }
        }
        .task(id: ActivityRefreshKey(phase: phase, ready: shelf.accountReady,
          readerGeneration: shelf.readerGeneration, hasIdentity: shelf.hasChatIdentity)) {
          if phase == .active && shelf.accountReady { await shelf.loadActivity() }
        }
        .onChange(of: activityRoot) { _, root in
          guard root != nil, phase == .active, shelf.accountReady else { return }
          Task { await shelf.loadActivity() }
        }
        .onChange(of: shelf.chatLifetime) { clearActivityPaths() }
        .onChange(of: shelf.readerGeneration) {
          if shelf.isGuest && !shelf.hasChatIdentity { clearActivityPaths() }
        }
        .onChange(of: shelf.user?.id) { previous, _ in
          if previous != nil { clearActivityPaths() }
        }
        .task(id: shelf.user?.id) { await store.observe(shelf) }
        .onReceive(NotificationCenter.default.publisher(
          for: ASAuthorizationAppleIDProvider.credentialRevokedNotification)) { _ in
          Task { await shelf.handleAppleRevocation() }
        }
        .onOpenURL { url in
          if !openRoleplayInvite(url) { WechatLogin.shared.handle(url) }
        }
        .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
          if activity.webpageURL.map({ openRoleplayInvite($0) }) != true {
            WechatLogin.shared.handle(activity)
          }
        }
        #if FOLIO_DEV
        .task {
          if let value = ProcessInfo.processInfo.environment["FOLIO_ROLEPLAY_TEST_LINK"],
             let url = URL(string: value) {
            _ = openRoleplayInvite(url)
          }
        }
        #endif
        .alert(
          "读者账户",
          isPresented: Binding(get: { shelf.issue != nil }, set: { if !$0 { shelf.issue = nil } })
        ) {
          Button("好") { shelf.issue = nil }
        } message: {
          Text(shelf.issue ?? "")
        }
    }
  }

  @ViewBuilder private func root(_ section: FolioTab) -> some View {
    switch section {
    case .discover:
      DiscoverHome(catalog: catalog, isVisible: tab == .discover && (tabPaths[.discover]?.isEmpty ?? true),
        latestUpdates: latestUpdates, retryCatalog: retryCatalog,
        refreshCatalog: { await loadCatalog(force: true) }, openDirectory: openDirectory,
        openProfile: { openRoot(.me) }, openActivity: openActivity) { page in
        tabPaths[.discover, default: []].append(page)
      }
      .toolbar(.hidden, for: .navigationBar)
    case .library:
      DirectoryView(section: $directorySection, query: $directoryQuery, catalog: catalog, retry: retryCatalog)
        .navigationTitle("书库")
    case .conversations:
      ActivityHub(filter: $activityFilter, catalog: catalog.value, openDiscovery: { openRoot(.discover) })
    case .me:
      MyShelf(catalog: catalog.value, openWorks: { openDirectory(.works) },
        openStories: { openDirectory(.stories) }, openActivity: openActivity)
    }
  }

  private func path(for section: FolioTab) -> Binding<[Page]> {
    Binding(get: { tabPaths[section] ?? [] }, set: { tabPaths[section] = $0 })
  }

  private func openRoot(_ section: FolioTab) {
    tabPaths[section] = []
    tab = section
  }

  private func openDirectory(_ section: DirectorySection) {
    directorySection = section
    directoryQuery = ""
    openRoot(.library)
  }

  private func openActivity() {
    activityFilter = .all
    openRoot(.conversations)
  }

  private func openRoleplayInvite(_ url: URL) -> Bool {
    guard let invite = RoleplayInvite(url: url) else { return false }
    let title = catalog.value?.items.first(where: { $0.slug == invite.work })?.title ?? "本集角色对话"
    if case .episodeRoleplay(_, _, _, _, .invitation(let shown)) = tabPaths[tab]?.last, shown == invite {
      return true
    }
    tabPaths[tab, default: []].append(.episodeRoleplay(invite.work, invite.chapter, title,
      selection: .invitation(invite)))
    return true
  }

  private func clearActivityPaths() {
    for section in FolioTab.allCases {
      guard let path = tabPaths[section],
        let sensitive = path.firstIndex(where: \.isPrivateActivity)
      else { continue }
      tabPaths[section] = Array(path.prefix(upTo: sensitive))
    }
    activityFilter = .all
  }

  private func retryCatalog() {
    catalog = .loading
    catalogAttempt += 1
  }

  private func loadCatalog(force: Bool = false) async {
    if let catalogRequest {
      _ = await catalogRequest.result
      return
    }
    guard force || catalog.isLoading else { return }
    let request = Task { try await LibraryAPI.load("discovery", as: Catalog.self) }
    catalogRequest = request
    let result = await request.result
    catalogRequest = nil
    switch result {
    case .success(let value): catalog = .ready(value)
    case .failure:
      if catalog.value == nil { catalog = .failed }
    }
  }
}

private extension Page {
  var isConversation: Bool {
    switch self {
    case .exploration, .episodeRoleplay, .resumeConversation: true
    default: false
    }
  }

  var isPrivateActivity: Bool {
    switch self {
    case .resumeConversation, .guessDetail: true
    default: false
    }
  }
}

enum FolioTab: CaseIterable, Hashable {
  case discover, library, conversations, me

  var title: String {
    switch self {
    case .discover: "发现"
    case .library: "书库"
    case .conversations: "对话"
    case .me: "我的"
    }
  }

  var icon: String {
    switch self {
    case .discover: "safari"
    case .library: "books.vertical"
    case .conversations: "bubble.left.and.bubble.right"
    case .me: "person.crop.circle"
    }
  }
}


enum ContentLoad<Value> {
  case loading, ready(Value), failed

  var value: Value? {
    if case .ready(let value) = self { return value }
    return nil
  }

  var isLoading: Bool {
    if case .loading = self { return true }
    return false
  }
}

struct MyShelf: View {
  let catalog: Catalog?
  let openWorks: () -> Void
  let openStories: () -> Void
  let openActivity: () -> Void
  @Environment(Shelf.self) private var shelf
  @Environment(StoreMembership.self) private var store
  @State private var presentedSheet: ProfileSheet?
  @State private var moreReading = false
  @State private var manageSubscriptions = false
  @State private var pendingManageSubscriptions = false
  @State private var confirmSignOut = false
  @State private var signingOut = false
  @State private var restoreMessage: String?
  @State private var confirmDeletion = false
  @State private var deletionTarget: String?
  @State private var deleting = false
  @State private var accountDeleted = false
  @State private var appleAuthorizationWasLinked = false

  private enum ProfileSheet: Hashable, Identifiable {
    case membership, credits, account(String)
    var id: Self { self }
  }

  private var reader: ReaderState? {
    guard let reader = shelf.user, !reader.pending else { return nil }
    return reader
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        if let reader {
          MembershipHero(reader: reader, openMembership: { presentedSheet = .membership },
            openCredits: { presentedSheet = .credits })
        } else {
          ReaderAccountPanel()
        }
        if accountDeleted && shelf.user == nil {
          VStack(alignment: .leading, spacing: 6) {
            Text("账户已删除。").font(.subheadline.weight(.semibold))
            if appleAuthorizationWasLinked {
              Link("在 Apple 账户中管理登录授权", destination: URL(string: "https://account.apple.com/")!)
                .font(.footnote)
            }
          }
          .padding(14)
          .frame(maxWidth: .infinity, alignment: .leading)
          .editorialCard()
        }
        if let latest = shelf.records.recent.first {
          continueReading(latest)
        } else {
          emptyReading
        }
        Button(action: openActivity) {
          EditorialRow(title: "我的对话", icon: "bubble.left.and.bubble.right",
            detail: "回看对话和猜想")
        }
        .buttonStyle(.plain)
        .editorialCard()
        .accessibilityIdentifier("profile-conversations")
        bookshelf
        settings
      }
      .frame(maxWidth: 760)
      .padding(.horizontal, 18).padding(.top, 6).padding(.bottom, 36)
      .frame(maxWidth: .infinity)
    }
    .navigationTitle("我的")
    .navigationBarTitleDisplayMode(.large)
    .background(ink.ignoresSafeArea())
    .sheet(item: $presentedSheet, onDismiss: {
      if pendingManageSubscriptions {
        pendingManageSubscriptions = false
        manageSubscriptions = true
      }
    }) { sheet in
      switch sheet {
      case .membership:
        MembershipSheet(onManageSubscriptions: {
          pendingManageSubscriptions = true
          presentedSheet = nil
        })
      case .credits: CreditsSheet()
      case .account(let readerID): AccountLinkingSheet(readerID: readerID)
      }
    }
    .manageSubscriptionsSheet(isPresented: $manageSubscriptions)
    .onChange(of: shelf.user?.id) {
      if shelf.user != nil {
        accountDeleted = false
        appleAuthorizationWasLinked = false
      }
      pendingManageSubscriptions = false
      presentedSheet = nil
      moreReading = false
      restoreMessage = nil
    }
  }

  private func continueReading(_ latest: SavedChapter) -> some View {
    ReaderSection(title: "继续阅读") {
      NavigationLink(value: latest.page) {
        FeaturedReadingCard(item: latest, cover: catalog?.artwork(for: latest))
      }
      .accessibilityLabel(latest.title)
      .accessibilityValue(readingDetail(latest))
      .accessibilityIdentifier("continue-reading")
      .buttonStyle(.plain)

      let previous = shelf.records.recent.dropFirst()
      if !previous.isEmpty {
        VStack(spacing: 0) {
          Button {
            moreReading.toggle()
          } label: {
            EditorialRow(title: "更多阅读记录", icon: "clock", detail: "\(previous.count) 篇",
              detailAtTrailingEdge: true,
              accessory: moreReading ? "chevron.up" : "chevron.down")
          }
          .buttonStyle(.plain)
          .accessibilityValue(moreReading ? "已展开" : "已折叠")
          if moreReading {
            ForEach(previous) { item in
              EditorialDivider(leading: 56)
              NavigationLink(value: item.page) {
                EditorialRow(title: item.title, icon: "book", detail: readingDetail(item))
              }
              .accessibilityLabel(item.title)
              .accessibilityValue(readingDetail(item))
              .accessibilityIdentifier("continue-\(item.id)")
              .buttonStyle(.plain)
            }
          }
        }
        .editorialCard()
      }
    }
  }

  private var emptyReading: some View {
    ReaderSection(title: "继续阅读") {
      VStack(alignment: .leading, spacing: 7) {
        Text("还没有阅读记录").font(.system(.title3, design: .serif, weight: .semibold))
        Text("打开任意章节，下次就能从这里接着读。").font(.subheadline).foregroundStyle(.secondary)
        Button(action: openWorks) {
          Label("去挑作品", systemImage: "arrow.right").labelStyle(.titleAndIcon)
        }
        .buttonStyle(EditorialButtonStyle(prominent: true))
      }
      .padding(16)
      .frame(maxWidth: .infinity, alignment: .leading)
      .editorialCard()
    }
  }

  private var bookshelf: some View {
    let saved = shelf.records.saved
    return ReaderSection(title: "我的书架", count: saved.isEmpty ? nil : saved.count) {
      if saved.isEmpty {
        HStack(alignment: .top, spacing: 12) {
          EditorialIcon(name: "bookmark.fill", size: 44)
          VStack(alignment: .leading, spacing: 5) {
            Text("书架还空着").font(.headline)
            Text("在章节右上角点书签，就能把这一章加到书架。")
              .font(.subheadline).foregroundStyle(.secondary)
            Button(action: openStories) {
              Label("浏览章节", systemImage: "arrow.right")
                .font(.subheadline.weight(.semibold)).foregroundStyle(sky)
                .frame(minHeight: 44)
            }
            .buttonStyle(.plain)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16).padding(.vertical, 20)
        .editorialCard()
      } else {
        let positions = Dictionary(shelf.records.recent.map { ($0.id, $0) },
          uniquingKeysWith: { first, _ in first })
        VStack(spacing: 0) {
          ForEach(saved) { item in
            if item.id != saved.first?.id { EditorialDivider(leading: 56) }
            let position = positions[item.id]
            NavigationLink(value: (position ?? item).page) {
              EditorialRow(title: item.title, icon: "bookmark",
                detail: readingDetail(item, percent: position?.readingPercent))
            }
            .buttonStyle(.plain)
          }
        }
        .editorialCard()
      }
    }
  }

  private var settings: some View {
    ReaderSection(title: "账户与服务") {
      if let reader {
        VStack(spacing: 0) {
          Button {
            presentedSheet = .membership
          } label: {
            EditorialRow(title: "会员与积分", icon: "sparkles", detail: shelf.membershipTitle,
              detailAtTrailingEdge: true, tint: sakura)
          }
          EditorialDivider(leading: 56)
          Button {
            presentedSheet = .account(reader.id)
          } label: {
            EditorialRow(title: "管理登录方式", icon: "link",
              detail: reader.linkedProviders.isEmpty ? "未绑定" : reader.linkedProviders.joined(separator: " · "),
              detailAtTrailingEdge: true)
          }
          EditorialDivider(leading: 56)
          Button {
            Task {
              restoreMessage = nil
              await store.restore(shelf)
              if self.reader?.id == reader.id { restoreMessage = store.message }
            }
          } label: {
            EditorialRow(title: "恢复购买", icon: "arrow.clockwise", accessory: nil,
              showsProgress: store.busy)
          }
          .disabled(store.busy)
          EditorialDivider(leading: 56)
          Button {
            manageSubscriptions = true
          } label: {
            EditorialRow(title: "管理订阅", icon: "gearshape")
          }
        }
        .editorialCard()
        if let restoreMessage {
          Text(restoreMessage).font(.footnote).foregroundStyle(.secondary)
            .padding(.horizontal, 14)
        }
      }

      VStack(spacing: 0) {
        Link(destination: MembershipLinks.terms) {
          EditorialRow(title: "订阅条款", icon: "doc.text", accessory: "arrow.up.right")
        }
        EditorialDivider(leading: 56)
        Link(destination: MembershipLinks.privacy) {
          EditorialRow(title: "隐私政策", icon: "lock.shield", accessory: "arrow.up.right")
        }
      }
      .editorialCard()

      if reader != nil {
        Button(role: .destructive) {
          confirmSignOut = true
        } label: {
          HStack(spacing: 8) {
            Text("退出登录")
            if signingOut { ProgressView().controlSize(.small) }
          }
          .font(.subheadline.weight(.semibold)).foregroundStyle(coralDanger)
          .padding(.vertical, 8)
          .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
        }
        .editorialCard()
        .opacity(signingOut ? 0.5 : 1)
        .disabled(signingOut || deleting)
        .confirmationDialog("退出登录？", isPresented: $confirmSignOut, titleVisibility: .visible) {
          Button("确认退出", role: .destructive, action: signOut)
          Button("取消", role: .cancel) {}
        } message: {
          Text("退出后只显示本机书架。重新登录，就能找回账户里的进度和对话。")
        }
      }

      if let account = shelf.user {
        Button(role: .destructive) {
          deletionTarget = account.id
          confirmDeletion = true
        } label: {
          HStack(spacing: 8) {
            Text("删除账户")
            if deleting { ProgressView().controlSize(.small) }
          }
          .font(.subheadline.weight(.semibold)).foregroundStyle(coralDanger)
          .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
        }
        .editorialCard()
        .disabled(signingOut || deleting)
        .accessibilityIdentifier("delete-reader-account")
        .confirmationDialog("永久删除账户？", isPresented: $confirmDeletion, titleVisibility: .visible) {
          Button("永久删除", role: .destructive, action: deleteAccount)
          Button("管理 App Store 订阅") { manageSubscriptions = true }
          Button("取消", role: .cancel) {}
        } message: {
          Text("书架、阅读进度和作品对话将被删除，所有设备都会退出登录。删除账户不会取消 App Store 订阅。")
        }
      }
    }
    .buttonStyle(.plain)
  }

  private func deleteAccount() {
    guard !deleting, !signingOut, let id = deletionTarget, let user = shelf.user, user.id == id else { return }
    deleting = true
    Task {
      defer { deleting = false }
      do {
        try await shelf.deleteAccount(expectedReader: id)
        appleAuthorizationWasLinked = user.appleLinked == true
        accountDeleted = true
      } catch {
        if !(error is CancellationError) { shelf.issue = error.localizedDescription }
      }
    }
  }

  private func signOut() {
    guard !signingOut else { return }
    signingOut = true
    Task {
      defer { signingOut = false }
      do { try await shelf.logout() }
      catch { if !(error is CancellationError) { shelf.issue = error.localizedDescription } }
    }
  }

  private func readingDetail(_ item: SavedChapter, percent: Int? = nil) -> String {
    [item.worldTitle, (percent ?? item.readingPercent).map { "读到 \($0)%" }]
      .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
  }
}

private extension SavedChapter {
  var readingPercent: Int? { percent.map { min(100, max(0, $0)) } }
}

struct FeaturedReadingCard: View {
  @Environment(\.dynamicTypeSize) private var textSize
  let item: SavedChapter
  let cover: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 9) {
      HStack(alignment: .center, spacing: 11) {
        EditorialIcon(name: "book.closed.fill", tint: sky, size: 44)
        VStack(alignment: .leading, spacing: 4) {
          ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { workAndProgress }
            VStack(alignment: .leading, spacing: 4) { workAndProgress }
          }
          Text(item.title).font(.system(.headline, design: .serif))
            .foregroundStyle(.primary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        Image(systemName: "arrow.right")
          .font(.subheadline.weight(.semibold)).foregroundStyle(sakura)
          .frame(width: 32, height: 32)
          .background(surfaceElevated, in: Circle())
          .accessibilityHidden(true)
      }
      if let excerpt = item.excerpt?.trimmingCharacters(in: .whitespacesAndNewlines), !excerpt.isEmpty {
        Text(excerpt).font(.footnote).foregroundStyle(.secondary)
          .lineLimit(textSize.isAccessibilitySize ? nil : 1)
      }
      if let percent = item.readingPercent {
        EditorialProgress(fraction: Double(percent) / 100, height: 3)
      }
    }
    .multilineTextAlignment(.leading)
    .padding(16)
    .frame(maxWidth: .infinity, minHeight: cover == nil ? 0 : 138, alignment: .bottomLeading)
    .background {
      if let cover {
        ZStack {
          Artwork(path: cover)
          LinearGradient(colors: [ink.opacity(0.36), ink.opacity(0.95)], startPoint: .top, endPoint: .bottom)
        }
      }
    }
    .editorialCard()
    .contentShape(.rect(cornerRadius: 18))
  }

  @ViewBuilder private var workAndProgress: some View {
    if !item.worldTitle.isEmpty {
      Text(item.worldTitle).font(.caption.weight(.medium)).foregroundStyle(sky)
    }
    if let percent = item.readingPercent {
      EditorialBadge(title: "读到 \(percent)%", tint: sky)
    }
  }
}

struct WeeklyEpisodes<Recommendations: View>: View {
  let episodes: [WeeklyEpisode]
  @ViewBuilder let recommendations: () -> Recommendations
  @Environment(Shelf.self) private var shelf

  var body: some View {
    WeeklyEpisodeList(episodes: episodes, recommendations: recommendations).id(shelf.readerGeneration)
  }
}

struct WeeklyEpisodeRelease: Decodable, Sendable { let items: [WeeklyEpisode] }

struct WeeklyEpisode: Decodable, Identifiable, Sendable {
  let work, chapter, workName, status: String
  let episode: Int
  let airedAt: String?
  var id: String { work + "/" + chapter }

  var airingDate: Date? {
    guard let airedAt else { return nil }
    let formatter = ISO8601DateFormatter()
    if let date = formatter.date(from: airedAt) { return date }
    formatter.formatOptions.insert(.withFractionalSeconds)
    return formatter.date(from: airedAt)
  }

  func statusLabel(watched: Set<String>, chatted: Set<String>) -> String {
    if status != "aired" { return "待播出" }
    if !watched.contains(id) { return "已播出" }
    return chatted.contains(id) ? "已聊过" : "已看完"
  }

  static func ordered(
    _ items: [Self], following: Set<String>, watched: Set<String>, chatted: Set<String>
  ) -> [Self] {
    func rank(_ item: Self) -> Int {
      if item.status != "aired" { return 3 }
      if !watched.contains(item.id) { return 0 }
      return chatted.contains(item.id) ? 1 : 2
    }
    return items.enumerated().sorted { left, right in
      let leftRank = (following.contains(left.element.work) ? 0 : 1, rank(left.element), left.offset)
      let rightRank = (following.contains(right.element.work) ? 0 : 1, rank(right.element), right.offset)
      return leftRank < rightRank
    }.map(\.element)
  }
}

private struct WeeklyEpisodeList<Recommendations: View>: View {
  struct Request: Equatable {
    let episodes: [String]
    let retry: Int
  }

  struct Watches: Decodable {
    let watched: [String]
    let chatted: [String]?
  }

  let episodes: [WeeklyEpisode]
  @ViewBuilder let recommendations: () -> Recommendations
  @Environment(Shelf.self) private var shelf
  @State private var watched = Set<String>()
  @State private var chatted = Set<String>()
  @State private var followsFailed = false
  @State private var watchesFailed = false
  @State private var reload = 0
  @State private var sandboxPlayable: [String: Int64] = [:]

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      let following = shelf.weeklyFollows ?? []
      let ordered = WeeklyEpisode.ordered(episodes, following: following, watched: watched, chatted: chatted)
      let updates = ordered.filter { following.contains($0.work) }
      let remaining = ordered.filter { !following.contains($0.work) }
      if !updates.isEmpty {
        ReaderSection(title: "我的追番") {
          rows(updates)
        }.accessibilityIdentifier("weekly-followed")
      }
      recommendations()
      if episodes.isEmpty || !remaining.isEmpty || followsFailed || watchesFailed {
        ReaderSection(title: "本周更新") {
          if episodes.isEmpty {
            Text("本周暂无新集。").foregroundStyle(.secondary)
          }
          rows(remaining)
          if followsFailed { retry("追番列表没加载出来。") }
          if watchesFailed { retry("观看进度没加载出来。") }
        }
      }
    }
    .task(id: Request(episodes: episodes.filter { $0.status == "aired" }.map(\.id), retry: reload)) { await load() }
    .task(id: shelf.accountReady && shelf.sandbox ? episodes.map(\.id) : []) {
      let current = await playableSandboxEpisodes(episodes, shelf: shelf)
      if !Task.isCancelled { sandboxPlayable = current }
    }
  }

  private func rows(_ episodes: [WeeklyEpisode]) -> some View {
    ForEach(episodes) { item in
      let status = item.statusLabel(watched: watched, chatted: chatted)
      let time = item.status == "scheduled"
        ? item.airingDate.map { " · " + $0.formatted(.dateTime.month().day().hour().minute()) } ?? ""
        : ""
      let route = shelf.sandbox && sandboxPlayable[item.id] == nil
        ? Page.chapter(item.work, item.chapter)
        : Page.episodeRoleplay(item.work, item.chapter, item.workName, expectedRevision: sandboxPlayable[item.id])
      NavigationLink(value: route) {
        EntryRow(title: item.workName, subtitle: "第 \(item.episode) 集 · " + status + time, image: nil)
      }.accessibilityIdentifier("weekly-episode-" + item.chapter)
    }
  }

  @ViewBuilder private func retry(_ message: String) -> some View {
    Text(message).foregroundStyle(.secondary)
    Button("重新加载") { reload += 1 }.buttonStyle(.bordered)
  }

  private func load() async {
    followsFailed = false
    watchesFailed = false
    guard shelf.user != nil else { return }
    do { try await shelf.refreshWeeklyFollows() }
    catch { if !Task.isCancelled { followsFailed = true } }
    let query = episodes.filter { $0.status == "aired" }.map { URLQueryItem(name: "episode", value: $0.id) }
    var updatedWatches = Set<String>()
    var updatedChats = Set<String>()
    for start in stride(from: 0, to: query.count, by: 24) {
      guard !Task.isCancelled else { return }
      let batch = Array(query[start..<min(start + 24, query.count)])
      do {
        let response = try await shelf.call("weekly-watches", query: batch)
        let watch = try JSONDecoder().decode(Watches.self, from: response)
        try Task.checkCancellation()
        updatedWatches.formUnion(watch.watched)
        updatedChats.formUnion(watch.chatted ?? [])
      } catch {
        if !Task.isCancelled { watchesFailed = true }
      }
    }
    guard !Task.isCancelled else { return }
    watched = updatedWatches
    chatted = updatedChats
  }
}
