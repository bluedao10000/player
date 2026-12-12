import SwiftUI

struct DirectoryView: View {
  let section: FolioTab
  let catalog: ContentLoad<Catalog>
  let retry: () -> Void
  @Environment(\.dynamicTypeSize) private var textSize
  @State private var query = ""
  @State private var workFilter: String?

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 16) {
        search
        if let catalog = catalog.value {
          if section == .works { works(catalog) }
          else { entries(catalog) }
        } else if case .failed = catalog {
          DirectoryFailure(action: retry)
          if section == .works { lookupLink }
        } else {
          ProgressView("正在加载目录…")
        }
      }
      .frame(maxWidth: 760)
      .padding(.horizontal, 16)
      .padding(.bottom, 28)
      .frame(maxWidth: .infinity)
    }
    .background(ink.ignoresSafeArea())
    .scrollDismissesKeyboard(.interactively)
    .buttonStyle(.plain)
  }

  private var search: some View {
    HStack(spacing: 10) {
      Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
      TextField(section.searchPrompt, text: $query)
        .accessibilityIdentifier("catalog-search")
        .submitLabel(.search)
        .autocorrectionDisabled()
      if !query.isEmpty {
        Button { query = "" } label: {
          Image(systemName: "xmark.circle.fill")
            .foregroundStyle(.secondary)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .accessibilityLabel("清除搜索")
      }
    }
    .padding(.leading, 12)
    .padding(.trailing, 4)
    .frame(minHeight: 48)
    .editorialCard(cornerRadius: 12)
  }

  @ViewBuilder private func works(_ catalog: Catalog) -> some View {
    let results = catalog.matchingWorks(query)
    HStack(alignment: .firstTextBaseline) {
      Text("\(results.count) 部作品").font(.subheadline).foregroundStyle(.secondary)
      Spacer()
      lookupLink
    }
    if results.isEmpty {
      empty("作品")
    } else {
      LazyVGrid(columns: columns, alignment: .leading, spacing: 19) {
        ForEach(results) { CatalogWorkTile(work: $0) }
      }
    }
  }

  @ViewBuilder private func entries(_ catalog: Catalog) -> some View {
    Picker("按作品筛选", selection: $workFilter) {
      Text("全部作品").tag(nil as String?)
      ForEach(catalog.orderedWorks) { work in
        Text(work.edition.isEmpty ? work.title : work.title + " · " + work.edition)
          .tag(Optional(work.slug))
      }
    }
    .pickerStyle(.menu)
    .tint(sky)
    .accessibilityIdentifier("directory-work-filter")

    let groups = catalog.entryGroups(section == .cast ? .character : .chapter, query: query, work: workFilter)
    let count = groups.reduce(0) { $0 + $1.entries.count }
    HStack {
      Text(section == .cast ? "\(count) 位角色" : "\(count) 章故事")
        .font(.subheadline).foregroundStyle(.secondary)
      if workFilter != nil || !query.isEmpty {
        Spacer()
        Button("清除筛选") { workFilter = nil; query = "" }
          .font(.subheadline.weight(.medium)).foregroundStyle(sky)
      }
    }

    if groups.isEmpty {
      empty(section == .cast ? "角色" : "章节")
    } else if section == .cast {
      LazyVGrid(columns: columns, alignment: .leading, spacing: 19) {
        ForEach(groups.flatMap { group in group.entries.map { CatalogItem(work: group.work, entry: $0) } }) {
          PortraitTile(item: $0)
        }
      }
    } else {
      ForEach(groups) { group in
        ReaderSection(title: group.work.title) {
          ForEach(group.entries) { entry in
            StoryTile(item: CatalogItem(work: group.work, entry: entry), showsWork: false)
          }
        }
      }
    }
  }

  private var columns: [GridItem] {
    [GridItem(.adaptive(minimum: textSize.isAccessibilitySize ? 220 : 142), spacing: 12, alignment: .top)]
  }

  private var lookupLink: some View {
    NavigationLink(value: CatalogRoute.lookup) {
      Label("在网页查作品", systemImage: "arrow.up.right").font(.subheadline.weight(.semibold)).foregroundStyle(sky)
        .frame(minHeight: 44)
    }
    .accessibilityIdentifier("catalog-web-lookup")
  }

  private func empty(_ noun: String) -> some View {
    let hasFilter = workFilter != nil || !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    return Text(hasFilter ? "没找到匹配的\(noun)，试试换个关键词。" : "这里还没有\(noun)。")
      .font(.subheadline).foregroundStyle(.secondary).padding(.vertical, 10)
  }
}

