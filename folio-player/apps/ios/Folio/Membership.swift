import StoreKit
import SwiftUI

@MainActor @Observable final class StoreMembership {
  private static func productID(_ key: String, sandboxID: String) -> String {
    if let value = Bundle.main.object(forInfoDictionaryKey: key) as? String,
       !value.isEmpty, !value.hasPrefix("$(") {
      return value
    }
    #if FOLIO_DEV || FOLIO_SANDBOX
    return sandboxID
    #else
    return ""
    #endif
  }

  static let plus = productID("FolioStorePlusMonthlyID", sandboxID: "anime.folio.example.plus.monthly")
  static let pro = productID("FolioStoreProMonthlyID", sandboxID: "anime.folio.example.pro.monthly")
  static let identifiers = plus == pro ? [] : [plus, pro].filter { !$0.isEmpty }
  var products = [Product]()
  var busy = false
  var message: String?
  func load() async {
    guard !Self.identifiers.isEmpty else {
      products = []
      message = "会员订阅暂未开放。"
      return
    }
    do {
      let available = try await Product.products(for: Self.identifiers)
      products = Self.identifiers.compactMap { id in
        available.first { $0.id == id && $0.type == .autoRenewable &&
          $0.subscription?.subscriptionPeriod.unit == .month && $0.subscription?.subscriptionPeriod.value == 1 }
      }
      message = products.count == 2 ? nil : "部分会员套餐暂时无法购买。"
    } catch { message = "暂时无法连接 App Store，请稍后重试。" }
  }
  @discardableResult
  func deliver(_ result: VerificationResult<StoreKit.Transaction>, shelf: Shelf) async throws -> Bool {
    guard case .verified(let tx) = result else { throw AccountError.message("购买记录暂时没核验通过，请稍后点「恢复购买」重试。") }
    guard Self.identifiers.contains(tx.productID), let owner = shelf.user?.id,
      let id = UUID(uuidString: owner), tx.appAccountToken == id
    else { return false }
    _ = try await shelf.call(
      "native/store/receipt", ["signedTransaction": result.jwsRepresentation])
    await tx.finish()
    return true
  }
  func buy(_ p: Product, shelf: Shelf) async {
    guard !busy, let owner = shelf.user?.id, let id = UUID(uuidString: owner) else { return }
    busy = true
    defer { busy = false }
    do {
      try await shelf.refresh()
      guard shelf.user?.id == owner, shelf.member?.plan == "free" else {
        throw AccountError.message("当前会员已生效。")
      }
      for await result in StoreKit.Transaction.unfinished {
        if case .verified(let tx) = result, tx.appAccountToken == id,
          Self.identifiers.contains(tx.productID)
        {
          try await deliver(result, shelf: shelf)
          try await shelf.refreshMembership()
          message = "已同步之前的购买记录。"
          return
        }
      }
      switch try await p.purchase(options: [.appAccountToken(id)]) {
      case .success(let result):
        guard shelf.user?.id == owner else { throw AccountError.message("请先登录当时购买会员的账户。") }
        guard try await deliver(result, shelf: shelf) else {
          throw AccountError.message("请先登录当时购买会员的账户。")
        }
        try await shelf.refreshMembership()
        message = shelf.member?.plan == "free" ? "购买记录已同步，请稍后查看会员状态。" : "会员已生效。"
      case .pending: message = "付款还在确认中，确认后会自动生效。"
      case .userCancelled: message = nil
      @unknown default: message = "请稍后查看购买记录。"
      }
    } catch { message = error.localizedDescription }
  }
  func restore(_ shelf: Shelf) async {
    guard !busy else { return }
    busy = true
    defer { busy = false }
    do {
      try await AppStore.sync()
      var matched = false
      for await t in StoreKit.Transaction.all {
        if case .verified(let tx) = t, Self.identifiers.contains(tx.productID) {
          if try await deliver(t, shelf: shelf) { matched = true }
        }
      }
      try await shelf.refreshMembership()
      message = matched ? "已恢复当前账户的订阅记录。" : "没有找到与当前读者账户绑定的订阅记录。"
    } catch { message = error.localizedDescription }
  }
  func observe(_ shelf: Shelf) async {
    for await r in StoreKit.Transaction.unfinished {
      do { if try await deliver(r, shelf: shelf) { try await shelf.refreshMembership() } }
      catch { message = error.localizedDescription }
    }
    // Store notifications normally settle renewals. This also syncs the
    // current period when the device sees it before the server notification.
    for await r in StoreKit.Transaction.currentEntitlements {
      do { if try await deliver(r, shelf: shelf) { try await shelf.refreshMembership() } }
      catch { message = error.localizedDescription }
    }
    for await r in StoreKit.Transaction.updates {
      do { if try await deliver(r, shelf: shelf) { try await shelf.refreshMembership() } }
      catch { message = error.localizedDescription }
    }
  }
}
extension Shelf {
  var membershipPlan: String { member?.plan ?? user?.plan ?? "free" }
  var membershipTitle: String {
    membershipPlan == "free" ? "Free" : membershipPlan.capitalized + " 会员"
  }

