import StoreKit
import SwiftUI

@MainActor @Observable final class StoreMembership {
  static let plus = "anime.folio.example.plus.monthly"
  static let pro = "anime.folio.example.pro.monthly"
  static let identifiers = [plus, pro]
  var products = [Product]()
  var busy = false
  var message: String?
  func load() async {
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
struct MembershipPanel: View {
  @Environment(Shelf.self) private var shelf
  @Environment(StoreMembership.self) private var store
  @State private var creditsOpen = false
  @State private var creditsIssue: String?
  @State private var manageSubscriptions = false
  // 付费档写「Plus 会员」「Pro 会员」，免费档只写「Free」。
  private var planTitle: String {
    let plan = shelf.member?.plan ?? shelf.user?.plan ?? "free"
    return plan == "free" ? "Free" : plan.capitalized + " 会员"
  }
  // 档位积分以服务端会员接口为准。
  private var planNote: String {
    let paid = (shelf.member?.plans ?? []).filter { $0.id != "free" }
      .map { "\($0.id.capitalized) 每期 \($0.credits) 积分" }
    return (paid.isEmpty ? "" : paid.joined(separator: "，") + "。") + "按月自动续期，可在 Apple 账户中管理或取消订阅。"
  }
  var body: some View {
    ReaderSection(title: planTitle) {
      if let m = shelf.member {
        Text("本期可用 \(max(0, Int((Double(m.credits) - Double(m.usedMicro) / 1e6).rounded(.down)))) / \(m.credits) 积分")
        if let end = try? Date(m.periodEnd, strategy: .iso8601) {
          Text("有效期至 " + end.formatted(date: .abbreviated, time: .omitted)).foregroundStyle(
            .secondary)
        }
        DisclosureGroup("本期积分明细", isExpanded: $creditsOpen) {
          Text("每次成功生成的问答或续写消耗 1 积分。").font(.footnote).foregroundStyle(.secondary)
          if let creditsIssue { Text(creditsIssue).font(.footnote).foregroundStyle(.secondary) }
          ForEach(m.creditUsage ?? []) { entry in
            creditRow(entry.reason == "story_scene" ? "剧情续写" : "AI 剧情问答",
              at: entry.recordedAt, value: "−" + (Double(entry.microcredits) / 1e6).formatted())
          }
          creditRow("本期额度", at: m.periodStart, value: "+" + m.credits.formatted())
        }
      }
      Text(planNote).font(.footnote)
        .foregroundStyle(.secondary)
      ForEach(store.products, id: \.id) { p in
        Button("\(p.id == StoreMembership.plus ? "Plus" : "Pro") · \(p.displayPrice) / 月") {
          Task { await store.buy(p, shelf: shelf) }
        }.buttonStyle(.bordered).disabled(store.busy || shelf.member?.plan != "free")
      }
      if let orders = shelf.member?.storeOrders, !orders.isEmpty {
        DisclosureGroup("App Store 购买记录") {
          ForEach(orders) { order in
            VStack(alignment: .leading) {
              Text(order.plan.capitalized + (order.refunded ? " · 已退款" : " · 已付款"))
              if let price = order.price_milli, let currency = order.currency, !currency.isEmpty {
                Text((Decimal(price) / 1000).formatted(.currency(code: currency)))
              }
              Text(String(order.purchased_at.prefix(10))).foregroundStyle(.secondary)
            }.frame(maxWidth: .infinity, alignment: .leading)
          }
        }
      }
      if let msg = store.message { Text(msg).font(.footnote) }
      if store.products.count < 2 { Button("重试") { Task { await store.load() } } }
      Button("恢复购买") { Task { await store.restore(shelf) } }.disabled(store.busy)
      Button("管理订阅") { manageSubscriptions = true }
      Link("订阅条款", destination: URL(string: "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/")!)
      Link("隐私政策", destination: LibraryAPI.origin.appending(path: "privacy-policy"))
    }
    .manageSubscriptionsSheet(isPresented: $manageSubscriptions)
    .task { await store.load() }
    .task(id: creditsOpen) {
      do {
        try await shelf.refreshMembership()
        creditsIssue = nil
      } catch is CancellationError {
      } catch {
        creditsIssue = "积分明细暂时无法刷新。"
      }
    }
  }

  private func creditRow(_ title: String, at timestamp: String?, value: String) -> some View {
    HStack {
      VStack(alignment: .leading) {
        Text(title)
        if let timestamp, let date = try? Date(timestamp, strategy: .iso8601) {
          Text(date.formatted(date: .numeric, time: .shortened))
            .font(.caption).foregroundStyle(.secondary)
        }
      }
      Spacer()
      Text(value).monospacedDigit()
    }.frame(maxWidth: .infinity)
  }
}
