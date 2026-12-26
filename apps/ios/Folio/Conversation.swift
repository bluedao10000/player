import SwiftUI

struct ConversationTitle: View {
  let title, scope: String
  var name: String? = nil
  var portrait: String? = nil

  var body: some View {
    HStack(spacing: 8) {
      if let name {
        Artwork(path: portrait, monogram: name)
          .frame(width: 28, height: 28).clipShape(Circle())
      } else {
        Image("FolioPlane").resizable().scaledToFit().frame(width: 22, height: 22).accessibilityHidden(true)
      }
      VStack(alignment: .leading, spacing: 1) {
        HStack(spacing: 5) {
          Text(name ?? "Folio 时光").font(.system(size: 16, weight: .semibold))
            .foregroundStyle(starlight).minimumScaleFactor(0.85)
          Text(name == nil ? "AI 陪聊" : "角色演绎").font(.system(size: 11, weight: .medium))
            .foregroundStyle(editorialMuted).padding(.horizontal, 5).padding(.vertical, 2)
            .background(surfaceElevated, in: Capsule())
            .fixedSize(horizontal: true, vertical: false)
        }
        HStack(spacing: 3) {
          Text(title).truncationMode(.tail).layoutPriority(-1)
          Text("· " + scope).monospacedDigit().layoutPriority(1)
            .accessibilityIdentifier(name == nil ? "exploration-scope" : "roleplay-scope")
        }.font(.system(size: 12)).foregroundStyle(editorialMuted)
      }
    }
    .lineLimit(1)
    .frame(minWidth: 164, idealWidth: 192, maxWidth: 218)
  }
}

struct AsideQuote: View {
  let text: String
  @ScaledMetric(relativeTo: .callout) private var quoteLineSpacing: CGFloat = 6
  var body: some View {
    Text(text).font(.system(.callout, design: .serif)).lineSpacing(quoteLineSpacing)
      .foregroundStyle(starlight).textSelection(.enabled)
  }
}

struct DialogueText: View {
  let text: String
  @ScaledMetric(relativeTo: .body) private var dialogueLineSpacing: CGFloat = 4
  var body: some View {
    Text(text).font(.body).lineSpacing(dialogueLineSpacing).foregroundStyle(starlight)
      .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
  }
}

// A fraction of the proposed column width, even on iPad and in split view.
// Keep short lines at their intrinsic size instead of stretching the bubble.
struct DialogueWidth: Layout {
  var fraction: CGFloat
  var cap: CGFloat = .infinity
  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = min((proposal.width ?? 680) * fraction, cap)
    return subviews[0].sizeThatFits(.init(width: width, height: nil))
  }
  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    subviews[0].place(at: bounds.origin, anchor: .topLeading, proposal: .init(bounds.size))
  }
}

struct ConversationReaderLine: View {
  let text: String
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let shape = UnevenRoundedRectangle(topLeadingRadius: 18, bottomLeadingRadius: 18,
      bottomTrailingRadius: 5, topTrailingRadius: 18)
    DialogueWidth(fraction: textSize.isAccessibilitySize ? 0.92 : 0.82) {
      DialogueText(text: text).textSelection(.enabled)
        .padding(.horizontal, 14).padding(.vertical, 9)
        .background(surfaceElevated, in: shape)
        .overlay(shape.strokeBorder(hairline, lineWidth: 0.5))
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
    .accessibilityElement(children: .combine)
    .accessibilityLabel("你，" + text)
  }
}

struct ConversationOptions: View {
  let text: String
  let messageID: String
  let character: Bool
  var source: (() -> Void)? = nil
  @Binding var feedback: String?
  @Environment(Shelf.self) private var shelf

  private func mark(_ label: String) {
    // Keep only the reason and opaque message ID on this device.
    let key = shelf.chatStoragePrefix + "feedback/" + messageID
    let defaults = UserDefaults.standard
    feedback = defaults.string(forKey: key) == label ? nil : label
    defaults.set(feedback, forKey: key)
  }

  var body: some View {
    Button("复制", systemImage: "doc.on.doc") { UIPasteboard.general.string = text }
    if let source { Button("查看出处", systemImage: "book", action: source) }
    Button(character ? "不像这个角色" : "没接上话", systemImage: "hand.thumbsdown") {
      mark(character ? "不像这个角色" : "没接上话")
    }
  }
}

struct ConversationRetry: View {
  let reason: String
  let retry: (() -> Void)?
  let edit: () -> Void
  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(reason).foregroundStyle(editorialMuted)
      HStack(spacing: 22) {
        if let retry { Button("重试", action: retry).frame(minWidth: 44, minHeight: 44) }
        Button("编辑", action: edit).frame(minWidth: 44, minHeight: 44)
      }
    }.font(.footnote)
  }
}