  fileprivate var membershipTint: Color {
    switch membershipPlan {
    case "plus": sakura
    case "pro": starlightGold
    default: .secondary
    }
  }
}

enum MembershipLinks {
  static let terms = URL(string: "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/")!
  static var privacy: URL { LibraryAPI.origin.appending(path: "privacy-policy") }
}

@MainActor private enum MembershipDates {
  private static let day = formatter("yyyy年M月d日")
  private static let dateTime = formatter("yyyy年M月d日 HH:mm")

  static func text(_ timestamp: String, includesTime: Bool = false) -> String? {
    let date = (try? Date(timestamp, strategy: Date.ISO8601FormatStyle(timeZoneSeparator: .colon)))
      ?? (try? Date(timestamp, strategy: Date.ISO8601FormatStyle(
        timeZoneSeparator: .colon, includingFractionalSeconds: true)))
    return date.map { (includesTime ? dateTime : day).string(from: $0) }
  }

  private static func formatter(_ pattern: String) -> DateFormatter {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "zh_CN")
    formatter.calendar = Calendar(identifier: .gregorian)
    formatter.timeZone = TimeZone(identifier: "Asia/Shanghai")
    formatter.dateFormat = pattern
    return formatter
  }
}

struct MembershipHero: View {
  @Environment(Shelf.self) private var shelf
  @Environment(\.dynamicTypeSize) private var textSize
  let reader: ReaderState
  let openMembership: () -> Void
  let openCredits: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      let identityLayout = textSize.isAccessibilitySize
        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
        : AnyLayout(HStackLayout(alignment: .center, spacing: 8))
      identityLayout {
        HStack(spacing: 11) {
          EditorialIcon(name: "person.crop.circle", size: 44)
          VStack(alignment: .leading, spacing: 4) {
            Text(reader.email ?? "读者账户")
              .font(.headline)
              .lineLimit(textSize.isAccessibilitySize ? nil : 1)
              .truncationMode(.middle)
            Text(reader.providerStatus)
              .font(.caption).foregroundStyle(.secondary)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        Button(action: openMembership) {
          EditorialBadge(title: shelf.membershipTitle, tint: shelf.membershipTint, icon: "chevron.right")
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("打开会员与积分")
      }

      EditorialDivider()
      CreditBalance(member: shelf.member, openDetails: openCredits)

      EditorialDivider()
      if shelf.membershipPlan == "free" {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 10) {
            upgradeMessage
            Spacer(minLength: 0)
            upgradeButton
          }
          VStack(alignment: .leading, spacing: 6) {
            upgradeMessage
            upgradeButton
          }
        }
      } else {
        Label("会员权益生效中", systemImage: "checkmark.circle")
          .font(.caption.weight(.medium)).foregroundStyle(emerald)
      }
    }
    .padding(16)
    .editorialCard(cornerRadius: 22, glow: true)
  }

  private var upgradeMessage: some View {
    Text("解锁更多 AI 陪聊与续写")
      .font(.footnote).foregroundStyle(.secondary)
  }

  private var upgradeButton: some View {
    Button(action: openMembership) {
      Text("升级会员").font(.subheadline.bold())
        .foregroundStyle(ink)
        .padding(.horizontal, 14).padding(.vertical, 7)
        .background(sakura, in: Capsule())
        .frame(minHeight: 44).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}

private struct CreditBalance: View {
  let member: MemberInfo?
  var openDetails: (() -> Void)?

  private var available: Double? {
    member.map { max(0, Double($0.credits) - Double($0.usedMicro) / 1_000_000) }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 7) {
      ViewThatFits(in: .horizontal) {
        HStack(alignment: .center) {
          balance
          Spacer(minLength: 8)
          detailsButton
        }
        VStack(alignment: .leading, spacing: 4) {
          balance
          detailsButton
        }
      }
      if let member, let available {
        EditorialProgress(
          fraction: member.credits > 0 ? available / Double(member.credits) : 0, height: 6)
        if let date = MembershipDates.text(member.periodEnd) {
          Text("有效期至 \(date)")
            .font(.caption).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
      }
    }
  }

  private var balance: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text("本期可用").font(.caption).foregroundStyle(.secondary)
      if let member, let available {
        let remaining = available.formatted(.number.precision(.fractionLength(0)).rounded(rule: .down))
        let total = member.credits.formatted()
        let number = Text(remaining).font(.title2.bold()).foregroundStyle(starlight)
        let allowance = Text(" / \(total) 积分").font(.subheadline).foregroundStyle(.secondary)
        Text("\(number)\(allowance)")
          .monospacedDigit()
          .accessibilityLabel("\(remaining) 积分，共 \(total) 积分")
      } else {
        Text("积分待同步").font(.subheadline).foregroundStyle(.secondary)
      }
    }
  }

  @ViewBuilder private var detailsButton: some View {
    if let openDetails {
      Button(action: openDetails) {
        Text("明细").font(.subheadline.weight(.semibold))
          .foregroundStyle(sky)
          .padding(.horizontal, 14).padding(.vertical, 7)
          .background(surfaceElevated, in: Capsule())
          .frame(minHeight: 44).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("本期积分明细")
    }
  }
}

