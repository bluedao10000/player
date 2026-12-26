import SwiftUI

struct CompanionContext {
  let key: String
  let name: String
  let session: String
  let focused: Bool
  var reaction: CompanionReaction?
  var onTap: () -> Void = {}
}

struct ChatCompanion: View {
  let context: CompanionContext
  let readingHistory: Bool
  @Environment(\.scenePhase) private var phase
  @Environment(\.verticalSizeClass) private var size
  @AppStorage("folio.chat-companion.hidden") private var hidden = false
  @State private var assets: CompanionAssets?
  @State private var listed = false
  @State private var pending: CompanionReaction?

  var body: some View {
    VStack(spacing: 0) {
      if hidden && listed {
        Button { hidden = false } label: {
          Label("显示小人", systemImage: "figure.stand").font(.footnote).foregroundStyle(editorialMuted)
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityIdentifier("companion-show")
        .frame(maxWidth: .infinity, alignment: .trailing)
      } else if let assets, !hidden {
        HStack(spacing: 0) {
          CompanionActor(context: context, assets: assets, paused: readingHistory || phase != .active,
            compact: context.focused || size == .compact, pending: $pending)
            .id(context.session)
          Button { hidden = true } label: {
            Image(systemName: "eye.slash").font(.footnote).foregroundStyle(editorialMuted)
              .frame(width: 44, height: 44).contentShape(Rectangle())
          }
          .accessibilityLabel("隐藏小人")
          .accessibilityIdentifier("companion-hide")
        }
      }
    }
    .frame(maxWidth: 680).padding(.horizontal, 12)
    .onChange(of: context.reaction) { _, event in
      pending = phase == .active && !hidden ? event : nil
    }
    .task(id: [phase == .active, hidden]) {
      if phase != .active || hidden { pending = nil }
      guard phase == .active else { return }
      if hidden { assets = nil }
      let entry = try? await CompanionStore.shared.entry(for: context.key)
      guard !Task.isCancelled else { return }
      listed = entry != nil
      guard let entry, !hidden else { assets = nil; return }
      if assets?.pack.matches(entry) == true { return }
      assets = nil
      let result = try? await CompanionStore.shared.load(entry)
      if !Task.isCancelled { assets = result }
    }
  }
}

private struct CompanionActor: View {
  let context: CompanionContext
  let assets: CompanionAssets
  let paused, compact: Bool
  @Binding var pending: CompanionReaction?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var position: CGFloat = 0.5
  @State private var facingRight: Bool?
  @State private var step: CompanionMotion.Step?
  @State private var command = "enter_stage"
  @State private var generation = 0
  @State private var quiet = false
  @State private var dragStart: CGFloat?
  @State private var vertical = false

  private var pack: CompanionPack { assets.pack }
  private var display: CompanionPack.Display { pack.config.display }
  private var baseRight: Bool { pack.config.baseFacing == "right" }
  private var moving: Bool { !paused && !reduceMotion && !compact && !assets.frames.isEmpty }
  private var height: CGFloat {
    compact ? min(44, max(34, display.narrowCompactAvatarPx)) : min(96, max(72, display.targetHeightPx))
  }

  private struct Playback: Equatable {
    let generation: Int
    let span: CGFloat
    let running: Bool
  }

  var body: some View {
    GeometryReader { space in
      let frame = moving && dragStart == nil ? step : nil
      let image = frame.map { assets.frames[$0.frame] } ?? assets.still
      let scale = min(height / (display.standingHeightPx ?? display.frameHeightPx), (height + 14) / CGFloat(image.height))
      let bodyWidth = max(36, height * 0.62)
      let padding = min(space.size.width / 2, max(24, height * 0.49))
      let span = max(0, space.size.width - 2 * padding)
      let right = facingRight ?? baseRight
      let mirrored = right != baseRight
      let offset = frame?.offset ?? .zero
      let running = moving && dragStart == nil && span > 0
      ZStack(alignment: .bottom) {
        Ellipse().fill(sky.opacity(0.14)).frame(width: bodyWidth, height: 5).blur(radius: 2)
        Image(decorative: image, scale: 1)
          .resizable().interpolation(.high)
          .frame(width: CGFloat(image.width) * scale, height: CGFloat(image.height) * scale)
          .scaleEffect(x: mirrored ? -1 : 1, y: 1)
          .offset(x: offset.width * scale * (mirrored ? -1 : 1),
                  y: (min(20, max(0, display.footPadPx)) + offset.height) * scale)
      }
      .frame(width: max(44, height * 0.88), height: space.size.height, alignment: .bottom)
      .contentShape(Rectangle())
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(context.name + "的小人")
      .accessibilityAddTraits(.isButton)
      .accessibilityIdentifier(compact ? "companion-compact" : "companion-actor")
      .accessibilityAction { tap() }
      .gesture(drag(span: span))
      .position(x: padding + span * (compact ? 0.5 : position), y: space.size.height / 2)
      .task(id: Playback(generation: generation, span: span, running: running)) {
        step = nil
        guard running else { command = "idle_rest"; return }
        let intent = command
        command = "idle_rest"
        await play(intent, span: span, bodyWidth: bodyWidth)
      }
    }
    .frame(height: compact ? 44 : height + 12)
    .clipped()
    .onChange(of: pending, initial: true) { _, event in
      guard let event else { return }
      pending = nil
      guard event.expires > .now else { return }
      let intent = event.performance(in: pack)
      if intent == "quiet_companion" { quiet = true }
      if intent == "playful_tumble" || intent == "curious_step" { quiet = false }
      if moving && dragStart == nil { trigger(intent) }
    }
    .onChange(of: compact || paused) { dragStart = nil; vertical = false }
  }

