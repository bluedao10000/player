import SwiftUI

struct HomeAgentEntry {
  let episode: WeeklyEpisode?
  let work: Work?

  init(episodes: [WeeklyEpisode], catalog: Catalog?) {
    episode = episodes.first { $0.status == "aired" }
    if episode == nil, let catalog {
      work = (catalog.featuredWorks + catalog.orderedWorks).first {
        $0.href == "/work/" + $0.slug &&
          $0.slug.range(of: #"^[a-z0-9]+(-[a-z0-9]+)*$"#, options: .regularExpression) != nil
      }
    } else {
      work = nil
    }
  }

  var episodeCompanion: Page? {
    guard let episode else { return nil }
    return .exploration(.init(work: episode.work, title: episode.workName, edition: ""))
  }

  var page: Page? {
    if let episode { return .episodeRoleplay(episode.work, episode.chapter, episode.workName) }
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
  let isSelected: Bool
  let retryCatalog: () -> Void
  let refreshCatalog: @MainActor () async -> Void
  let openDirectory: (FolioTab) -> Void
  let openPage: (Page) -> Void
  @Environment(Shelf.self) private var shelf
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.scenePhase) private var phase
  @State private var week: ContentLoad<WeeklyEpisodeRelease> = .loading
  @State private var weeklyRequest: Task<WeeklyEpisodeRelease, Error>?
  @State private var weeklyCheckedAt: Date?
  @State private var weeklyRefreshFailed = false

  var body: some View {
    VStack(spacing: 0) {
      masthead
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 18) {
          let featured = catalog.value?.featuredWorks ?? []
          agent
          if let lead = featured.first { featuredSection(lead, companions: Array(featured.dropFirst())) }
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
        .frame(maxWidth: 760)
        .padding(.horizontal, 16)
        .padding(.top, 16)
        .padding(.bottom, 26)
        .frame(maxWidth: .infinity)
      }
      .buttonStyle(.plain)
      .refreshable {
        await loadWeekly(force: true)
        await refreshCatalog()
      }
    }
    .background(ink.ignoresSafeArea())
    .task(id: isSelected && phase == .active) {
      if isSelected && phase == .active { await loadWeekly() }
    }
  }

  private var masthead: some View {
    HStack {
      FolioBrand().accessibilityIdentifier("folio-brand")
      Spacer()
      Button { openDirectory(.me) } label: {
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

  @ViewBuilder private var agent: some View {
    let entry = HomeAgentEntry(episodes: week.value?.items ?? [], catalog: catalog.value)
    if entry.page == nil && (catalog.isLoading || week.isLoading) {
      ProgressView().accessibilityLabel("正在加载推荐作品")
        .frame(maxWidth: .infinity, minHeight: 110)
    } else {
      Button {
        if let page = entry.page { openPage(page) }
        else { openDirectory(.works) }
      } label: {
        AgentHero(episode: entry.episode, work: entry.work)
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("agent-hero")
      if let companion = entry.episodeCompanion, let episode = entry.episode {
        Button { openPage(companion) } label: {
          EditorialRow(title: "打开剧情陪聊", icon: "bubble.left.and.bubble.right",
            detail: "聊聊《" + episode.workName + "》的剧情和人物")
        }
        .editorialCard(cornerRadius: 15)
        .accessibilityIdentifier("episode-companion")
      }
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
    let portraits = ordered.compactMap { work -> CatalogItem? in
      let cast = work.orderedCharacters
      guard let person = cast.first(where: { $0.image != nil }) ?? cast.first else { return nil }
      return CatalogItem(work: work, entry: person)
    }
    let stories = (others + featured).compactMap { work -> CatalogItem? in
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

    if !portraits.isEmpty {
      ReaderSection(title: "角色图鉴") {
        ScrollView(.horizontal) {
          LazyHStack(alignment: .top, spacing: 12) {
            ForEach(portraits.prefix(6)) { PortraitTile(item: $0).frame(width: 136) }
          }
        }
        .scrollIndicators(.hidden)
        browseLink("全部角色", section: .cast)
      }
    }

    if !stories.isEmpty {
      ReaderSection(title: "从第一章读起") {
        ForEach(stories.prefix(4)) { StoryTile(item: $0, showsWork: true) }
        browseLink("全部章节", section: .stories)
      }
    }
  }

  private func browseLink(_ label: String, section: FolioTab) -> some View {
    Button { openDirectory(section) } label: {
      HStack(spacing: 7) {
        Text(label)
        Image(systemName: "arrow.right").accessibilityHidden(true)
      }
      .font(.subheadline.weight(.semibold))
      .foregroundStyle(sky)
      .frame(minHeight: 44, alignment: .leading)
    }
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
          Text("看简介和目录")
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