enum ChatSuggestions {
  static func unique(_ lines: [String], limit: Int, excluding: String = "") -> [String] {
    func key(_ text: String) -> String {
      text.precomposedStringWithCompatibilityMapping.lowercased()
        .filter { $0.isLetter || $0.isNumber }
    }
    var seen: Set<String> = ["", key(excluding)]
    var result = [String]()
    for raw in lines {
      let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      guard seen.insert(key(value)).inserted else { continue }
      result.append(value)
      if result.count == limit { break }
    }
    return result
  }

  static func canReplace(_ draft: String, options: [String]) -> Bool {
    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    return text.isEmpty || text == "/" || options.contains(text)
  }
}

struct DraftSuggestions: View {
  let questions: [String]
  @Binding var draft: String
  @FocusState.Binding var focused: Bool
  var limit = 1500
  @State private var kept = false

  private func choose(_ option: String) {
    kept = !ChatSuggestions.canReplace(draft, options: questions)
    if !kept { draft = option }
    focused = true
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      if kept && !draft.isEmpty {
        Text("已保留你的输入，清空后可换一句。").font(.caption).foregroundStyle(sky)
      }
      let short = questions.filter { $0.unicodeScalars.count <= limit }
      if !short.isEmpty {
        ConversationChips(questions: short, selected: draft, edit: choose)
      }
      if let long = questions.first(where: { $0.unicodeScalars.count > limit }) {
        Button { choose(long) } label: {
          Label("编辑建议", systemImage: "pencil")
        }
        .buttonStyle(EditorialButtonStyle(fullWidth: false))
        .accessibilityIdentifier("roleplay-edit-opening-suggestion")
      }
    }
    .onChange(of: draft) { kept = false }
  }
}

private struct ConversationChips: View {
  let questions: [String]
  let selected: String
  let edit: (String) -> Void
  @Environment(\.dynamicTypeSize) private var textSize
  var body: some View {
    ViewThatFits(in: .horizontal) {
      if textSize < .xxxLarge && !questions.contains(where: { $0.count > 14 }) {
        HStack(spacing: 8) { items }.fixedSize(horizontal: true, vertical: false)
      }
      VStack(alignment: .leading, spacing: 5) { items }
    }
  }

  private var items: some View {
    ForEach(questions, id: \.self) { question in
      Button { edit(question) } label: {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(question).font(.subheadline.weight(.medium)).foregroundStyle(starlight)
            .multilineTextAlignment(.leading)
          Image(systemName: selected == question ? "checkmark" : "pencil").font(.footnote).foregroundStyle(sky).accessibilityHidden(true)
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .frame(minWidth: 44, minHeight: 44)
        .background(surfaceElevated, in: .rect(cornerRadius: 17))
        .overlay { if selected == question { RoundedRectangle(cornerRadius: 17).strokeBorder(sky) } }
        .contentShape(Rectangle())
      }.buttonStyle(.plain)
        .accessibilityAddTraits(selected == question ? .isSelected : [])
        .accessibilityLabel(question)
        .accessibilityHint("填入输入框，可修改后发送")
        .accessibilityIdentifier("chat-suggestion-" + question)
    }
  }
}

struct ConversationComposer: View {
  @Binding var draft: String
  let placeholder, identifier: String
  let limit: Int
  let blocked: Bool
  let awaitingReceipt: Bool
  var stop: (() -> Void)? = nil
  let send: () -> Void
  @FocusState.Binding var focused: Bool
  @Environment(\.dynamicTypeSize) private var size
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      if draft.unicodeScalars.count > limit {
        Text("一次最多发 \(limit.formatted(.number.grouping(.never))) 字，请分开说。")
          .font(.footnote).monospacedDigit().foregroundStyle(coralDanger)
      }
      HStack(alignment: .bottom, spacing: 6) {
        TextField("", text: $draft, prompt: Text(placeholder).foregroundColor(editorialMuted), axis: .vertical)
          .font(.body).lineLimit(1...(size.isAccessibilitySize ? 2 : 4)).frame(minHeight: 44)
          .disabled(awaitingReceipt).focused($focused).accessibilityLabel(placeholder).accessibilityIdentifier(identifier)
        if let stop {
          Button(action: stop) { Label("停止", systemImage: "stop.fill") }
            .buttonStyle(ConversationSendStyle()).disabled(blocked)
        } else {
          Button(action: send) { Label("发送", systemImage: "arrow.up") }
            .buttonStyle(ConversationSendStyle())
            .disabled(blocked || draft.unicodeScalars.count > limit || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
      }
      .padding(.leading, 16).padding(.trailing, 4).padding(.vertical, 4)
      .background(surface, in: .rect(cornerRadius: 26))
      .overlay { CapsuleBorder(focused: focused) }
    }
  }
  private struct CapsuleBorder: View {
    let focused: Bool
    var body: some View {
      RoundedRectangle(cornerRadius: 26).strokeBorder(focused ? sky : hairline, lineWidth: 1)
        .allowsHitTesting(false)
    }
  }
}

