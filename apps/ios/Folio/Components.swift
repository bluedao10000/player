import SwiftUI
import UIKit

let ink = Color(red: 0.043, green: 0.055, blue: 0.102)
let surface = Color(red: 0.075, green: 0.094, blue: 0.169)
let surfaceElevated = Color(red: 0.110, green: 0.137, blue: 0.239)
let starlight = Color(red: 0.957, green: 0.965, blue: 1)
let hairline = Color(red: 0.643, green: 0.769, blue: 1).opacity(0.13)
let sakura = Color(red: 1, green: 0.561, blue: 0.722)
let sky = Color(red: 0.486, green: 0.784, blue: 1)
let starlightGold = Color(red: 1, green: 0.827, blue: 0.478)
let emerald = Color(red: 0.361, green: 0.878, blue: 0.659)
let coralDanger = Color(red: 1, green: 0.459, blue: 0.561)

let editorialMuted = Color(red: 0.698, green: 0.741, blue: 0.863)
private let agentPeach = Color(red: 1, green: 0.839, blue: 0.741)
private let agentInk = Color(red: 0.149, green: 0.086, blue: 0.157)
private let songti = UIFont(name: "STSongti-SC-Bold", size: 32)?.fontName

private let twilightGradient = LinearGradient(
    colors: [sakura, sky], startPoint: .leading, endPoint: .trailing)

func editorialTitle(_ style: Font.TextStyle, size: CGFloat, dynamicTypeSize: DynamicTypeSize) -> Font {
    if let songti { return .custom(songti, size: size, relativeTo: style) }

    let metricsStyle: UIFont.TextStyle = switch style {
    case .largeTitle: .largeTitle
    case .title: .title1
    case .title2: .title2
    case .title3: .title3
    case .headline: .headline
    case .subheadline: .subheadline
    case .callout: .callout
    case .footnote: .footnote
    case .caption: .caption1
    case .caption2: .caption2
    default: .body
    }
    let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(dynamicTypeSize))
    let scaledSize = UIFontMetrics(forTextStyle: metricsStyle).scaledValue(for: size, compatibleWith: traits)
    return .system(size: scaledSize, weight: .bold, design: .serif)
}

struct FolioBrand: View {
    var body: some View {
        HStack(spacing: 9) {
            Image("FolioPlane")
                .resizable().scaledToFit().frame(width: 34, height: 34)
                .accessibilityHidden(true)
            Text("Folio 时光")
                .font(.title3.weight(.bold))
                .tracking(0.7)
                .foregroundStyle(starlight)
        }
        .frame(minHeight: 44, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("folio-brand")
    }
}

struct AgentHero: View {
    let episode: WeeklyEpisode?
    let work: Work?
    let artwork: String?
    var episodeAction: (title: String, confirm: () -> Void)?
    var askFolio: (() -> Void)?
    let open: () -> Void
    @Environment(\.horizontalSizeClass) private var widthClass
    @Environment(\.dynamicTypeSize) private var textSize

    private var workChat: Bool { episode == nil && work != nil }
    private var summary: String {
        if workChat { return "没看懂的伏笔、放不下的那一幕，都可以直接问。" }
        return "想聊哪部作品？先去挑一部。"
    }
    private var action: String {
        if episode != nil { return "查看本集" }
        return workChat ? "打开剧情陪聊" : "浏览作品目录"
    }