private enum MonthlyPlan: String, CaseIterable {
  case plus, pro

  @MainActor var productID: String { self == .plus ? StoreMembership.plus : StoreMembership.pro }
  var title: String { rawValue.capitalized + " 会员" }

  func credits(in membership: MemberInfo?) -> Int? {
    membership?.plans?.first { $0.id == rawValue }?.credits
  }
}

struct MembershipSheet: View {
  @Environment(Shelf.self) private var shelf
  @Environment(StoreMembership.self) private var store
  @State private var loadingProducts = true
  @State private var productAttempt = 0
  let onManageSubscriptions: () -> Void

  private var planNote: String {
    let credits = MonthlyPlan.allCases.compactMap { plan in
      plan.credits(in: shelf.member).map { "\(plan.rawValue.capitalized) 每月 \($0) 积分" }
    }.joined(separator: "，")
    let renewal = "订阅按月自动续期，可在 Apple 账户中管理或取消订阅。"
    return credits.isEmpty ? renewal : credits + "。" + renewal
  }

  var body: some View {
    EditorialSheet(title: "会员与积分") {
      VStack(alignment: .leading, spacing: 12) {
        EditorialBadge(title: shelf.membershipTitle, tint: shelf.membershipTint)
        CreditBalance(member: shelf.member)
      }
      .padding(16)
      .editorialCard(cornerRadius: 22, glow: true)

      ReaderSection(title: "会员套餐") {
        ForEach(MonthlyPlan.allCases, id: \.self) { plan in
          planCard(plan)
        }
        if let message = store.message {
          Text(message).font(.footnote).foregroundStyle(.secondary)
        }
        if loadingProducts {
          ProgressView("正在加载会员套餐…").font(.footnote)
        } else if store.products.count < StoreMembership.identifiers.count {
          Button("重试") {
            loadingProducts = true
            productAttempt += 1
          }
          .buttonStyle(EditorialButtonStyle())
        }
        Text(planNote).font(.footnote).foregroundStyle(.secondary)
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 8) {
            restoreButton
            manageButton
          }
          VStack(spacing: 8) {
            restoreButton
            manageButton
          }
        }
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 14) { legalLinks }
          VStack(spacing: 0) { legalLinks }
        }
        .font(.footnote)
        .frame(maxWidth: .infinity)
      }

      ReaderSection(title: "本期积分明细") {
        CreditUsageCard()
      }
      if let orders = shelf.member?.storeOrders, !orders.isEmpty {
        ReaderSection(title: "App Store 购买记录") {
          VStack(spacing: 0) {
            ForEach(orders) { order in
              if order.id != orders.first?.id { EditorialDivider(leading: 14) }
              purchaseRow(order)
            }
          }
          .editorialCard()
        }
      }
    }
    .task(id: productAttempt) {
      await store.load()
      loadingProducts = false
    }
  }

  private func planCard(_ plan: MonthlyPlan) -> some View {
    let product = store.products.first { $0.id == plan.productID }
    let currentPlan = shelf.membershipPlan

    return VStack(alignment: .leading, spacing: 10) {
      ViewThatFits(in: .horizontal) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          planTitle(plan)
          Spacer(minLength: 4)
          planPrice(product)
        }
        VStack(alignment: .leading, spacing: 6) {
          planTitle(plan)
          planPrice(product)
        }
      }
      if let credits = plan.credits(in: shelf.member) {
        Text("每月 \(credits) 积分")
          .font(.subheadline).monospacedDigit().foregroundStyle(sky)
      }

      if currentPlan == plan.rawValue {
        Label("当前会员", systemImage: "checkmark.circle")
          .font(.subheadline.weight(.medium)).foregroundStyle(sky)
      } else if currentPlan == "free", let product {
        Button("订阅 \(plan.rawValue.capitalized)") {
          Task { await store.buy(product, shelf: shelf) }
        }
        .buttonStyle(EditorialButtonStyle(prominent: plan == .plus))
        .disabled(store.busy || shelf.member?.plan != "free")
      } else if MonthlyPlan(rawValue: currentPlan) != nil {
        Text("可在下方「管理订阅」中切换套餐。")
          .font(.caption).foregroundStyle(.secondary)
      }
    }
    .padding(16)
    .frame(maxWidth: .infinity, alignment: .leading)
    .editorialCard(glow: plan == .plus)
  }

  private func planTitle(_ plan: MonthlyPlan) -> some View {
    HStack(spacing: 7) {
      Text(plan.title).font(.headline).foregroundStyle(plan == .pro ? starlightGold : starlight)
      if plan == .plus { EditorialBadge(title: "推荐", tint: starlightGold, highlighted: true) }
    }
  }

  @ViewBuilder private func planPrice(_ product: Product?) -> some View {
    if let product {
      Text("\(product.displayPrice) / 月").font(.headline).monospacedDigit()
    } else if !loadingProducts {
      Text("暂时无法购买").font(.caption).foregroundStyle(.secondary)
    }
  }

  private var restoreButton: some View {
    Button {
      Task { await store.restore(shelf) }
    } label: {
      HStack(spacing: 8) {
        Text("恢复购买")
        if store.busy { ProgressView().controlSize(.small) }
      }
    }
    .buttonStyle(EditorialButtonStyle())
    .disabled(store.busy)
  }

  private var manageButton: some View {
    Button("管理订阅", action: onManageSubscriptions)
      .buttonStyle(EditorialButtonStyle())
  }

  @ViewBuilder private var legalLinks: some View {
    Link("订阅条款", destination: MembershipLinks.terms)
      .foregroundStyle(.secondary).frame(minHeight: 44)
    Link("隐私政策", destination: MembershipLinks.privacy)
      .foregroundStyle(.secondary).frame(minHeight: 44)
  }

  private func purchaseRow(_ order: MemberInfo.StoreOrder) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(order.plan.capitalized + (order.refunded ? " · 已退款" : " · 已付款"))
        .font(.subheadline.weight(.medium))
      if let price = order.price_milli, let currency = order.currency, !currency.isEmpty {
        Text((Decimal(price) / 1000).formatted(.currency(code: currency)))
          .font(.subheadline).monospacedDigit()
      }
      if let date = MembershipDates.text(order.purchased_at) {
        Text(date).font(.caption).foregroundStyle(.secondary)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 14).padding(.vertical, 10)
    .accessibilityElement(children: .combine)
  }
}

