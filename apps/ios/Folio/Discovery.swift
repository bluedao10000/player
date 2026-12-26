import SwiftUI

struct LatestEpisodeRelease: Decodable, Sendable {
  struct Recommendation: Decodable, Identifiable, Sendable {
    let episode: WeeklyEpisode
    let revision: Int64
    let image: String?

    private enum CodingKeys: String, CodingKey { case revision, image }

    init(from decoder: any Decoder) throws {
      episode = try WeeklyEpisode(from: decoder)
      let fields = try decoder.container(keyedBy: CodingKeys.self)
      revision = try fields.decode(Int64.self, forKey: .revision)
      image = try fields.decodeIfPresent(String.self, forKey: .image)
    }

    var id: String { episode.id }
    var page: Page { .episodeRoleplay(episode.work, episode.chapter, episode.workName, expectedRevision: revision) }
    var readingPage: Page { .chapter(episode.work, episode.chapter) }

    var isPlayable: Bool {
      let slug = #"^[a-z0-9]+(?:-[a-z0-9]+)*\z"#
      return episode.status == "aired" && episode.episode > 0 && revision > 0 &&
        !episode.workName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        episode.work.range(of: slug, options: .regularExpression) != nil &&
        episode.chapter.range(of: slug, options: .regularExpression) != nil
    }

    func artwork(in catalog: Catalog?) -> String? {
      let workImage = catalog?.items.first { $0.slug == episode.work }?.image
      return [image, workImage].compactMap { $0 }.first { LibraryAPI.image($0) != nil }
    }
  }

  let items: [Recommendation]
  private enum CodingKeys: String, CodingKey { case items }

  init(from decoder: any Decoder) throws {
    let fields = try decoder.container(keyedBy: CodingKeys.self)
    let entries = try fields.decode([Recommendation].self, forKey: .items)
    var seen = Set<String>()
    items = Array(entries.filter { $0.isPlayable && seen.insert($0.episode.work).inserted }.prefix(12))
  }
}

@MainActor
func playableSandboxEpisodes(_ episodes: [WeeklyEpisode], shelf: Shelf) async -> [String: Int64] {
  guard shelf.accountReady, shelf.sandbox else { return [:] }
  return await withTaskGroup(of: (String, Int64?).self) { group in
    for episode in episodes where episode.status == "aired" {
      group.addTask {
        let data = try? await shelf.call("roleplay/\(episode.work)/\(episode.chapter)/status")
        let current = data.flatMap { try? JSONDecoder().decode(RoleplayEpisode.self, from: $0) }
        let revision = current?.status == "aired" && current?.episode == episode.episode ? current?.revision : nil
        return (episode.id, revision)
      }
    }
    var playable: [String: Int64] = [:]
    for await (id, revision) in group {
      if let revision, revision > 0 { playable[id] = revision }
    }
    return playable
  }
}

struct LatestEpisodeSnapshot {
  let release: LatestEpisodeRelease
  let expiresAt: ContinuousClock.Instant

  init(release: LatestEpisodeRelease, fetchedAt: ContinuousClock.Instant) {
    self.release = release
    expiresAt = fetchedAt.advanced(by: .seconds(60))
  }

  func isFresh(at instant: ContinuousClock.Instant) -> Bool { instant < expiresAt }
}

@MainActor @Observable final class LatestUpdates {
  private(set) var snapshot: LatestEpisodeSnapshot?
  private(set) var failed = false
  @ObservationIgnored private var request: Task<Void, Never>?
  @ObservationIgnored private var expiration: Task<Void, Never>?
  private let clock = ContinuousClock()

  func load() async {
    if let request {
      await request.value
      return
    }
    if snapshot?.isFresh(at: clock.now) == false { snapshot = nil }

    let request = Task { [weak self] in
      do {
        let release = try await LibraryAPI.load("latest-updates", as: LatestEpisodeRelease.self,
          cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
        guard !Task.isCancelled, let self else { return }
        self.expiration?.cancel()
        self.expiration = nil
        self.snapshot = LatestEpisodeSnapshot(release: release, fetchedAt: self.clock.now)
        self.failed = false
        self.request = nil
      } catch {
        guard !Task.isCancelled, let self else { return }
        self.failed = true
        self.expireFallback()
        self.request = nil
      }
    }
    self.request = request
    await request.value
  }

  func invalidate() {
    request?.cancel()
    request = nil
    expiration?.cancel()
    expiration = nil
    snapshot = nil
    failed = false
  }

  private func expireFallback() {
    expiration?.cancel()
    expiration = nil
    guard let snapshot, snapshot.isFresh(at: clock.now) else {
      self.snapshot = nil
      return
    }
    let deadline = snapshot.expiresAt
    let clock = self.clock
    expiration = Task { [weak self] in
      try? await clock.sleep(until: deadline, tolerance: nil)
      guard !Task.isCancelled else { return }
      self?.snapshot = nil
      self?.expiration = nil
    }
  }
}

struct HomeAgentEntry {
  let recommendation: LatestEpisodeRelease.Recommendation?
  let work: Work?

