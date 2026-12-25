import AuthenticationServices
import CryptoKit
import SwiftUI
@preconcurrency import WechatOpenSDK

@MainActor final class WechatLogin: NSObject, @preconcurrency WXApiDelegate {
  static let shared = WechatLogin()
  private var registered = false

  private static var registration: (appID: String, link: URL)? {
    guard let app = Bundle.main.object(forInfoDictionaryKey: "FolioWechatAppID") as? String,
      app.range(of: #"^wx[a-zA-Z0-9]+$"#, options: .regularExpression) != nil,
      let value = Bundle.main.object(forInfoDictionaryKey: "FolioWechatLink") as? String,
      let link = URL(string: value), link.scheme == "https", link.host != nil,
      link.user == nil, link.password == nil, link.query == nil, link.fragment == nil,
      link.path.range(of: #"^/(?:[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*)?/?$"#, options: .regularExpression) != nil,
      value.hasSuffix("/")
    else { return nil }
    return (app, link)
  }

  private func registerIfNeeded() -> Bool {
    if registered { return true }
    guard let configuration = Self.registration else { return false }
    registered = WXApi.registerApp(configuration.appID, universalLink: configuration.link.absoluteString)
    return registered
  }

  var available: Bool { registerIfNeeded() && WXApi.isWXAppInstalled() }
  private var response: CheckedContinuation<String, Error>?
  private var state: String?
  private var timeout: Task<Void, Never>?
  private func finish(_ result: Result<String, Error>) {
    timeout?.cancel()
    let reply = response
    response = nil
    state = nil
    reply?.resume(with: result)
  }
  func authorize() async throws -> String {
    guard response == nil else { throw AccountError.message("微信授权正在进行中。") }
    guard available else { throw AccountError.message("微信登录暂不可用。") }
    let challenge = UUID().uuidString
    let req = SendAuthReq()
    req.scope = "snsapi_userinfo"
    req.state = challenge
    return try await withCheckedThrowingContinuation { continuation in
      response = continuation
      state = challenge
      timeout = Task {
        try? await Task.sleep(for: .seconds(180))
        if !Task.isCancelled && state == challenge {
          finish(.failure(AccountError.message("微信授权已过期。")))
        }
      }
      WXApi.send(req) { ok in
        Task { @MainActor in
          if !ok && self.state == challenge {
            self.finish(.failure(AccountError.message("无法打开微信。")))
          }
        }
      }
    }
  }
  func onResp(_ resp: BaseResp) {
    guard let auth = resp as? SendAuthResp, response != nil else { return }
    if let callbackState = auth.state, !callbackState.isEmpty, callbackState != state { return }
    guard auth.errCode == 0 else {
      finish(.failure(AccountError.message("微信授权未完成。")))
      return
    }
    guard auth.state == state, let code = auth.code, !code.isEmpty else {
      finish(.failure(AccountError.message("微信授权已失效，请重试。")))
      return
    }
    finish(.success(code))
  }

  func handle(_ url: URL) {
    guard response != nil, let configuration = Self.registration,
      url.scheme == configuration.appID, registerIfNeeded()
    else { return }
    _ = WXApi.handleOpen(url, delegate: self)
  }

  func handle(_ activity: NSUserActivity) {
    guard response != nil, let url = activity.webpageURL,
      let configuration = Self.registration,
      url.scheme == configuration.link.scheme, url.host == configuration.link.host,
      url.port == configuration.link.port,
      url.absoluteString.hasPrefix(configuration.link.absoluteString),
      registerIfNeeded()
    else { return }
    _ = WXApi.handleOpenUniversalLink(activity, delegate: self)
  }
}

extension ReaderState {
  var linkedProviders: [String] {
    var providers: [String] = []
    if appleLinked == true { providers.append("Apple") }
    if mobileWechatLinked == true { providers.append("微信") }
    if email != nil { providers.append("邮箱") }
    return providers
  }

  var providerStatus: String {
    if linkedProviders.isEmpty { return "尚未绑定登录方式" }
    var statuses = linkedProviders.map { $0 == "Apple" ? "Apple 已绑定" : "\($0)已绑定" }
    if email == nil { statuses.append("邮箱未绑定") }
    return statuses.joined(separator: " · ")
  }
}

struct ReaderAccountPanel: View {
  var forChat = false
  @Environment(Shelf.self) private var shelf
  @State private var busy = false

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if !shelf.accountReady {
        ProgressView("正在准备账户…")
      } else if let user = shelf.user, user.pending {
        panelTitle("同步书架与阅读进度", icon: "arrow.triangle.2.circlepath", tint: sky)
        Text("要把这台设备上的书架和阅读进度同步到账户吗？")
          .font(.subheadline).foregroundStyle(.secondary)
        Button("合并到我的账户") { action { try await shelf.decide(true) } }
          .buttonStyle(EditorialButtonStyle(prominent: true))
        Button("跳过，仅保留在本机") { action { try await shelf.decide(false) } }
          .buttonStyle(EditorialButtonStyle())
      } else if shelf.user == nil && shelf.token != nil {
        panelTitle("读者账户", icon: "person.crop.circle")
        Button("重试登录") { action { try await shelf.refresh() } }
          .buttonStyle(EditorialButtonStyle())
      } else if shelf.user == nil {
        VStack(spacing: 7) {
          Image("FolioPlane").resizable().scaledToFit().frame(width: 50, height: 50)
            .accessibilityHidden(true)
          Text(forChat ? "登录后接着聊" : "登录后，换台设备也能接着看")
            .font(.title3.bold()).foregroundStyle(starlight)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier(forChat ? "exploration-login" : "account-login")
          Text(forChat ? "试聊记录会存到这个账户，没发出的话会留在输入框里。" : "书架、阅读进度和聊天记录会跟着你的账户走。")
            .font(.subheadline).foregroundStyle(.secondary)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 6)
        ReaderSignInControls()
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(16)
    .editorialCard(cornerRadius: 22, glow: true)
    .disabled(busy)
  }

  private func panelTitle(_ title: String, icon: String, tint: Color = sakura) -> some View {
    HStack(spacing: 10) {
      EditorialIcon(name: icon, tint: tint)
      Text(title).font(.headline).accessibilityAddTraits(.isHeader)
    }
  }

  private func action(_ job: @escaping @MainActor () async throws -> Void) {
    guard !busy else { return }
    busy = true
    Task {
      defer { busy = false }
      do { try await job() } catch {
        if !(error is CancellationError) { shelf.issue = error.localizedDescription }
      }
    }
  }
}

struct AccountLinkingSheet: View {
  @Environment(Shelf.self) private var shelf
  let readerID: String

  var body: some View {
    EditorialSheet(title: "管理登录方式") {
      if let reader = shelf.user, reader.id == readerID {
        ReaderSignInControls(reader: reader)
      }
    }
  }
}

private struct ReaderSignInControls: View {
  @Environment(Shelf.self) private var shelf
  var reader: ReaderState?
  @State private var nonce: String?
  @State private var challengeFailed = false
  @State private var challengeAttempt = 0
  @State private var emailExpanded = false
  @State private var email = ""
  @State private var code = ""
  @State private var sent = false
  @State private var busy = false
  @State private var linkingIssue: String?

  var body: some View {
    VStack(alignment: .leading, spacing: reader == nil ? 8 : 12) {
      if let reader {
        providerCard("Apple 账户", icon: "apple.logo", linked: reader.appleLinked == true) {
          appleButton
        }
        if WechatLogin.shared.available {
          providerCard("微信", icon: "bubble.left.and.bubble.right", linked: reader.mobileWechatLinked == true) {
            wechatButton
          }
        }
        providerCard("邮箱", icon: "envelope", linked: reader.email != nil, detail: reader.email) {
          emailControls
        }
      } else {
        if WechatLogin.shared.available { wechatButton }
        appleButton
        emailControls
      }
    }
    .disabled(busy)
    .alert(reader == nil ? "登录没成功" : "绑定没成功", isPresented: Binding(
      get: { linkingIssue != nil }, set: { if !$0 { linkingIssue = nil } })
    ) {
      Button("好") { linkingIssue = nil }
    } message: {
      Text(linkingIssue ?? "")
    }
  }

  private func providerCard<Controls: View>(
    _ title: String, icon: String, linked: Bool, detail: String? = nil, @ViewBuilder controls: () -> Controls
  ) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 0) {
          EditorialRow(title: title, icon: icon, detail: detail, accessory: nil)
          linkStatus(linked)
        }
        VStack(alignment: .leading, spacing: 0) {
          EditorialRow(title: title, icon: icon, detail: detail, accessory: nil)
          linkStatus(linked).padding(.leading, 14).padding(.bottom, 8)
        }
      }
      if !linked {
        controls().padding(.horizontal, 14).padding(.bottom, 12)
      }
    }
    .editorialCard()
  }

  @ViewBuilder private func linkStatus(_ linked: Bool) -> some View {
    if linked {
      EditorialBadge(title: "已绑定", tint: emerald, icon: "checkmark")
        .padding(.trailing, 14)
    } else {
      Text("未绑定").font(.caption).foregroundStyle(.secondary)
        .padding(.trailing, 14)
    }
  }

  private var appleButton: some View {
    VStack(spacing: 6) {
      SignInWithAppleButton(reader == nil ? .signIn : .continue) { req in
        if let nonce {
          req.nonce = SHA256.hash(data: Data(nonce.utf8)).map { String(format: "%02x", $0) }
            .joined()
        }
      } onCompletion: { result in
        guard let nonce else { return }
        action {
          defer {
            self.nonce = nil
            challengeAttempt += 1
          }
          let credential = try result.get().credential as? ASAuthorizationAppleIDCredential
          guard let bytes = credential?.identityToken,
            let token = String(data: bytes, encoding: .utf8)
          else { throw AccountError.message("未收到 Apple 授权。") }
          try await shelf.login(
            reader == nil ? "native/apple" : "native/link/apple",
            body: ["token": token, "nonce": nonce, "bundle": Bundle.main.bundleIdentifier ?? ""])
        }
      }
      .signInWithAppleButtonStyle(.white)
      .frame(height: 50)
      .clipShape(.rect(cornerRadius: 14))
      .disabled(nonce == nil)
      if challengeFailed {
        Button(reader == nil ? "重试 Apple 登录" : "重试 Apple 授权") {
          challengeFailed = false
          challengeAttempt += 1
        }
        .buttonStyle(EditorialButtonStyle())
      }
    }
    .task(id: challengeAttempt) { await challenge() }
  }

  private var wechatButton: some View {
    Button {
      action {
        let session = shelf.token
        let code = try await WechatLogin.shared.authorize()
        guard shelf.token == session else { throw CancellationError() }
        try await shelf.login(
          reader == nil ? "native/wechat" : "native/link/wechat", body: ["code": code])
      }
    } label: {
      Label(reader == nil ? "微信登录" : "绑定微信", systemImage: "bubble.left.and.bubble.right.fill")
        .font(.headline).foregroundStyle(Color(red: 0.01, green: 0.12, blue: 0.06))
        .padding(.horizontal, 12).padding(.vertical, 8)
        .frame(maxWidth: .infinity, minHeight: 50)
        .background(Color(red: 0.03, green: 0.76, blue: 0.38), in: .rect(cornerRadius: 14))
    }
    .buttonStyle(.plain)
  }

  private var emailControls: some View {
    VStack(alignment: .leading, spacing: 8) {
      Button {
        emailExpanded.toggle()
      } label: {
        HStack {
          Image(systemName: "envelope").accessibilityHidden(true)
          Text(reader == nil ? "邮箱验证码登录" : "绑定邮箱")
          Image(systemName: emailExpanded ? "chevron.up" : "chevron.down")
            .font(.caption.weight(.semibold)).accessibilityHidden(true)
        }
        .font(.subheadline.weight(.medium)).foregroundStyle(sky)
        .padding(.horizontal, 14).padding(.vertical, 8)
        .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityValue(emailExpanded ? "已展开" : "已折叠")

      if emailExpanded {
        let fieldShape = RoundedRectangle(cornerRadius: 14)
        TextField("邮箱", text: $email)
          .keyboardType(.emailAddress).textContentType(.emailAddress)
          .textInputAutocapitalization(.never).autocorrectionDisabled().disabled(sent)
          .padding(.horizontal, 14).frame(minHeight: 44)
          .background(surfaceElevated, in: fieldShape)
          .overlay { fieldShape.strokeBorder(hairline, lineWidth: 0.5).allowsHitTesting(false) }
        if sent {
          TextField("6 位验证码", text: $code)
            .keyboardType(.numberPad).textContentType(.oneTimeCode)
            .padding(.horizontal, 14).frame(minHeight: 44)
            .background(surfaceElevated, in: fieldShape)
            .overlay { fieldShape.strokeBorder(hairline, lineWidth: 0.5).allowsHitTesting(false) }
          Button(reader == nil ? "验证码登录" : "确认绑定邮箱") {
            action {
              try await shelf.login(
                reader == nil ? "verify" : "email/link", body: ["email": email, "code": code])
              sent = false
              code = ""
            }
          }
          .buttonStyle(EditorialButtonStyle(prominent: true))
          Button("换邮箱或重新获取验证码") {
            sent = false
            code = ""
          }
          .buttonStyle(EditorialButtonStyle())
        } else {
          Button("发送验证码") {
            action {
              _ = try await shelf.call("code", ["email": email])
              sent = true
            }
          }
          .buttonStyle(EditorialButtonStyle(prominent: true))
        }
      }
    }
  }

  private func challenge() async {
    struct Challenge: Decodable { let nonce: String }
    do {
      let result = try JSONDecoder().decode(
        Challenge.self, from: try await shelf.call("native/challenge"))
      if !Task.isCancelled {
        nonce = result.nonce
        challengeFailed = false
      }
    } catch {
      if !Task.isCancelled {
        nonce = nil
        challengeFailed = true
      }
    }
  }

  private func action(_ job: @escaping @MainActor () async throws -> Void) {
    guard !busy else { return }
    busy = true
    Task {
      defer { busy = false }
      do { try await job() } catch {
        guard !(error is CancellationError) else { return }
        linkingIssue = error.localizedDescription
      }
    }
  }
}