    var body: some View {
        let regular = widthClass == .regular
        let radius: CGFloat = regular ? 28 : 22
        let titleSize: CGFloat = regular ? 43 : 33
        let shape = RoundedRectangle(cornerRadius: radius)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "sparkle").accessibilityHidden(true)
                Text(episode != nil ? (episodeAction == nil ? "最近更新" : "最近可聊") : "剧情陪聊")
                    .tracking(1.2)
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(agentPeach)
            Button(action: open) {
                VStack(alignment: .leading, spacing: 0) {
                    VStack(alignment: .leading, spacing: -2) {
                        if let episode {
                            Text(episode.workName)
                            Text("第 \(episode.episode) 集").monospacedDigit().foregroundStyle(agentPeach)
                        } else {
                            Text("哪段剧情，")
                            Text("还想再聊聊？").foregroundStyle(agentPeach)
                        }
                    }
                    .font(editorialTitle(.largeTitle, size: titleSize, dynamicTypeSize: textSize))
                    .tracking(-0.7)
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.top, 20)
                    if let hook = episode?.hook, !hook.isEmpty {
                        Text(hook).font(.subheadline).foregroundStyle(starlight).lineLimit(3).padding(.top, 12)
                    }
                    if episode == nil {
                        Text(summary)
                            .font(.subheadline)
                            .foregroundStyle(Color(red: 0.867, green: 0.855, blue: 0.933))
                            .padding(.top, 17)
                    }
                    if let work {
                        Text("《\(work.title)》")
                            .font(.footnote.weight(.semibold))
                            .padding(.top, 15)
                    }
                    if episodeAction == nil {
                        heroAction(action)
                    } else {
                        Label(action, systemImage: "book").font(.subheadline.weight(.semibold))
                            .foregroundStyle(agentPeach).frame(minHeight: 44)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("agent-hero")
            if let episodeAction {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 16) { actions(episodeAction) }.fixedSize(horizontal: true, vertical: false)
                    VStack(alignment: .leading, spacing: 4) { actions(episodeAction) }
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, regular ? 36 : 22)
        .padding(.vertical, 25)
        .frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(starlight)
        .multilineTextAlignment(.leading)
        .background {
            AgentSky(wide: regular)
            if let artwork {
                Artwork(path: artwork)
                LinearGradient(colors: [ink.opacity(0.96), ink.opacity(0.72), ink.opacity(0.5)],
                               startPoint: .leading, endPoint: .trailing)
            }
        }
        .clipShape(shape)
        .overlay { shape.strokeBorder(.white.opacity(0.19), lineWidth: 1).allowsHitTesting(false) }
        .contentShape(shape)
    }

    @ViewBuilder private func actions(_ episode: (title: String, confirm: () -> Void)) -> some View {
        Button(action: episode.confirm) { heroAction(episode.title) }
            .buttonStyle(.plain)
            .accessibilityIdentifier("agent-roleplay-confirm")
        if let askFolio {
            Button(action: askFolio) {
                Label("问 Folio", systemImage: "text.bubble")
                    .font(.subheadline.weight(.semibold)).foregroundStyle(starlight)
                    .frame(minHeight: 44).padding(.top, 8)
            }
            .accessibilityHint("打开剧情陪聊")
            .accessibilityIdentifier("episode-companion")
        }
    }

    private func heroAction(_ label: String) -> some View {
        HStack(spacing: 14) {
            Text(label)
            Image(systemName: "arrow.right").accessibilityHidden(true)
        }
        .font(.subheadline.weight(.bold))
        .foregroundStyle(agentInk)
        .padding(.horizontal, 18)
        .padding(.vertical, 9)
        .frame(minHeight: 48)
        .background(agentPeach, in: .rect(cornerRadius: 10))
        .padding(.top, 8)
    }
}

private struct AgentSky: View {
    let wide: Bool
    private static let stars = [
        CGPoint(x: 0.61, y: 0.26), CGPoint(x: 0.88, y: 0.14),
        CGPoint(x: 0.78, y: 0.88), CGPoint(x: 0.94, y: 0.73),
        CGPoint(x: 0.68, y: 0.76), CGPoint(x: 0.83, y: 0.39),
    ]

