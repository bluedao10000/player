import SwiftUI

enum ActivityFilter: String, CaseIterable {
  case all, roleplay, exploration

  var title: String {
    switch self {
    case .all: "全部"
    case .roleplay: "角色演绎"
    case .exploration: "剧情陪聊"
    }
  }

  func includes(_ conversation: ActivityConversation) -> Bool {
    self == .all || rawValue == conversation.kind
  }
}

struct ActivityHub: View {
  @Binding var filter: ActivityFilter
  let catalog: Catalog?
  let openDiscovery: () -> Void
  @Environment(Shelf.self) private var shelf
  @State private var showsGuesses = false
  @State private var retryMore = false

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 16) {
        ReaderSegments(options: ActivityFilter.allCases, selection: $filter, label: "对话类型",
          title: { $0.title }, identifier: { "activity-filter-" + $0.rawValue })

        if !shelf.activityGuesses.isEmpty { guesses }

        let conversations = shelf.activityConversations.filter(filter.includes)
        if !conversations.isEmpty {
          ActivityConversationRows(conversations: conversations, catalog: catalog,
            identifierPrefix: "activity-conversation-")
        } else if shelf.activityLoading || !shelf.accountReady {
          ProgressView("正在加载对话…")
        } else if shelf.activityHasMore && !shelf.activityFailed {
          Text(filter == .all ? "这一页没有对话。" : "这一页没有符合筛选的对话。")
            .font(.subheadline).foregroundStyle(.secondary)
        } else if !shelf.activityFailed || !shelf.activityConversations.isEmpty {
          empty(hasConversations: !shelf.activityConversations.isEmpty)
        }

        if shelf.activityFailed {
          VStack(alignment: .leading, spacing: 8) {
            Text(retryMore ? "更多记录暂时加载不出来。" : "对话和猜想暂时加载不出来。")
              .font(.subheadline).foregroundStyle(.secondary)
            Button("重试") {
              Task {
                if retryMore { await loadMore() }
                else { await shelf.loadActivity() }
              }
            }
            .buttonStyle(EditorialButtonStyle(fullWidth: false))
            .accessibilityIdentifier("activity-retry")
          }
        }
        if shelf.activityHasMore && !(shelf.activityFailed && retryMore) {
          Button {
            Task { await loadMore() }
          } label: {
            if shelf.activityLoading {
              ProgressView().accessibilityLabel("正在加载更多")
            } else {
              Text("加载更多")
            }
          }
          .buttonStyle(EditorialButtonStyle())
          .disabled(shelf.activityLoading)
          .accessibilityIdentifier("activity-load-more")
        }
      }
      .padding(.horizontal, 18)
      .padding(.bottom, 30)
      .frame(maxWidth: 760)
      .frame(maxWidth: .infinity)
    }
    .background(ink.ignoresSafeArea())
    .navigationTitle("对话")
    .buttonStyle(.plain)
    .refreshable {
      retryMore = false
      await shelf.loadActivity()
    }
    .onChange(of: shelf.chatLifetime) {
      showsGuesses = false
      retryMore = false
    }
  }

  private func loadMore() async {
    await shelf.loadActivity(more: true)
    retryMore = shelf.activityFailed
  }

  private var guesses: some View {
    let count = shelf.activityGuesses.count
    let ready = shelf.activityGuesses.filter(\.needsWatchBeforeReveal).count
    let summary: String
    if shelf.activityHasMore {
      summary = ready > 0 ? "\(ready) 条可揭晓" : "查看猜想记录"
    } else {
      summary = ready > 0 ? "共 \(count) 条 · \(ready) 条可揭晓" : "共 \(count) 条"
    }
    let tint = ready > 0 ? sky : editorialMuted
    return LazyVStack(spacing: 0) {
      Button {
        showsGuesses.toggle()
      } label: {
        HStack(spacing: 10) {
          EditorialIcon(name: "sparkle", tint: tint)
          VStack(alignment: .leading, spacing: 3) {
            Text("我的猜想").font(.subheadline.weight(.medium)).foregroundStyle(.primary)
            Text(summary).font(.caption).foregroundStyle(tint)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          Image(systemName: showsGuesses ? "chevron.up" : "chevron.down")
            .font(.caption.weight(.semibold)).foregroundStyle(tint)
            .accessibilityHidden(true)
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 14)
        .padding(.vertical, 6)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
      }
      .accessibilityValue(showsGuesses ? "已展开" : "已折叠")
      .accessibilityIdentifier("activity-guesses")

      if showsGuesses {
        ForEach(shelf.activityGuesses) { guess in
          EditorialDivider(leading: 54)
          guessLink(guess)
        }
      }
    }
    .editorialCard(cornerRadius: 14)
  }

  private func empty(hasConversations: Bool) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      if hasConversations {
        Text("还没有\(filter.title)的对话。").font(.subheadline).foregroundStyle(.secondary)
        Button("查看全部") { filter = .all }
          .buttonStyle(EditorialButtonStyle(fullWidth: false))
      } else {
        Text("还没有对话").font(.system(.headline, design: .serif))
        Text("从发现页聊起，之后就能在这里接着聊。").font(.subheadline).foregroundStyle(.secondary)
        Button("去发现", action: openDiscovery)
          .buttonStyle(EditorialButtonStyle(fullWidth: false))
          .accessibilityIdentifier("activity-discover")
      }
    }
    .padding(14)
    .frame(maxWidth: .infinity, alignment: .leading)
    .editorialCard(cornerRadius: 14)
  }

  private func guessLink(_ guess: ActivityGuess) -> some View {
    let title = activityWorkTitle(guess.work, catalog: catalog)
    let episode = guess.episode.map { "第 \($0) 集" }
    let target = guess.revealEpisode.map { "第 \($0) 集" } ?? "对应正片"
    let status = guess.needsWatchBeforeReveal ? "看完\(target)可揭晓" : guess.activityStatus
    let context = [episode, status].compactMap { $0 }.joined(separator: " · ")
    return NavigationLink(value: guess.page(title: title)) {
      EditorialRow(title: title, icon: "sparkle", detail: context)
    }
    .accessibilityIdentifier("activity-guess-" + guess.id)
  }
}