  init(recommendation: LatestEpisodeRelease.Recommendation?, catalog: Catalog?) {
    self.recommendation = recommendation
    if recommendation == nil, let catalog {
      work = (catalog.featuredWorks + catalog.orderedWorks).first {
        $0.href == "/work/" + $0.slug &&
          $0.slug.range(of: #"^[a-z0-9]+(-[a-z0-9]+)*$"#, options: .regularExpression) != nil
      }
    } else {
      work = nil
    }
  }

  var episodeCompanion: Page? {
    guard let episode = recommendation?.episode else { return nil }
    return .exploration(.init(work: episode.work, title: episode.workName, edition: "",
      chapter: episode.chapter, recommendedEpisode: episode.episode))
  }

  var page: Page? {
    if let recommendation { return recommendation.page }
    if let work { return .exploration(.init(work: work.slug, title: work.title, edition: work.edition)) }
    return nil
  }
}

enum WeeklyRefresh {
  static func isDue(lastCheck: Date?, episodes: [WeeklyEpisode], now: Date) -> Bool {
    guard let lastCheck else { return true }
    if now.timeIntervalSince(lastCheck) >= 5 * 60 { return true }
    return episodes.contains {
      guard $0.status == "scheduled", let airedAt = $0.airingDate else { return false }
      return lastCheck < airedAt && airedAt <= now
    }
  }
}

struct DiscoverHome: View {
  let catalog: ContentLoad<Catalog>
  let isVisible: Bool
  let latestUpdates: LatestUpdates
  let retryCatalog: () -> Void
  let refreshCatalog: @MainActor () async -> Void
  let openDirectory: (DirectorySection) -> Void
  let searchLibrary: (String) -> Void
  let openProfile: () -> Void
  let openActivity: () -> Void
  let openPage: (Page) -> Void
  @Environment(Shelf.self) private var shelf
  @Environment(\.openRoleplay) private var openRoleplay
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.scenePhase) private var phase
  @State private var showFeatured = false
  @State private var query = ""
  @State private var week: ContentLoad<WeeklyEpisodeRelease> = .loading
  @State private var weeklyRequest: Task<WeeklyEpisodeRelease, Error>?
  @State private var weeklyCheckedAt: Date?
  @State private var weeklyRefreshFailed = false
  @State private var sandboxPlayable: [String: Int64] = [:]