private struct ConversationSendStyle: ButtonStyle {
  @Environment(\.isEnabled) private var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.labelStyle(.iconOnly).font(.body.bold()).frame(width: 44, height: 44)
      .foregroundStyle(enabled ? ink : starlight.opacity(0.38))
      .background(enabled ? sakura : surfaceElevated, in: Circle())
      .opacity(configuration.isPressed ? 0.7 : 1)
  }
}

struct ResponseWait: View {
  let label: String
  var role = false
  var started: ContinuousClock.Instant? = nil
  @State private var visible = false
  var body: some View {
    Group {
      if visible {
        Text(label).font(.footnote).foregroundStyle(editorialMuted)
          .padding(.horizontal, role ? 14 : 0).padding(.vertical, role ? 10 : 0)
          .background(role ? surface : .clear, in: .rect(cornerRadius: 16))
      } else { Color.clear.frame(height: 0) }
    }
    .task {
      do {
        let deadline = (started ?? .now).advanced(by: .milliseconds(800))
        try await ContinuousClock().sleep(until: deadline)
        visible = true
      } catch { return }
    }
  }
}

private struct ThreadFrames: PreferenceKey {
  static let defaultValue: [String: CGRect] = [:]
  static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
    value.merge(nextValue(), uniquingKeysWith: { _, next in next })
  }
}

extension View {
  func conversationTurn(_ id: String) -> some View {
    background {
      GeometryReader { proxy in
        Color.clear.preference(key: ThreadFrames.self, value: [id: proxy.frame(in: .named("dialogue"))])
      }
    }.id(id)
  }
}

enum ConversationScroll {
  // Use a smaller re-entry zone so small movements do not toggle auto-follow.
  static func follows(gap: CGFloat, wasFollowing: Bool) -> Bool {
    gap <= (wasFollowing ? 80 : 28)
  }
}

struct ConversationThread<Content: View, Composer: View>: View {
  let latest: String?
  let sent: Int
  var companion: CompanionContext? = nil
  @ViewBuilder let content: Content
  @ViewBuilder let composer: Composer
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var follow = true
  @State private var away = false
  @State private var previous = CGRect.zero
  @State private var previousViewport: CGFloat = 0
  @State private var pinned: String?

  var body: some View {
    VStack(spacing: 0) {
      GeometryReader { viewport in
        ScrollViewReader { scroll in
          ScrollView {
            VStack(alignment: .leading, spacing: 26) {
              content
            }
            .frame(maxWidth: 680, alignment: .leading)
            .padding(.horizontal, 18).padding(.vertical, 16)
            .frame(maxWidth: .infinity)
            .conversationTurn("thread")
            Color.clear.frame(height: 1).id("end")
          }
          .coordinateSpace(name: "dialogue")
          .scrollDismissesKeyboard(.interactively)
          .onPreferenceChange(ThreadFrames.self) { frames in
            guard let list = frames["thread"] else { return }
            let height = viewport.size.height
            let near = ConversationScroll.follows(gap: list.maxY - height, wasFollowing: follow)
            // A change of offset without growth comes from the reader scrolling.
            if height == previousViewport && abs(list.height - previous.height) < 0.5 && list.minY != previous.minY {
              follow = near
              if near { pinned = nil }
            }
            away = !near
            defer { previous = list; previousViewport = height }
            guard list.height != previous.height, follow, let latest else { return }
            if let turn = frames[latest], turn.height > height - 24 {
              if pinned != latest { scroll.scrollTo(latest, anchor: .top); pinned = latest }
              follow = false
            } else {
              scroll.scrollTo("end", anchor: .bottom)
            }
          }
          .onChange(of: sent) {
            follow = true
            pinned = nil
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) {
              scroll.scrollTo("end", anchor: .bottom)
            }
          }
          .onChange(of: viewport.size.height) {
            if follow && latest != nil && pinned == nil { scroll.scrollTo("end", anchor: .bottom) }
          }
          .overlay(alignment: .bottomTrailing) {
            if away && !follow {
              Button {
                follow = true
                pinned = nil
                scroll.scrollTo("end", anchor: .bottom)
              } label: {
                Label("回到最新", systemImage: "arrow.down")
                  .font(.footnote.weight(.medium)).padding(.horizontal, 14)
                  .frame(minHeight: 44).background(surfaceElevated, in: Capsule())
              }.padding(.trailing, 18).padding(.bottom, 4)
            }
          }
        }
      }
      if let companion {
        ChatCompanion(context: companion, readingHistory: away && !follow)
          .id(companion.key)
      }
      VStack(alignment: .leading, spacing: 6) { composer }
        .frame(maxWidth: 680).padding(.horizontal, 12).padding(.vertical, 6)
    }
    .frame(maxWidth: .infinity)
    .background(ink.ignoresSafeArea()).buttonStyle(.plain)
  }
}