    var body: some View {
        GeometryReader { geometry in
            let size = geometry.size
            let span = min(size.width * (wide ? 0.58 : 0.74), size.height * 1.18)
            ZStack {
                LinearGradient(
                    colors: [ink, Color(red: 0.08, green: 0.09, blue: 0.18),
                             Color(red: 0.18, green: 0.14, blue: 0.25)],
                    startPoint: .topLeading, endPoint: .bottomTrailing)
                EllipticalGradient(colors: [sky.opacity(0.16), .clear], center: .topTrailing, endRadiusFraction: 0.90)
                EllipticalGradient(colors: [agentPeach.opacity(0.15), .clear], center: .bottomTrailing, endRadiusFraction: 0.86)
                Group {
                    Ellipse()
                        .fill(RadialGradient(
                            colors: [agentPeach.opacity(0.22), sakura.opacity(0.07), .clear],
                            center: .bottomTrailing, startRadius: 0, endRadius: span * 0.65))
                        .overlay { Ellipse().strokeBorder(agentPeach.opacity(0.18), lineWidth: 1) }
                        .frame(width: span, height: span * 0.76)
                        .rotationEffect(.degrees(-34))
                        .position(x: size.width * (wide ? 0.77 : 0.92), y: size.height * 0.48)
                    Ellipse()
                        .strokeBorder(agentPeach.opacity(0.22), lineWidth: 1)
                        .frame(width: span * 1.04, height: span * 0.79)
                        .rotationEffect(.degrees(-34))
                        .position(x: size.width * (wide ? 0.82 : 0.99), y: size.height * 0.60)
                }
                .opacity(wide ? 1 : 0.72)
                ForEach(Self.stars.indices, id: \.self) { index in
                    let star = Self.stars[index]
                    Circle().fill((index.isMultiple(of: 2) ? sky : agentPeach).opacity(0.45))
                        .frame(width: index == 0 ? 3 : 2, height: index == 0 ? 3 : 2)
                        .position(x: size.width * star.x, y: size.height * star.y)
                }
            }
        }
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }
}

extension View {
    func editorialCard(cornerRadius: CGFloat = 18, glow: Bool = false) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius)
        return background {
            shape.fill(surface)
            if glow {
                shape.fill(EllipticalGradient(
                    colors: [sky.opacity(0.14), .clear], center: .topLeading, endRadiusFraction: 0.8))
                shape.fill(EllipticalGradient(
                    colors: [sakura.opacity(0.14), .clear], center: .topTrailing, endRadiusFraction: 0.8))
            }
        }
        .clipShape(shape)
        .overlay {
            if glow {
                shape.strokeBorder(
                    LinearGradient(
                        colors: [sky.opacity(0.22), sakura.opacity(0.16), hairline],
                        startPoint: .topLeading, endPoint: .bottomTrailing),
                    lineWidth: 0.5)
                    .allowsHitTesting(false)
            } else {
                shape.strokeBorder(hairline, lineWidth: 0.5).allowsHitTesting(false)
            }
        }
    }
}

struct EditorialIcon: View {
    let name: String
    var tint = sakura
    var size: CGFloat = 32

    var body: some View {
        Image(systemName: name)
            .font((size >= 40 ? Font.title3 : .subheadline).weight(.semibold))
            .foregroundStyle(tint)
            .frame(width: size, height: size)
            .background(tint.opacity(0.12), in: .rect(cornerRadius: size >= 40 ? 12 : 10))
            .accessibilityHidden(true)
    }
}

struct EditorialBadge: View {
    @Environment(\.dynamicTypeSize) private var textSize
    let title: String
    var tint = sky
    var icon: String?
    var highlighted = false

    var body: some View {
        HStack(spacing: 4) {
            Text(title).monospacedDigit()
            if let icon {
                Image(systemName: icon).accessibilityHidden(true)
            }
        }
        .font(.caption.weight(.semibold))
        .lineLimit(textSize.isAccessibilitySize ? nil : 1)
        .fixedSize(horizontal: !textSize.isAccessibilitySize, vertical: false)
        .foregroundStyle(tint)
        .padding(.horizontal, 10).padding(.vertical, 5)
        .background(tint.opacity(highlighted ? 0.16 : 0.14), in: Capsule())
        .overlay {
            if highlighted {
                Capsule().strokeBorder(tint.opacity(0.32), lineWidth: 0.5)
                    .allowsHitTesting(false)
            }
        }
    }
}

struct EditorialProgress: View {
    let fraction: Double
    let height: CGFloat

    var body: some View {
        GeometryReader { geometry in
            Capsule().fill(surfaceElevated)
                .overlay(alignment: .leading) {
                    Capsule()
                        .fill(twilightGradient)
                        .frame(width: geometry.size.width * min(1, max(0, fraction)))
                }
                .clipShape(Capsule())
        }
        .frame(height: height)
        .accessibilityHidden(true)
    }
}

struct EditorialDivider: View {
    var leading: CGFloat = 0

    var body: some View {
        Rectangle().fill(hairline).frame(height: 0.5)
            .padding(.leading, leading).accessibilityHidden(true)
    }
}