// Rebuild the conversation for the authenticated reader, retaining only the
// unsent text and session pointer. The server must authorize the history again.
struct ChatDraftLocation: Equatable {
  let owner, legacyOwner, base, scope: String
  let guest: Bool
  let session: String?

  var key: String {
    if let session { return owner + scope + "/sessions/" + session }
    return owner + base
  }

  func canMove(to next: Self) -> Bool {
    let sameReader = owner == next.owner
    let claiming = guest && !next.guest
    let startingTrial = guest && next.guest && owner == legacyOwner && next.owner != next.legacyOwner
    guard sameReader || claiming || startingTrial, scope == next.scope else { return false }
    if let session { return session == next.session }
    return base == next.base
  }
}

struct ChatAccess<Content: View>: View {
  @Environment(Shelf.self) private var shelf
  let draftKey: String
  let draftScope: String
  let initialSession: String?
  @State private var draft = ""
  @State private var session: String?
  @State private var restoredLocation: ChatDraftLocation?
  @State private var signIn = false
  @ViewBuilder let content: (Binding<String>, Binding<String?>, Binding<Bool>) -> Content

  init(draftKey: String, draftScope: String, initialSession: String? = nil,
       @ViewBuilder content: @escaping (Binding<String>, Binding<String?>, Binding<Bool>) -> Content) {
    self.draftKey = draftKey
    self.draftScope = draftScope
    self.initialSession = initialSession
    self.content = content
    _session = State(initialValue: initialSession)
  }

