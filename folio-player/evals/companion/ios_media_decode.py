#!/usr/bin/env python3
"""Compile the current iOS wire models and decode turns with additive media fields."""

import json
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
MODEL = ROOT / "apps/ios/Folio/Exploration.swift"

STUB = """
struct Work { let slug: String; let chapters: [Entry]? }
struct Entry { let title, slug: String }
enum Page {
  case world(String, String?)
  case chapter(String, String, String?, String?)
  case person(String, String, String?)
  case scene(String, String, String?)
}
"""

CHECK = """
let payload = FileHandle.standardInput.readDataToEndOfFile()
private let histories = try JSONDecoder().decode([ExplorationHistory].self, from: payload)
precondition(histories.count == 3)
for (index, history) in histories.enumerated() {
  precondition(history.turns.count == 1)
  let turn = history.turns[0]
  precondition(turn.status == .completed && turn.answer == "灯亮了。")
  precondition(turn.cards.count == 1 && turn.cards.first?.id == "lamp")
  precondition(turn.media.map(\.kind.rawValue) == (index == 2 ? ["person","relation","scene"] : []))
}
print("iOS ExplorationHistory decoded existing, empty and additive setting-card media; status, answer and citations match")
"""


def main():
    text = MODEL.read_text()
    models = text[text.index("private func explorationDestination("):text.index("enum ExplorationRestore")] + text[text.index("private struct ExplorationHistory:"):text.index("private enum EpisodeCompanionScopeError")]
    with tempfile.TemporaryDirectory(prefix="folio-ios-media-") as folder:
        source = Path(folder) / "main.swift"
        source.write_text("import Foundation\n" + STUB + models + CHECK)
        command = ["swiftc", str(source), "-o", str(Path(folder) / "check")]
        subprocess.run(command, check=True)
        card = {"id": "lamp", "kind": "evidence", "title": "灯塔", "text": "灯亮了。",
                "href": "/work/harbor-frequency/chapter/lighthouse#reading-reply", "source": "原段"}
        turn = {"id": "fixture", "question": "灯怎么样了？", "answer": card["text"],
                "chapter": "lighthouse", "scene": "", "status": "completed", "cards": [card]}
        art = {"assetId": "fixture-art", "image": "/art/moon.webp", "sourceKind": "editorial", "credit": "Folio"}
        person = {"slug": "moon", "name": "小月", "href": "/work/harbor-frequency/character/moon", "art": art}
        base = {"afterParagraph": 1, "cardIds": [card["id"]], "sourceHref": card["href"]}
        shapes = [
            {**base, "kind": "person", "id": "p", "person": person, "line": "夜班播音员。"},
            {**base, "kind": "relation", "id": "r", "people": [person, {**person, "slug": "keeper", "href": "/work/harbor-frequency/character/keeper",
                              "art": {**art, "assetId": "fixture-keeper", "image": "/art/keeper.webp"}}],
             "phase": "灯塔", "line": "同事教过她调频。"},
            {**base, "kind": "scene", "id": "s", "chapter": "lighthouse", "block": "reply", "quote": "灯亮了。"},
            {**base, "kind": "still", "id": "legacy", "image": art["image"], "caption": "原有插画"},
            {**base, "kind": "future-media", "id": "future", "invalid": {}},
        ]
        histories = [{"sessionId": "fixture", "chapter": turn["chapter"], "scene": "", "turns": [value]}
                     for value in (turn, {**turn, "media": []}, {**turn, "media": shapes})]
        subprocess.run([str(Path(folder) / "check")], input=json.dumps(histories), text=True, check=True)


if __name__ == "__main__":
    main()