struct EditorialRow: View {
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.isEnabled) private var isEnabled
    let title: String
    let icon: String
    var detail: String?
    var detailAtTrailingEdge = false
    var accessory: String? = "chevron.right"
    var showsProgress = false
    var tint = sky

    private var inlineDetail: Bool { detailAtTrailingEdge && !textSize.isAccessibilitySize }

    var body: some View {
        HStack(spacing: 10) {
            EditorialIcon(name: icon, tint: tint)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.subheadline.weight(.medium)).foregroundStyle(.primary)
                if let detail, !inlineDetail {
                    Text(detail).font(.caption).foregroundStyle(.secondary)
                }
            }
            .layoutPriority(1)
            Spacer(minLength: 4)
            if let detail, inlineDetail {
                Text(detail).font(.caption).foregroundStyle(.secondary)
                    .lineLimit(1)
                    .multilineTextAlignment(.trailing)
            }
            if showsProgress {
                ProgressView().controlSize(.small)
            } else if let accessory {
                Image(systemName: accessory)
                    .font(.caption.weight(.semibold)).foregroundStyle(tint)
                    .accessibilityHidden(true)
            }
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 14).padding(.vertical, 6)
        .frame(minHeight: 44).contentShape(Rectangle())
        .opacity(isEnabled ? 1 : 0.45)
    }
}

struct EditorialButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    var prominent = false
    var fullWidth = true

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(prominent ? .bold : .semibold))
            .multilineTextAlignment(.center)
            .padding(.horizontal, 14).padding(.vertical, 8)
            .frame(minWidth: fullWidth ? nil : 44, maxWidth: fullWidth ? .infinity : nil, minHeight: 44)
            .foregroundStyle(prominent ? ink : sky)
            .background(prominent ? sakura : surfaceElevated, in: .rect(cornerRadius: 14))
            .opacity(isEnabled ? (configuration.isPressed ? 0.74 : 1) : 0.5)
            .contentShape(.rect(cornerRadius: 14))
    }
}

struct EditorialSheet<Content: View>: View {
    @Environment(\.dismiss) private var dismiss
    let title: String
    var closeTitle = "关闭"
    var closeIdentifier: String? = nil
    var onClose: (() -> Void)? = nil
    @ViewBuilder let content: Content

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    content
                }
                .frame(maxWidth: 600)
                .padding(.horizontal, 18).padding(.top, 8).padding(.bottom, 24)
                .frame(maxWidth: .infinity)
            }
            .background(ink.ignoresSafeArea())
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(closeTitle) {
                        if let onClose { onClose() } else { dismiss() }
                    }
                    .frame(minHeight: 44)
                    .accessibilityIdentifier(closeIdentifier ?? closeTitle)
                }
            }
        }
        .presentationBackground(ink)
    }
}

/// If a resized public image fails, try the same verified asset without resize parameters.
struct ReaderArtworkImage<Content: View>: View {
    let url: URL
    @ViewBuilder let content: (AsyncImagePhase) -> Content

    var body: some View {
        AsyncImage(url: url) { phase in
            if case .failure = phase, let original = LibraryAPI.originalImage(for: url) {
                AsyncImage(url: original, content: content)
            } else {
                content(phase)
            }
        }
    }
}

struct Artwork: View {
    let path: String?
    var monogram: String? = nil
    var imageAlignment: Alignment = .center

    var body: some View {
        GeometryReader { geo in
            ZStack {
                LinearGradient(colors: [surfaceElevated, ink], startPoint: .top, endPoint: .bottom)
                EllipticalGradient(colors: [sky.opacity(0.18), .clear], center: .topLeading)
                EllipticalGradient(colors: [sakura.opacity(0.12), .clear], center: .topTrailing)
                let glyphSize = max(12, min(32, min(geo.size.width, geo.size.height) * 0.22))
                if let url = LibraryAPI.image(path) {
                    ReaderArtworkImage(url: url) { phase in
                        switch phase {
                        case .success(let image):
                            image.resizable().scaledToFill()
                                .frame(width: geo.size.width, height: geo.size.height, alignment: imageAlignment)
                        case .empty:
                            ProgressView().controlSize(.small).tint(sky)
                        default:
                            placeholder(size: glyphSize)
                        }
                    }
                } else {
                    placeholder(size: glyphSize)
                }
            }.frame(width: geo.size.width, height: geo.size.height).clipped()
        }.accessibilityHidden(true)
    }