  private var draftBinding: Binding<String> {
    Binding(get: { restoredLocation?.key == location?.key ? draft : "" }, set: { value in
      draft = value
      if let location {
        UserDefaults.standard.set(value.isEmpty ? nil : value, forKey: location.key)
      }
    })
  }

  private var location: ChatDraftLocation? {
    guard shelf.accountReady, shelf.token == nil || shelf.user != nil else { return nil }
    return ChatDraftLocation(owner: shelf.chatDraftStoragePrefix, legacyOwner: shelf.chatStoragePrefix,
      base: draftKey, scope: draftScope, guest: shelf.isGuest, session: session)
  }

  var body: some View {
    Group {
      if !shelf.accountReady {
        ProgressView("正在打开对话…")
      } else if shelf.token != nil && shelf.user == nil {
        ReaderAccountPanel(forChat: true)
      } else {
        content(draftBinding, $session, $signIn).id(shelf.readerGeneration)
          .onAppear { restoreDraft() }
      }
    }
    .sheet(isPresented: $signIn) {
      EditorialSheet(title: "登录") { ReaderAccountPanel(forChat: true) }
    }
    .onChange(of: location) { restoreDraft() }
    .onChange(of: shelf.user?.pending) {
      if shelf.user?.pending == false { signIn = false }
    }
    .onChange(of: shelf.readerGeneration) {
      if shelf.isGuest { session = nil }
    }
  }