struct ActivityConversationRows: View {
  let conversations: [ActivityConversation]
  let catalog: Catalog?
  let identifierPrefix: String
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    LazyVStack(spacing: 0) {
      ForEach(conversations) { item in
        if item.id != conversations.first?.id { EditorialDivider(leading: 54) }
        let work = catalog?.items.first { $0.slug == item.work }
        let title = work?.title ?? "作品"
        NavigationLink(value: item.page(title: title)) {
          row(item, work: work, workTitle: title)
        }
        .accessibilityIdentifier(identifierPrefix + item.id)
      }
    }
    .editorialCard()
  }

  private func row(_ item: ActivityConversation, work: Work?, workTitle: String) -> some View {
    let isRoleplay = item.kind == "roleplay"
    let title = isRoleplay ? item.characterName ?? "角色演绎" : workTitle
    let kind = ActivityFilter(rawValue: item.kind)?.title ?? "对话"
    let episode = item.episode.map { "第 \($0) 集" }
    let detail = [isRoleplay ? workTitle : kind, episode].compactMap { $0 }.joined(separator: " · ")
    let portrait = work?.characters?.first(where: { $0.title == item.characterName })?.image
    let artwork = isRoleplay ? portrait ?? work?.image : work?.image
    let timestamp = timestamp(item.updatedAt)

    return HStack(alignment: .top, spacing: 10) {
      if LibraryAPI.image(artwork) != nil {
        Artwork(path: artwork).frame(width: 34, height: 38).clipShape(.rect(cornerRadius: 8))
      } else {
        EditorialIcon(name: isRoleplay ? "theatermasks" : "bubble.left").accessibilityHidden(true)
      }
      VStack(alignment: .leading, spacing: 3) {
        Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(starlight)
        Text(detail).font(.caption).foregroundStyle(editorialMuted)
        if textSize.isAccessibilitySize, let timestamp { timeLabel(timestamp) }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if !textSize.isAccessibilitySize, let timestamp { timeLabel(timestamp) }
      Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(sky)
        .padding(.top, 4)
        .accessibilityHidden(true)
    }
    .multilineTextAlignment(.leading)
    .padding(.horizontal, 14)
    .padding(.vertical, 8)
    .frame(minHeight: 44)
    .contentShape(Rectangle())
  }

  private func timeLabel(_ value: String) -> some View {
    Text(value).font(.caption2).monospacedDigit().foregroundStyle(editorialMuted)
  }

  private func timestamp(_ milliseconds: Int64) -> String? {
    guard milliseconds > 0 else { return nil }
    let date = Date(timeIntervalSince1970: Double(milliseconds) / 1000)
    let calendar = Calendar.autoupdatingCurrent
    if calendar.isDateInYesterday(date) { return "昨天" }
    let formatter = Self.dateFormatter
    if calendar.isDateInToday(date) {
      formatter.dateFormat = "HH:mm"
    } else if calendar.isDate(date, equalTo: Date(), toGranularity: .year) {
      formatter.dateFormat = "M月d日"
    } else {
      formatter.dateFormat = "yyyy年M月d日"
    }
    return formatter.string(from: date)
  }

  private static let dateFormatter: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "zh_CN")
    formatter.timeZone = .autoupdatingCurrent
    return formatter
  }()
}

extension ActivityGuess {
  var needsWatchBeforeReveal: Bool { revealChapter != nil && watched != true }

  var activityStatus: String {
    if revealChapter == nil { return "等待揭晓" }
    return watched == true ? "已看正片 · 可回顾" : "可揭晓"
  }

  var watchHint: String? {
    guard needsWatchBeforeReveal else { return nil }
    return revealEpisode.map { "看完第 \($0) 集后揭晓" } ?? "看完对应正片后揭晓"
  }
}

func activityWorkTitle(_ work: String, catalog: Catalog?) -> String {
  catalog?.items.first { $0.slug == work }?.title ?? "作品"
}