  private func trigger(_ intent: String) {
    command = intent
    generation += 1
  }

  private func tap() {
    guard !paused && !quiet && !compact else { return }
    if moving { trigger("tap_react") }
    context.onTap()
  }

  private func drag(span: CGFloat) -> some Gesture {
    DragGesture(minimumDistance: 0, coordinateSpace: .global)
      .onChanged { value in
        guard !compact, !paused, !vertical, span > 0 else { return }
        let dx = value.translation.width, dy = value.translation.height
        if dragStart == nil {
          guard max(abs(dx), abs(dy)) > 6 else { return }
          if abs(dy) > abs(dx) { vertical = true; return }
          dragStart = position
        }
        let next = min(1, max(0, (dragStart ?? position) + dx / span))
        if next != position { facingRight = next > position }
        position = next
      }
      .onEnded { value in
        if !vertical && dragStart == nil && max(abs(value.translation.width), abs(value.translation.height)) <= 6 {
          tap()
        }
        vertical = false
        dragStart = nil
      }
  }

  private func play(_ intent: String, span: CGFloat, bodyWidth: CGFloat) async {
    let idle = pack.config.defaultAction
    let name = pack.resolve(intent)
    if name != idle, let (action, _) = pack.action(name) {
      if intent == "enter_stage" && action.travelBodyWidths > 0 { position = min(0.5, 12 / span) }
      let target = CompanionMotion.destination(intent: intent, from: position * span, span: span,
        bodyWidth: bodyWidth, action: action, mapping: pack.config.intentMap[intent]) / span
      let frames = CompanionMotion.steps(pack, action: name, bodyWidth: bodyWidth)
      if target != position { facingRight = target > position }
      repeat {
        for frame in frames {
          guard !Task.isCancelled else { return }
          step = frame
          let distance = min(abs(target - position), frame.travel / span)
          if distance > 0 {
            withAnimation(.linear(duration: Double(frame.milliseconds) / 1000)) {
              position = distance >= abs(target - position) ? target : position + (target > position ? distance : -distance)
            }
          }
          try? await Task.sleep(for: .milliseconds(frame.milliseconds))
          if action.loop && position == target { break }
        }
      } while !Task.isCancelled && action.loop && position != target && frames.contains(where: { $0.travel > 0 })
      if let hold = action.holdLastMs, hold > 0 { try? await Task.sleep(for: .milliseconds(min(hold, 10_000))) }
      guard !Task.isCancelled else { return }
      if intent == "enter_stage" { facingRight = baseRight }
    }

    let frames = CompanionMotion.steps(pack, action: idle, bodyWidth: bodyWidth)
    let action = pack.config.actions[idle]
    guard frames.count > 1 else { step = frames.first; return }
    var blink = ContinuousClock.now
    while !Task.isCancelled {
      for (i, frame) in frames.enumerated() {
        guard !Task.isCancelled else { return }
        if i == action?.blinkFrameIndex {
          guard ContinuousClock.now >= blink else { continue }
          let low = max(500, min(10_000, action?.organicBlinkMinMs ?? 2600))
          let high = max(low, min(15_000, action?.organicBlinkMaxMs ?? 4800))
          blink = ContinuousClock.now + .milliseconds(Int.random(in: low...high))
        }
        step = frame
        try? await Task.sleep(for: .milliseconds(frame.milliseconds))
      }
    }
  }
}
