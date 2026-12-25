import SwiftUI

enum DirectorySection: String, CaseIterable {
  case works, cast, episodes

  var title: String {
    switch self {
    case .works: "作品"
    case .cast: "角色"
    case .episodes: "分集"
    }
  }
}

struct ReaderSegments<Option: Hashable>: View {
  let options: [Option]
  @Binding var selection: Option
  let label: String
  let title: (Option) -> String
  let identifier: (Option) -> String
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    Group {
      if textSize.isAccessibilitySize {
        VStack(spacing: 2) { segments }
      } else {
        HStack(spacing: 2) { segments }
      }
    }
    .padding(3)
    .editorialCard(cornerRadius: 12)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(label)
  }

  private var segments: some View {
    ForEach(options, id: \.self) { option in
      let isSelected = selection == option
      Button {
        selection = option
      } label: {
        Text(title(option))
          .font(.subheadline.weight(isSelected ? .semibold : .medium))
          .foregroundStyle(isSelected ? starlight : editorialMuted)
          .multilineTextAlignment(.center)
          .padding(.horizontal, 4)
          .padding(.vertical, 6)
          .frame(maxWidth: .infinity, minHeight: 44)
          .background(isSelected ? surfaceElevated : .clear, in: .rect(cornerRadius: 9))
          .contentShape(.rect(cornerRadius: 9))
      }
      .buttonStyle(.plain)
      .accessibilityAddTraits(isSelected ? .isSelected : [])
      .accessibilityIdentifier(identifier(option))
    }
  }
}

struct DirectoryView: View {
  @Binding var section: DirectorySection
  @Binding var query: String
  let catalog: ContentLoad<Catalog>
  let retry: () -> Void
  @Environment(\.dynamicTypeSize) private var textSize
  @FocusState private var searchFocused: Bool
  @State private var workFilters: [DirectorySection: String] = [:]