  private func restoreDraft() {
    guard let location, location != restoredLocation else { return }
    let previous = restoredLocation
    restoredLocation = location
    let defaults = UserDefaults.standard
    if let existing = defaults.string(forKey: location.key) {
      draft = existing
      return
    }
    if let previous, previous.canMove(to: location), !draft.isEmpty {
      defaults.set(draft, forKey: location.key)
      if previous.key != location.key { defaults.removeObject(forKey: previous.key) }
      return
    }
    if let legacy = legacyKey(for: location, in: defaults), let value = defaults.string(forKey: legacy) {
      draft = value
      defaults.set(value, forKey: location.key)
      if legacy != location.key { defaults.removeObject(forKey: legacy) }
      return
    }
    draft = ""
  }

  private func legacyKey(for location: ChatDraftLocation, in defaults: UserDefaults) -> String? {
    let base = location.legacyOwner + location.base
    if !location.scope.hasPrefix("exploration/") {
      // Before per-session draft storage, a scene could have one shared draft.
      // Only migrate from its normal entry where the scene is deliberately selected.
      return initialSession == nil && location.session != nil ? base : nil
    }
    let originalKey = base + "/" + (location.session ?? "")
    if location.session == nil && location.owner != location.legacyOwner { return nil }
    if defaults.string(forKey: originalKey) != nil { return originalKey }
    guard let session = location.session else { return nil }
    let prefix = location.legacyOwner + location.scope + "/"
    let candidates = defaults.dictionaryRepresentation().keys.filter {
      $0.hasPrefix(prefix) && $0.hasSuffix("/" + session) && !$0.hasPrefix(prefix + "sessions/")
    }
    return candidates.count == 1 ? candidates.first : nil
  }
}

struct TrialPrompt: View {
  static let explanation = "不用登录也能免费问 10 次，聊剧情、问角色都算。"
  let notice: TrialNotice?
  @Binding var signIn: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      if let notice {
        Text(notice.message).font(.footnote).foregroundStyle(starlight)
      }
      Button(notice == nil ? "登录保存对话" : "登录继续聊") { signIn = true }
        .font(.subheadline.weight(.semibold)).foregroundStyle(sky)
        .frame(minHeight: 44).buttonStyle(.plain)
        .accessibilityIdentifier("chat-sign-in")
    }
  }
}

struct TrialNotice {
  let message: String
  let requiresLogin: Bool

  init?(_ error: AccountError) {
    guard case .response(_, let code, let reason) = error else { return nil }
    switch code {
    case "guest_trial_exhausted":
      message = reason
      requiresLogin = true
    case "guest_trial_unavailable":
      message = "现在试聊的人有点多。可以稍后再试，也可以登录继续聊。"
      requiresLogin = false
    default: return nil
    }
  }
}