struct CreditsSheet: View {
  var body: some View {
    EditorialSheet(title: "本期积分明细") {
      CreditUsageCard()
    }
  }
}

private struct CreditUsageCard: View {
  @Environment(Shelf.self) private var shelf
  @State private var loading = true
  @State private var issue: String?
  @State private var attempt = 0

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("每次成功生成的问答或续写消耗 1 积分。").font(.footnote).foregroundStyle(.secondary)
      if loading && shelf.member == nil {
        ProgressView("正在刷新积分…").font(.footnote)
      }
      if let issue {
        Text(issue).font(.footnote).foregroundStyle(.secondary)
        Button("重试") {
          loading = true
          self.issue = nil
          attempt += 1
        }
        .buttonStyle(EditorialButtonStyle())
      }
      if let member = shelf.member {
        VStack(spacing: 0) {
          ForEach(member.creditUsage ?? []) { entry in
            creditRow(entry.reason == "story_scene" ? "剧情续写" : "AI 剧情问答",
              at: entry.recordedAt, value: "−" + (Double(entry.microcredits) / 1_000_000).formatted(),
              tint: .secondary)
            EditorialDivider(leading: 14)
          }
          creditRow("本期额度", at: member.periodStart, value: "+" + member.credits.formatted(), tint: emerald)
        }
        .editorialCard()
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .task(id: attempt) {
      do {
        try await shelf.refreshMembership()
        issue = nil
      } catch {
        if !Task.isCancelled { issue = "积分明细暂时无法刷新。" }
      }
      loading = false
    }
  }

  private func creditRow(_ title: String, at timestamp: String?, value: String, tint: Color) -> some View {
    HStack {
      VStack(alignment: .leading, spacing: 4) {
        Text(title).foregroundStyle(.primary)
        if let timestamp, let date = MembershipDates.text(timestamp, includesTime: true) {
          Text(date).font(.caption).foregroundStyle(.secondary)
        }
      }
      Spacer(minLength: 8)
      Text(value).monospacedDigit().foregroundStyle(tint)
    }
    .font(.subheadline)
    .frame(maxWidth: .infinity, minHeight: 44)
    .padding(.horizontal, 14).padding(.vertical, 7)
    .accessibilityElement(children: .combine)
  }
}