  private var isSearching: Bool { !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
  private var workFilter: String? { workFilters[section] }

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 16) {
        search
        if !isSearching {
          ReaderSegments(options: DirectorySection.allCases, selection: $section,
            label: "书库分类", title: { $0.title }, identifier: { "library-section-" + $0.rawValue })
        }
        if let catalog = catalog.value {
          if isSearching {
            searchResults(catalog)
          } else if section == .works {
            works(catalog)
          } else {
            entries(catalog)
          }
        } else if case .failed = catalog {
          DirectoryFailure(action: retry)
          lookupLink
        } else {
          ProgressView("正在加载书库…")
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
      TextField("搜索作品、角色或章节", text: $query)
        .focused($searchFocused)
        .accessibilityIdentifier("catalog-search")
        .submitLabel(.search)
        .onSubmit { searchFocused = false }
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
    let results = catalog.matchingWorks("")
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
    workPicker(catalog)

    let groups = catalog.entryGroups(section == .cast ? .character : .chapter, query: "", work: workFilter)
    let count = groups.reduce(0) { $0 + $1.entries.count }
    HStack {
      Text(section == .cast ? "\(count) 位角色" : "\(count) 集")
        .font(.subheadline).foregroundStyle(.secondary)
      if workFilter != nil {
        Spacer()
        Button("清除筛选") { workFilters[section] = nil }
          .font(.subheadline.weight(.medium)).foregroundStyle(sky)
          .frame(minHeight: 44)
      }
    }

    if groups.isEmpty {
      empty(section == .cast ? "角色" : "章节")
    } else if section == .cast {
      LazyVGrid(columns: columns, alignment: .leading, spacing: 19) {
        ForEach(catalogItems(groups)) { PortraitTile(item: $0) }
      }
    } else {
      ForEach(groups) { group in
        ReaderSection(title: group.work.title) {
          ForEach(group.entries) { entry in
            EpisodeTile(item: CatalogItem(work: group.work, entry: entry), showsWork: false)
          }
        }
      }
    }
  }

  private func workPicker(_ catalog: Catalog) -> some View {
    Picker("按作品筛选", selection: Binding(get: { workFilter }, set: { workFilters[section] = $0 })) {
      Text("全部作品").tag(nil as String?)
      ForEach(catalog.orderedWorks) { work in
        Text(work.edition.isEmpty ? work.title : work.title + " · " + work.edition)
          .tag(Optional(work.slug))
      }
    }
    .pickerStyle(.menu)
    .tint(sky)
    .frame(minHeight: 44)
    .accessibilityIdentifier("directory-work-filter")
  }

  @ViewBuilder private func searchResults(_ catalog: Catalog) -> some View {
    let works = catalog.matchingWorks(query).filter { workFilter == nil || $0.slug == workFilter }
    let cast = catalogItems(catalog.entryGroups(.character, query: query, work: workFilter))
    let chapters = catalogItems(catalog.entryGroups(.chapter, query: query, work: workFilter))
    workPicker(catalog)
    if works.isEmpty && cast.isEmpty && chapters.isEmpty {
      if workFilter != nil {
        VStack(alignment: .leading, spacing: 4) {
          Text("这部作品中没有匹配的结果。")
            .font(.subheadline).foregroundStyle(.secondary)
          Button("在全部作品中搜索") { workFilters[section] = nil }
            .font(.subheadline.weight(.medium)).foregroundStyle(sky)
            .frame(minHeight: 44)
            .accessibilityIdentifier("catalog-search-all")
        }
      } else {
        Text("没找到匹配的作品、角色或章节，试试换个关键词。")
          .font(.subheadline).foregroundStyle(.secondary)
          .padding(.vertical, 10)
      }
    }
    if !works.isEmpty {
      ReaderSection(title: "作品") {
        LazyVStack(spacing: 0) {
          ForEach(works) { work in
            if work.id != works.first?.id { EditorialDivider(leading: 54) }
            NavigationLink(value: Page.world(work.slug)) {
              EditorialRow(title: work.title, icon: "books.vertical",
                detail: work.edition.isEmpty ? nil : work.edition)
            }
            .accessibilityIdentifier("world-" + work.slug)
          }
        }
        .editorialCard()
      }
    }
    if !cast.isEmpty {
      ReaderSection(title: "角色") {
        entryResults(cast, kind: .character)
      }
    }
    if !chapters.isEmpty {
      ReaderSection(title: "分集") {
        entryResults(chapters, kind: .chapter)
      }
    }
  }

  private func catalogItems(_ groups: [CatalogGroup]) -> [CatalogItem] {
    groups.flatMap { group in group.entries.map { CatalogItem(work: group.work, entry: $0) } }
  }

  private func entryResults(_ items: [CatalogItem], kind: CatalogEntryKind) -> some View {
    LazyVStack(spacing: 0) {
      ForEach(items) { item in
        if item.id != items.first?.id { EditorialDivider(leading: 54) }
        let page: Page = switch kind {
        case .character: .person(item.work.slug, item.entry.slug)
        case .chapter: .chapter(item.work.slug, item.entry.slug)
        }
        NavigationLink(value: page) {
          EditorialRow(title: item.entry.title, icon: kind == .character ? "person" : "book",
            detail: item.work.title)
        }
        .accessibilityIdentifier("entry-" + item.entry.slug)
      }
    }
    .editorialCard()
  }

  private var columns: [GridItem] {
    [GridItem(.adaptive(minimum: textSize.isAccessibilitySize ? 220 : 142), spacing: 12, alignment: .top)]
  }

  private var lookupLink: some View {
    NavigationLink(value: Page.lookup) {
      Label("在网页查作品", systemImage: "arrow.up.right").font(.subheadline.weight(.semibold)).foregroundStyle(sky)
        .frame(minHeight: 44)
    }
    .accessibilityIdentifier("catalog-web-lookup")
  }

  private func empty(_ noun: String) -> some View {
    Text(workFilter == nil ? "这里还没有\(noun)。" : "这部作品还没有\(noun)。")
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
          Text("\(chapters.count) 集").font(.caption).foregroundStyle(.secondary)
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

struct EpisodeTile: View {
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