    @ViewBuilder private func placeholder(size: CGFloat) -> some View {
        if let monogram {
            Text(String(monogram.prefix(1))).font(.system(size: size, weight: .medium)).foregroundStyle(starlight)
        } else {
            Image(systemName: "book.pages")
                .font(.system(size: size, weight: .light, design: .serif))
                .foregroundStyle(sky.opacity(0.68))
        }
    }
}

struct Cover: View {
    @Environment(\.dynamicTypeSize) private var textSize
    let path: String?
    let title, label: String
    var height: CGFloat = 300

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 24)
        VStack(alignment: .leading, spacing: 8) {
            if !label.isEmpty {
                Text(label).font(.footnote.weight(.semibold)).foregroundStyle(sky)
            }
            Text(title).font(editorialTitle(.largeTitle, size: 35, dynamicTypeSize: textSize))
                .accessibilityAddTraits(.isHeader)
        }
        .foregroundStyle(starlight)
        .fixedSize(horizontal: false, vertical: true)
        .multilineTextAlignment(.leading)
        .padding(.horizontal, 22)
        .padding(.bottom, 22)
        .padding(.top, 72)
        .frame(maxWidth: .infinity, minHeight: height, alignment: .bottomLeading)
        .background {
            Artwork(path: path)
            LinearGradient(
                stops: [.init(color: .clear, location: 0.18),
                        .init(color: ink.opacity(0.17), location: 0.43),
                        .init(color: ink.opacity(0.8), location: 0.74),
                        .init(color: ink, location: 1)],
                startPoint: .top, endPoint: .bottom)
            LinearGradient(colors: [ink.opacity(0.35), .clear], startPoint: .leading, endPoint: .trailing)
        }
        .clipShape(shape)
        .overlay { shape.strokeBorder(hairline, lineWidth: 0.5).allowsHitTesting(false) }
    }
}

struct EntryRow: View {
    @Environment(\.dynamicTypeSize) private var textSize
    let title, subtitle: String
    var image: String?

    var body: some View {
        HStack(spacing: 14) {
            if let image {
                let shape = RoundedRectangle(cornerRadius: 12)
                Artwork(path: image).frame(width: 72, height: 62).clipShape(shape)
                    .overlay { shape.strokeBorder(hairline, lineWidth: 0.5) }
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(editorialTitle(.headline, size: 18, dynamicTypeSize: textSize))
                    .foregroundStyle(starlight)
                if !subtitle.isEmpty {
                    Text(subtitle).font(.subheadline).foregroundStyle(editorialMuted)
                        .lineLimit(textSize.isAccessibilitySize ? nil : 2)
                }
            }
            .layoutPriority(1)
            Spacer(minLength: 4)
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(sky)
                .accessibilityHidden(true)
        }
        .padding(.vertical, 6)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .multilineTextAlignment(.leading)
    }
}

struct ReaderSection<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var textSize
    let title: String
    var count: Int? = nil
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(title).font(editorialTitle(.title2, size: 24, dynamicTypeSize: textSize))
                    .accessibilityAddTraits(.isHeader)
                if let count {
                    Spacer(minLength: 8)
                    EditorialBadge(title: "\(count) 章", tint: sky)
                }
            }
            content
        }.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 12)
    }
}

struct RemotePage<Value: Decodable & Sendable, Content: View>: View {
    let path: String
    @ViewBuilder let content: (Value) -> Content
    @State private var value: Value?
    @State private var failed = false
    @State private var attempt = 0
    var body: some View {
        Group {
            if let value { content(value) }
            else if failed {
                ContentUnavailableView {
                    Label("没能打开这页", systemImage: "wifi.exclamationmark")
                } description: {
                    Text("请检查网络连接，然后重试。")
                } actions: {
                    Button("重试") { attempt += 1 }.buttonStyle(EditorialButtonStyle(fullWidth: false))
                }
            } else {
                ProgressView("正在加载…")
                    .tint(sky)
                    .foregroundStyle(editorialMuted)
                    .font(.subheadline)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(ink)
        .task(id: "\(path)#\(attempt)") {
            failed = false
            do {
                let loaded = try await LibraryAPI.load(path, as: Value.self)
                try Task.checkCancellation()
                value = loaded
            } catch {
                if !Task.isCancelled { failed = true }
            }
        }
    }
}