  var body: some View {
    VStack(spacing: 0) {
      masthead
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 18) {
          let featured = catalog.value?.featuredWorks ?? []
          let recent = Array(shelf.activityConversations.prefix(2))
          let searching = !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          let segmented = !featured.isEmpty && latestUpdates.snapshot?.release.items.isEmpty == false
          if let catalog = catalog.value {
            community(catalog, searching: searching)
          }
          if !searching {
            if !recent.isEmpty { resumeConversations(recent) }
            if segmented {
              ReaderSegments(options: [false, true], selection: $showFeatured, label: "发现内容",
                title: { $0 ? "编辑精选" : "刚更新可聊" },
                identifier: { $0 ? "discover-featured" : "discover-latest" })
            }
            if !segmented || !showFeatured { agent }
            if (!segmented || showFeatured), let lead = featured.first {
              featuredSection(lead, companions: Array(featured.dropFirst()))
            }
            if let guess = shelf.activityGuesses.first(where: { $0.revealChapter != nil && $0.watched != true }) {
              revealHint(guess)
            }
            weekly
            if let latest = shelf.records.recent.first {
              continueReading(latest, catalog: catalog.value)
            }
            if let catalog = catalog.value {
              discoverCatalog(catalog, featured: featured)
            } else if case .failed = catalog {
              DirectoryFailure(action: retryCatalog)
            }
          }
        }
        .frame(maxWidth: 760)
        .padding(.horizontal, 16)
        .padding(.top, 16)
        .padding(.bottom, 26)
        .frame(maxWidth: .infinity)
      }
      .buttonStyle(.plain)
      .scrollDismissesKeyboard(.interactively)
      .refreshable { await reload() }
    }
    .background(ink.ignoresSafeArea())
    .task(id: isVisible && phase == .active) {
      if isVisible && phase == .active { await latestUpdates.load() }
    }
    .task(id: isVisible && phase == .active) {
      if isVisible && phase == .active { await loadWeekly() }
    }
  }

  private func reload() async {
    let latest = Task { await latestUpdates.load() }
    let weekly = Task { await loadWeekly(force: true) }
    let activity = Task { await shelf.loadActivity() }
    await refreshCatalog()
    await latest.value
    await weekly.value
    await activity.value
  }

  private var masthead: some View {
    HStack {
      FolioBrand().accessibilityIdentifier("folio-brand")
      Spacer()
      Button(action: openProfile) {
        Image(systemName: "person")
          .font(.system(size: 16, weight: .medium))
          .foregroundStyle(starlight.opacity(0.8))
          .frame(width: 44, height: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("我的")
      .accessibilityIdentifier("home-profile")
    }
    .frame(maxWidth: 760)
    .padding(.horizontal, 16)
    .padding(.vertical, 6)
    .frame(maxWidth: .infinity)
    .overlay(alignment: .bottom) { Rectangle().fill(hairline).frame(height: 1) }
  }

  @ViewBuilder private func community(_ catalog: Catalog, searching: Bool) -> some View {
    let releases = latestUpdates.snapshot?.release.items ?? []
    let groups = catalog.entryGroups(.character, query: query, work: nil)
    let latest = releases.compactMap { item in groups.first { $0.work.slug == item.episode.work } }
    let ordered = latest + groups.filter { group in !latest.contains { $0.id == group.id } }
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text("看完这一集，找谁聊聊？")
          .font(editorialTitle(.title3, size: 21, dynamicTypeSize: textSize))
          .accessibilityAddTraits(.isHeader)
        Spacer(minLength: 4)
        browseLink("全部角色", section: .cast)
      }
      HStack(spacing: 9) {
        Image(systemName: "magnifyingglass").foregroundStyle(editorialMuted)
        TextField("搜番剧或角色名", text: $query)
          .autocorrectionDisabled().submitLabel(.search)
          .onSubmit { searchLibrary(query) }
          .accessibilityIdentifier("discover-search")
        if !query.isEmpty {
          Button { query = "" } label: {
            Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44)
          }.accessibilityLabel("清除搜索")
        }
      }
      .padding(.leading, 14).frame(minHeight: 44).editorialCard(cornerRadius: 14)
      if !ordered.isEmpty {
        ScrollView(.horizontal) {
          LazyHStack(alignment: .top, spacing: 8) {
            ForEach(ordered.prefix(8)) { group in
              ChatPortraits(work: group.work, people: group.work.characters ?? [],
                chapters: group.work.chapters ?? [], latest: releases.first { $0.episode.work == group.id },
                selection: group.entries)
            }
          }
        }.scrollIndicators(.hidden)
      }
      if searching {
        let works = catalog.matchingWorks(query)
        if works.isEmpty && groups.isEmpty {
          Text("没有匹配的作品或角色").font(.subheadline).foregroundStyle(editorialMuted)
        }
        ForEach(works.prefix(5)) { work in
          NavigationLink(value: Page.world(work.slug)) {
            EntryRow(title: work.title, subtitle: work.edition, image: work.image)
          }
        }
        Button("在书库中搜索「" + query + "」") { searchLibrary(query) }
          .foregroundStyle(sky).frame(minHeight: 44).accessibilityIdentifier("discover-search-all")
      }
    }
  }

  private func resumeConversations(_ recent: [ActivityConversation]) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 10) {
        Text("接着聊")
          .font(editorialTitle(.title2, size: 24, dynamicTypeSize: textSize))
          .accessibilityAddTraits(.isHeader)
        Spacer()
        Button(action: openActivity) {
          Label("全部", systemImage: "arrow.right")
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(sky)
            .frame(minWidth: 44, minHeight: 44)
        }
        .accessibilityLabel("全部对话")
        .accessibilityIdentifier("discover-all-conversations")
      }
      ActivityConversationRows(conversations: recent, catalog: catalog.value,
        identifierPrefix: "discover-conversation-")
    }
  }

  private func revealHint(_ guess: ActivityGuess) -> some View {
    let title = activityWorkTitle(guess.work, catalog: catalog.value)
    return NavigationLink(value: guess.page(title: title)) {
      EditorialRow(title: "猜想可揭晓", icon: "sparkle",
        detail: [title, guess.watchHint].compactMap { $0 }.joined(separator: " · "))
    }
    .editorialCard(cornerRadius: 14)
    .accessibilityIdentifier("discover-guess-reveal")
  }

  @ViewBuilder private var agent: some View {
    let items = latestUpdates.snapshot?.release.items ?? []
    let entry = HomeAgentEntry(recommendation: items.first, catalog: catalog.value)
    let scope = entry.recommendation.flatMap(watchScope)
    let loadingLatest = !shelf.accountReady || (latestUpdates.snapshot == nil && !latestUpdates.failed)
    let loadingFeatured = latestUpdates.snapshot != nil && entry.page == nil && catalog.isLoading
    if loadingLatest || loadingFeatured {
      ProgressView().accessibilityLabel("正在加载最近可聊")
        .frame(maxWidth: .infinity, minHeight: 110)
    } else {
      let useDirectory = latestUpdates.failed && latestUpdates.snapshot == nil
      VStack(spacing: 12) {
        AgentHero(episode: entry.recommendation?.episode, work: useDirectory ? nil : entry.work,
          artwork: entry.recommendation?.artwork(in: catalog.value),
          episodeAction: scope.map { approved in
            (approved.confirmTitle, { if let item = entry.recommendation { confirm(item, scope: approved) } })
          }, askFolio: entry.episodeCompanion.map { page in { openPage(page) } }) {
          if useDirectory { openDirectory(.works) }
          else if let item = entry.recommendation { openPage(item.readingPage) }
          else if let page = entry.page { openPage(page) }
          else { openDirectory(.works) }
        }
        if items.count > 1 { latestShelf(items.dropFirst()) }
        if scope != nil, let episode = entry.recommendation?.episode {
          let prior = RoleplayLaunch(work: episode.work, chapter: episode.chapter,
            title: episode.workName, episode: episode.episode).priorPage
          if let prior {
            Button("聊之前的剧情") { openPage(prior) }
              .font(.subheadline.weight(.semibold)).foregroundStyle(sky).frame(minHeight: 44)
              .accessibilityIdentifier("agent-roleplay-prior")
          }
        }
      }
      .task(id: shelf.sandbox && isVisible && phase == .active ? items.map { "\($0.id)/\($0.revision)" } : []) {
        guard isVisible, phase == .active else { return }
        let current = await playableSandboxEpisodes(items.map(\.episode), shelf: shelf)
        if !Task.isCancelled { sandboxPlayable = current }
      }
    }
  }

  private func watchScope(_ item: LatestEpisodeRelease.Recommendation) -> EpisodeWatchScope? {
    guard let revision = shelf.sandbox ? sandboxPlayable[item.id] : item.revision else { return nil }
    return .init(work: item.episode.work, chapter: item.episode.chapter, episode: item.episode.episode, revision: revision)
  }

  private func confirm(_ item: LatestEpisodeRelease.Recommendation, scope: EpisodeWatchScope) {
    openRoleplay(.init(work: scope.work, chapter: scope.chapter, title: item.episode.workName,
      episode: scope.episode, revision: scope.revision), scope)
  }

  private func latestShelf(_ items: ArraySlice<LatestEpisodeRelease.Recommendation>) -> some View {
    ReaderSection(title: shelf.sandbox && items.allSatisfy { sandboxPlayable[$0.id] == nil } ? "最近更新" : "最近可聊") {
      ScrollView(.horizontal) {
        LazyHStack(alignment: .top, spacing: 12) {
          ForEach(items) { item in
            VStack(alignment: .leading, spacing: 4) {
              Button { openPage(item.readingPage) } label: {
                VStack(alignment: .leading, spacing: 6) {
                  Artwork(path: item.artwork(in: catalog.value))
                    .aspectRatio(1.5, contentMode: .fit)
                    .clipShape(.rect(cornerRadius: 10))
                  Text(item.episode.workName).font(.headline).foregroundStyle(starlight)
                  Text("第 \(item.episode.episode) 集").monospacedDigit().font(.subheadline).foregroundStyle(sky)
                }
                .contentShape(Rectangle())
              }
              .accessibilityIdentifier("latest-episode-" + item.id)
              .accessibilityHint("查看本集")
              if let scope = watchScope(item) {
                Button(scope.confirmTitle) { confirm(item, scope: scope) }
                  .buttonStyle(EditorialButtonStyle(fullWidth: true))
                  .accessibilityIdentifier("latest-roleplay-confirm-" + item.id)
              }
            }
            .multilineTextAlignment(.leading)
            .padding(10)
            .frame(width: textSize.isAccessibilitySize ? 220 : 155, alignment: .topLeading)
            .editorialCard(cornerRadius: 14)
          }
        }
      }
      .scrollIndicators(.hidden)
      .accessibilityIdentifier("latest-episodes")
    }
  }

  @ViewBuilder private var weekly: some View {
    switch week {
    case .ready(let release):
      WeeklyEpisodes(episodes: release.items)
      if weeklyRefreshFailed { weeklyFailure }
    case .loading:
      ReaderSection(title: "本周更新") {
        ProgressView().accessibilityLabel("正在加载本周更新")
      }
    case .failed:
      ReaderSection(title: "本周更新") {
        weeklyFailure
      }
    }
  }

  private var weeklyFailure: some View {
    HStack {
      Text("本周的更新列表没加载出来。").font(.subheadline).foregroundStyle(.secondary)
      Spacer(minLength: 8)
      Button("重试") { Task { await loadWeekly(force: true) } }
        .foregroundStyle(sky)
        .frame(minHeight: 44)
    }
  }

  private func loadWeekly(force: Bool = false) async {
    if let weeklyRequest {
      _ = await weeklyRequest.result
      return
    }
    let now = Date()
    guard force || WeeklyRefresh.isDue(lastCheck: weeklyCheckedAt, episodes: week.value?.items ?? [], now: now)
    else { return }
    weeklyCheckedAt = now
    weeklyRefreshFailed = false
    if week.value == nil { week = .loading }

    let request = Task { try await LibraryAPI.load("weekly-updates", as: WeeklyEpisodeRelease.self) }
    weeklyRequest = request
    let result = await request.result
    weeklyRequest = nil
    switch result {
    case .success(let value):
      week = .ready(value)
    case .failure:
      if week.value == nil { week = .failed }
      else { weeklyRefreshFailed = true }
    }
  }

  private func featuredSection(_ lead: Work, companions: [Work]) -> some View {
    VStack(alignment: .leading, spacing: 9) {
      FeaturedWorkCard(work: lead)
      if companions.count > 1 && !textSize.isAccessibilitySize {
        ViewThatFits(in: .horizontal) {
          HStack(alignment: .top, spacing: 9) {
            ForEach(companions) { work in
              FeaturedCompanion(work: work)
                .frame(minWidth: 144, maxWidth: .infinity)
            }
          }
          stackedCompanions(companions)
        }
      } else if !companions.isEmpty {
        stackedCompanions(companions)
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("精选作品")
  }

  private func stackedCompanions(_ works: [Work]) -> some View {
    VStack(spacing: 9) {
      ForEach(works) { FeaturedCompanion(work: $0) }
    }
  }

  private func continueReading(_ latest: SavedChapter, catalog: Catalog?) -> some View {
    ReaderSection(title: "继续阅读") {
      NavigationLink(value: latest.page) {
        FeaturedReadingCard(item: latest, cover: catalog?.artwork(for: latest))
      }
      .accessibilityLabel(latest.title)
      .accessibilityIdentifier("discover-continue-reading")
    }
  }

  @ViewBuilder private func discoverCatalog(_ catalog: Catalog, featured: [Work]) -> some View {
    let selection = Set(featured.map(\.slug))
    let ordered = catalog.orderedWorks
    let others = ordered.filter { !selection.contains($0.slug) }
    let covers = others.isEmpty ? ordered : others
    let episodes = (others + featured).compactMap { work -> CatalogItem? in
      work.chapters?.first.map { CatalogItem(work: work, entry: $0) }
    }

    ReaderSection(title: "更多作品") {
      if !covers.isEmpty {
        ScrollView(.horizontal) {
          LazyHStack(alignment: .top, spacing: 12) {
            ForEach(covers.prefix(6)) { work in CatalogWorkTile(work: work).frame(width: 145) }
          }
        }
        .scrollIndicators(.hidden)
      }
      browseLink(ordered.isEmpty ? "全部作品" : "全部 \(ordered.count) 部作品", section: .works)
    }

    if !episodes.isEmpty {
      ReaderSection(title: "从第一章读起") {
        ForEach(episodes.prefix(4)) { EpisodeTile(item: $0, showsWork: true) }
        browseLink("全部分集", section: .episodes)
      }
    }
  }

  private func browseLink(_ label: String, section: DirectorySection) -> some View {
    Button { openDirectory(section) } label: {
      HStack(spacing: 7) {
        Text(label)
        Image(systemName: "arrow.right").accessibilityHidden(true)
      }
      .font(.subheadline.weight(.semibold))
      .foregroundStyle(sky)
      .frame(minHeight: 44, alignment: .leading)
    }
    .accessibilityIdentifier("discover-library-" + section.rawValue)
  }
}

private struct FeaturedWorkCard: View {
  let work: Work
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    NavigationLink(value: Page.world(work.slug)) {
      VStack(alignment: .leading, spacing: 11) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Image(systemName: "sparkle").foregroundStyle(starlightGold).accessibilityHidden(true)
          Text("本期精选")
          if !work.edition.isEmpty {
            Divider().frame(height: 10).overlay(sky.opacity(0.5)).accessibilityHidden(true)
            Text(work.edition)
          }
        }
        .font(.caption.weight(.medium))
        .foregroundStyle(sky)
        Text(work.title)
          .font(editorialTitle(.largeTitle, size: 34, dynamicTypeSize: textSize))
          .foregroundStyle(starlight)
          .fixedSize(horizontal: false, vertical: true)
        if !work.intro.isEmpty {
          Text(work.intro)
            .font(.subheadline)
            .lineSpacing(4)
            .lineLimit(textSize.isAccessibilitySize ? nil : 3)
            .foregroundStyle(starlight.opacity(0.88))
        }
        HStack(spacing: 13) {
          Text("找角色聊聊")
          Image(systemName: "arrow.right").accessibilityHidden(true)
        }
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(ink)
        .padding(.horizontal, 20)
        .frame(minHeight: 44)
        .background(sakura, in: Capsule())
        .padding(.top, 4)
      }
      .multilineTextAlignment(.leading)
      .padding(22)
      .frame(maxWidth: .infinity, minHeight: 320, alignment: .bottomLeading)
      .background {
        ZStack {
          Artwork(path: work.image)
          LinearGradient(stops: [
            .init(color: ink.opacity(0.12), location: 0),
            .init(color: ink.opacity(0.24), location: 0.26),
            .init(color: ink.opacity(0.68), location: 0.69),
            .init(color: ink, location: 1),
          ], startPoint: .top, endPoint: .bottom)
        }
      }
      .clipShape(.rect(cornerRadius: 24))
      .contentShape(.rect(cornerRadius: 24))
    }
    .accessibilityIdentifier("world-" + work.slug)
  }
}

private struct FeaturedCompanion: View {
  let work: Work
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    NavigationLink(value: Page.world(work.slug)) {
      VStack(alignment: .leading, spacing: 4) {
        if !work.edition.isEmpty {
          Text(work.edition).font(.caption2).foregroundStyle(sky)
        }
        HStack(alignment: .firstTextBaseline, spacing: 5) {
          Text(work.title).font(editorialTitle(.headline, size: 18, dynamicTypeSize: textSize))
            .fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 0)
          Image(systemName: "chevron.right").font(.caption).accessibilityHidden(true)
        }
        .foregroundStyle(starlight)
      }
      .multilineTextAlignment(.leading)
      .padding(12)
      .frame(maxWidth: .infinity, minHeight: 110, alignment: .bottomLeading)
      .background {
        ZStack {
          Artwork(path: work.image)
          LinearGradient(colors: [.clear, ink.opacity(0.93)], startPoint: .top, endPoint: .bottom)
        }
      }
      .clipShape(.rect(cornerRadius: 15))
      .contentShape(.rect(cornerRadius: 15))
    }
    .accessibilityIdentifier("world-" + work.slug)
  }
}