struct DirectoryFailure: View {
  let action: () -> Void

  var body: some View {
    HStack {
      Text("作品目录没加载出来。").font(.subheadline).foregroundStyle(.secondary)
      Spacer(minLength: 8)
      Button("重试", action: action).font(.subheadline.weight(.semibold)).foregroundStyle(sky)
        .frame(minHeight: 44)
    }
  }
}

struct CatalogWorkTile: View {
  let work: Work

  var body: some View {
    NavigationLink(value: Page.world(work.slug)) {
      VStack(alignment: .leading, spacing: 5) {
        Artwork(path: work.image).aspectRatio(1.4, contentMode: .fit).clipShape(.rect(cornerRadius: 12))
        if !work.edition.isEmpty { Text(work.edition).font(.caption).foregroundStyle(sky) }
        Text(work.title).font(.system(.headline, design: .serif, weight: .semibold)).foregroundStyle(.primary)
        if let chapters = work.chapters, !chapters.isEmpty {
          Text("\(chapters.count) 章可读").font(.caption).foregroundStyle(.secondary)
        }
      }
      .frame(maxWidth: .infinity, alignment: .topLeading)
      .contentShape(Rectangle())
      .multilineTextAlignment(.leading)
    }
    .accessibilityIdentifier("world-" + work.slug)
  }
}

struct PortraitTile: View {
  let item: CatalogItem

  var body: some View {
    NavigationLink(value: Page.person(item.work.slug, item.entry.slug)) {
      VStack(alignment: .leading, spacing: 5) {
        Group {
          if let image = item.entry.image {
            Artwork(path: image)
          } else {
            Image(systemName: "person.crop.rectangle")
              .font(.largeTitle)
              .foregroundStyle(sky.opacity(0.6))
              .frame(maxWidth: .infinity, maxHeight: .infinity)
              .background(surfaceElevated)
              .accessibilityHidden(true)
          }
        }
        .aspectRatio(1, contentMode: .fit)
        .clipShape(.rect(cornerRadius: 14))
        Text(item.work.title).font(.caption).foregroundStyle(sky)
        Text(item.entry.title).font(.system(.headline, design: .serif, weight: .semibold)).foregroundStyle(.primary)
        if !item.entry.subtitle.isEmpty {
          Text(item.entry.subtitle).font(.caption).foregroundStyle(.secondary)
        }
      }
      .frame(maxWidth: .infinity, alignment: .topLeading)
      .contentShape(Rectangle())
      .multilineTextAlignment(.leading)
    }
    .accessibilityIdentifier("entry-" + item.entry.slug)
  }
}

struct StoryTile: View {
  let item: CatalogItem
  let showsWork: Bool
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    NavigationLink(value: Page.chapter(item.work.slug, item.entry.slug)) {
      HStack(alignment: .center, spacing: 12) {
        if item.entry.image != nil && !textSize.isAccessibilitySize {
          Artwork(path: item.entry.image).frame(width: 90, height: 72).clipShape(.rect(cornerRadius: 10))
        }
        VStack(alignment: .leading, spacing: 5) {
          let context = [showsWork ? item.work.title : "", item.entry.subtitle].filter { !$0.isEmpty }
          if !context.isEmpty { Text(context.joined(separator: " · ")).font(.caption).foregroundStyle(sky) }
          Text(item.entry.title).font(.system(.headline, design: .serif, weight: .semibold)).foregroundStyle(.primary)
          if let intro = item.entry.intro, !intro.isEmpty {
            Text(intro).font(.caption).foregroundStyle(.secondary).lineLimit(textSize.isAccessibilitySize ? nil : 2)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        Image(systemName: "chevron.right").font(.caption).foregroundStyle(sky).accessibilityHidden(true)
      }
      .multilineTextAlignment(.leading)
      .padding(10)
      .frame(minHeight: 56)
      .editorialCard(cornerRadius: 14)
      .contentShape(.rect(cornerRadius: 14))
    }
    .accessibilityIdentifier("entry-" + item.entry.slug)
  }
}
