import Foundation

// The public stream uses one JSON data line per event. A checkpoint is authoritative;
// previews can be dropped, repeated or superseded by another generation attempt.
struct ExplorationStream: Equatable {
  private struct Payload: Decodable {
    struct Snapshot: Decodable {
      let answer: String
      let streamAttempt: Int?
    }
    let turn: Snapshot?
    let stage, delta, answer: String?
    let attempt, fromByte: Int?
  }

  let id: String
  private(set) var raw = ""
  private(set) var stage: String?
  private(set) var attempt = 0
  var answer: String { ConversationCopy.prose(raw) }
  var waiting: String {
    switch stage {
    case "compose": "正在组织回答…"
    case "check": "正在核对细节…"
    default: "正在回看剧情…"
    }
  }

  mutating func consume(_ event: String, data: String) throws -> Bool {
    if ["done", "failed", "interrupted"].contains(event) { return true }
    guard ["delta", "stage", "snapshot", "checkpoint"].contains(event) else { return false }
    let payload = try JSONDecoder().decode(Payload.self, from: Data(data.utf8))
    if let next = payload.attempt ?? payload.turn?.streamAttempt {
      if next < attempt { return false }
      if next > attempt { attempt = next; raw = ""; stage = nil }
    }
    switch event {
    case "stage": stage = payload.stage
    case "delta":
      if let delta = payload.delta, payload.fromByte == raw.utf8.count { raw += delta }
    case "snapshot", "checkpoint":
      if let value = payload.turn?.answer ?? payload.answer { raw = value }
    default: break
    }
    return false
  }
}

extension Shelf {
  func streamReply(path: String, session: String, turn: String,
                   update: (ExplorationStream) -> Void) async throws {
    guard hasChatIdentity, UUID(uuidString: turn) != nil, UUID(uuidString: session) != nil else {
      throw URLError(.badURL)
    }
    let owner = readerGeneration
    var request = try readerRequest(path + "/turns/" + turn + "/events",
                                    explorationSession: session, useGuest: true)
    request.timeoutInterval = 35
    request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
    let (bytes, response) = try await URLSession.shared.bytes(for: request)
    defer { bytes.task.cancel() }
    guard (response as? HTTPURLResponse)?.statusCode == 200, response.mimeType == "text/event-stream"
    else { throw URLError(.unsupportedURL) }

    var stream = ExplorationStream(id: turn)
    var kind = ""
    for try await line in bytes.lines {
      try Task.checkCancellation()
      guard readerGeneration == owner else { throw CancellationError() }
      if line.hasPrefix("event:") {
        kind = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
      } else if line.hasPrefix("data:") {
        if try stream.consume(kind, data: String(line.dropFirst(5))) { return }
        update(stream)
        kind = ""
      }
    }
    throw URLError(.networkConnectionLost)
  }
}
