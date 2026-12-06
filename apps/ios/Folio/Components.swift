import SwiftUI

let ink = Color(red: 0.055, green: 0.055, blue: 0.086)
let surface = Color(red: 0.086, green: 0.086, blue: 0.133)
let surfaceElevated = Color(red: 0.118, green: 0.118, blue: 0.180)
let violet = Color(red: 0.82, green: 0.76, blue: 1)
let mist = Color(red: 0.66, green: 0.84, blue: 0.85)
let hairline = Color.white.opacity(0.08)
let coralDanger = Color(red: 1, green: 0.45, blue: 0.45)

extension View {
    func editorialCard(
        cornerRadius: CGFloat = 18, glow: Color? = nil, highlight: Color = .white.opacity(0.14)
    ) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius)
        return background {
            shape.fill(surface)
            if let glow {
                shape.fill(LinearGradient(
                    colors: [glow.opacity(0.14), .clear], startPoint: .top, endPoint: .center))
            }
        }
        .clipShape(shape)
        .overlay {
            if glow != nil {
                shape.strokeBorder(
                    LinearGradient(colors: [highlight, .white.opacity(0.04)], startPoint: .top, endPoint: .bottom),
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
    var tint = violet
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
    var tint = violet
    var icon: String?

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
        .background(tint.opacity(0.12), in: Capsule())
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
                        .fill(LinearGradient(colors: [violet, mist], startPoint: .leading, endPoint: .trailing))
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

    private var inlineDetail: Bool { detailAtTrailingEdge && !textSize.isAccessibilitySize }

    var body: some View {
        HStack(spacing: 10) {
            EditorialIcon(name: icon)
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
                    .font(.caption.weight(.semibold)).foregroundStyle(violet)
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

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .multilineTextAlignment(.center)
            .padding(.horizontal, 14).padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 44)
            .foregroundStyle(prominent ? ink : violet)
            .background(prominent ? violet : surfaceElevated, in: .rect(cornerRadius: 14))
            .opacity(isEnabled ? (configuration.isPressed ? 0.74 : 1) : 0.5)
            .contentShape(.rect(cornerRadius: 14))
    }
}

struct EditorialSheet<Content: View>: View {
    @Environment(\.dismiss) private var dismiss
    let title: String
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
                    Button("关闭") { dismiss() }.frame(minHeight: 44)
                }
            }
        }
        .presentationBackground(ink)
    }
}

struct Artwork: View {
    let path: String?
    var body: some View {
        GeometryReader { geo in
            ZStack {
                LinearGradient(colors: [Color.indigo.opacity(0.65), ink], startPoint: .topTrailing, endPoint: .bottomLeading)
                AsyncImage(url: LibraryAPI.image(path)) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                    } else {
                        Image(systemName: "book.pages").font(.largeTitle).foregroundStyle(violet.opacity(0.5))
                    }
                }
            }.frame(width: geo.size.width, height: geo.size.height).clipped()
        }.accessibilityHidden(true)
    }
}

struct Cover: View {
    let path: String?
    let title, label: String
    var height: CGFloat = 300
    var body: some View {
        ZStack(alignment: .bottomLeading) {
            Artwork(path: path)
            LinearGradient(colors: [.clear, .black.opacity(0.15), .black.opacity(0.92)], startPoint: .top, endPoint: .bottom)
            VStack(alignment: .leading, spacing: 7) {
                Text(label).font(.subheadline.weight(.medium)).foregroundStyle(mist)
                Text(title).font(.system(.largeTitle, design: .serif, weight: .bold))
            }.padding(20).foregroundStyle(.white).multilineTextAlignment(.leading)
        }.frame(minHeight: height).frame(height: height).clipShape(.rect(cornerRadius: 24))
    }
}

struct EntryRow: View {
    let title, subtitle: String
    var image: String?
    var body: some View {
        HStack(spacing: 14) {
            if let image {
                Artwork(path: image).frame(width: 68, height: 70).clipShape(.rect(cornerRadius: 12))
            }
            VStack(alignment: .leading, spacing: 5) {
                Text(title).font(.headline).foregroundStyle(.primary)
                if !subtitle.isEmpty { Text(subtitle).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
            }
            Spacer(minLength: 4)
            Image(systemName: "chevron.right").font(.caption).foregroundStyle(violet)
        }.padding(.vertical, 6).contentShape(Rectangle()).multilineTextAlignment(.leading)
    }
}

struct ReaderSection<Content: View>: View {
    let title: String
    var count: Int? = nil
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(title).font(.system(.title2, design: .serif, weight: .bold))
                    .accessibilityAddTraits(.isHeader)
                if let count {
                    Spacer(minLength: 8)
                    EditorialBadge(title: "\(count) 章", tint: mist)
                }
            }
            content
        }.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 12)
    }
}

struct RemotePage<Value: Decodable, Content: View>: View {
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
                    Label("暂时加载不出来", systemImage: "wifi.exclamationmark")
                } description: {
                    Text("请检查网络连接，然后重试。")
                } actions: {
                    Button("重试") { attempt += 1 }
                }
            } else { ProgressView("正在加载…") }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(ink)
        .task(id: "\(path)#\(attempt)") {
            failed = false
            do { value = try await LibraryAPI.load(path) }
            catch { if !Task.isCancelled { failed = true } }
        }
    }
}
