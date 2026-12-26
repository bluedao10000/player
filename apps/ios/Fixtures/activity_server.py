"""Serve fictional iOS UI test data. Run with python3 activity_server.py --port 4310."""

import argparse
import hashlib
import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from uuid import UUID


ROLE_ID = "17ef9383-5753-4e06-a79c-50cd72f39101"
CHAT_ID = "17ef9383-5753-4e06-a79c-50cd72f39102"
OLDER_ID = "17ef9383-5753-4e06-a79c-50cd72f39103"
READER_ID = "17ef9383-5753-4e06-a79c-50cd72f39104"
CODE = "246810"
TEST_GRANT = "1" * 64
GUEST_GRANT = "2" * 64
OTHER_GRANT = "3" * 64
GUEST_ID = "17ef9383-5753-4e06-a79c-50cd72f39109"
OTHER_READER = "17ef9383-5753-4e06-a79c-50cd72f39110"
ROLE_WORK = "lighthouse-signal"
KEEPER_ALIAS = "cast-012ff5686818"
CHAT_WORK = "night-map"
FIRST, NEXT = "empty-beacon", "morning-signal"
ROLE_PATH = f"roleplay/{ROLE_WORK}/{FIRST}"
TARGET_PATH = f"roleplay/{ROLE_WORK}/{NEXT}"
REROLL_ROOM = f"{ROLE_PATH}/sessions/{ROLE_ID}"
REROLL_TURN = "17ef9383-5753-4e06-a79c-50cd72f39105"
OTHER_TURN = "17ef9383-5753-4e06-a79c-50cd72f39106"
LATER_CHAT = "17ef9383-5753-4e06-a79c-50cd72f39107"
REROLL_READER = "17ef9383-5753-4e06-a79c-50cd72f39108"
ENTRY = {
    "id": "signal-deck",
    "character": "keeper",
    "characterName": "灯塔领航员",
    "label": "值夜",
    "prompt": "海上安静下来。",
}
PREDICTION = {
    "title": "空灯塔会亮起来吗？",
    "support": "还剩一盏值夜灯。",
    "counterpoint": "这一带可能停电。",
    "watch": "留意塔顶。",
}
OPENING_CHAPTER = "first-watch"
OPENING_PATH = f"roleplay/{ROLE_WORK}/{OPENING_CHAPTER}"
OPENING_SCENES = [
    {**ENTRY, "id": "price", "label": "问价", "prompt": "价钱还没开，你怎么知道柜台后那人真想买？"},
    {**ENTRY, "id": "exit", "label": "留意出口", "prompt": "你刚进门就留意出口，是在替你们俩找退路吗？"},
    {**ENTRY, "id": "silent", "label": "无开场台词", "prompt": " \n "},
    {**ENTRY, "id": "oversize", "label": "长开场台词", "prompt": "字" * 1501},
]


def entry(work, kind, slug, title, subtitle=""):
    return {
        "slug": slug,
        "title": title,
        "subtitle": subtitle,
        "href": f"/work/{work}/{kind}/{slug}",
    }


CATALOG = {
    "items": [
        {
            "slug": ROLE_WORK,
            "title": "灯塔信号",
            "edition": "2026 年 TV 版 · Beacon",
            "intro": "一座由守灯人看管的灯塔。",
            "href": f"/work/{ROLE_WORK}",
            "characters": [entry(ROLE_WORK, "character", "keeper", "灯塔领航员", "Beacon")],
            "chapters": [
                entry(ROLE_WORK, "chapter", FIRST, "空灯塔", "第 1 集 · Beacon"),
                {**entry(ROLE_WORK, "chapter", NEXT, "晨间信号", "第 2 集"), "intro": "信号台的灯亮了，守灯人正等着交班。"},
            ],
        },
        {
            "slug": CHAT_WORK,
            "title": "夜航地图",
            "edition": "2025 年 TV 版",
            "intro": "夜航者结伴出海。",
            "href": f"/work/{CHAT_WORK}",
            "chapters": [entry(CHAT_WORK, "chapter", "first-voyage", "第一班夜航", "第 1 集")],
        },
    ]
}
WEEKLY = [
    {
        "work": ROLE_WORK,
        "chapter": NEXT,
        "workName": "灯塔信号",
        "episode": 2,
        "revision": 8,
        "status": "aired",
    }
]


class ActivityServer(ThreadingHTTPServer):
    watched = False
    rejected_second_page = False
    opening_watched = False
    opening_rooms = None
    reroll_id = None
    rerolled = False
    role_room_opened = False
    companion_watched = False
    companion_id = None
    companion_turn = None
    activity_confirmations = 0
    companion_confirmations = 0
    entry_states = None


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, data, status=200):
        self.send_bytes(json.dumps(data, ensure_ascii=False).encode(), "application/json", status)

    def send_bytes(self, body, content_type, status=200):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def companion(self, path):
        # Exercise the real web atlas through the fictional cast, without bundling assets in the app.
        folder = (Path(__file__).resolve().parents[2] / "web/src/features/worlds/companion/packs"
                  / "apothecary-diaries-s3-2026/maomao")
        prefix = "/published/v1/companions/"
        if path in (prefix + "atlas.png", prefix + "fallback.png"):
            return self.send_bytes((folder / Path(path).name).read_bytes(), "image/png")
        config = {**json.loads((folder / "character.json").read_text()), "workId": ROLE_WORK,
                  "characterId": "keeper", "displayName": "灯塔领航员"}
        key = ROLE_WORK + "/keeper"
        payload = {"schemaVersion": 1, "config": config, "atlas": json.loads((folder / "atlas.json").read_text()),
                   "atlasSha256": hashlib.sha256((folder / "atlas.png").read_bytes()).hexdigest(),
                   "fallbackSha256": hashlib.sha256((folder / "fallback.png").read_bytes()).hexdigest()}
        digest = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode())
        entry = {"packSha256": digest.hexdigest(), "assetVersion": config["assetVersion"],
                 "atlasUrl": prefix + "atlas.png", "fallbackUrl": prefix + "fallback.png"}
        if path == prefix + "pack.json":
            return self.reply({**payload, **entry, "assetKey": key})
        return self.reply({"schemaVersion": 1, "enabled": True, "packs": {key: {
            **entry, "packUrl": prefix + "pack.json", "workId": ROLE_WORK, "characterId": "keeper",
            "atlasSha256": payload["atlasSha256"], "fallbackSha256": payload["fallbackSha256"]}}})

    def do_GET(self):
        self.dispatch()

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        self.dispatch(json.loads(self.rfile.read(length) or b"{}"))

    def dispatch(self, body=None):
        url = urlsplit(self.path)
        query = parse_qs(url.query)
        opening = url.path.startswith("/opening/")
        reroll = url.path.startswith("/reroll/")
        segment = url.path.split("/")[1]
        mode = segment if segment in {"entry-recommendation", "entry-invite", "entry-guest", "entry-withdrawn",
                                      "entry-oneshot", "entry-ordinary", "entry-chat"} else ""
        if mode:
            path = url.path.removeprefix("/" + mode)
        else:
            path = url.path.removeprefix("/opening") if opening else url.path.removeprefix("/reroll") if reroll else url.path
        if mode == "entry-chat" and path.startswith("/published/v1/companions/"):
            return self.companion(path)
        if path == "/ios-data/v1/discovery":
            return self.reply(CATALOG)
        if path == f"/ios-data/v1/works/{ROLE_WORK}":
            work = CATALOG["items"][0]
            return self.reply({"work": work, "premise": work["intro"], "characters": work["characters"],
                               "stories": [{"title": "分集", "chapters": work["chapters"]}]})
        if path == f"/ios-data/v1/works/{ROLE_WORK}/characters/keeper":
            return self.reply({
                "person": CATALOG["items"][0]["characters"][0], "worldTitle": "灯塔信号",
                "chapters": [CATALOG["items"][0]["chapters"][1]], "scenes": [],
                "characterTopics": ["领航员为什么一直守在灯塔？", "他在等谁的信号？"],
            })
        for work in CATALOG["items"]:
            for chapter in work["chapters"]:
                if path == f"/ios-data/v1/works/{work['slug']}/chapters/{chapter['slug']}":
                    return self.reply({"chapter": chapter, "worldTitle": work["title"], "edition": work["edition"],
                        "blocks": [{"key": "fixture", "text": "本集阅读页。", "anchors": []}],
                        "illustrations": [], "scenes": []})
        if path == "/ios-data/v1/latest-updates" and opening:
            return self.reply({"items": [{**WEEKLY[0], "chapter": OPENING_CHAPTER, "episode": 3, "revision": 9}]})
        if path in ("/ios-data/v1/latest-updates", "/ios-data/v1/weekly-updates") and mode in {"entry-oneshot", "entry-guest"}:
            leading = {**WEEKLY[0], "revision": 9}
            secondary = {"work": CHAT_WORK, "chapter": "first-voyage", "workName": "夜航地图",
                         "episode": 1, "revision": 5, "status": "aired"}
            return self.reply({"items": [leading, secondary] if mode == "entry-oneshot" else [leading]})
        if path in ("/ios-data/v1/latest-updates", "/ios-data/v1/weekly-updates") and mode == "entry-ordinary":
            return self.reply({"items": [{**WEEKLY[0], "chapter": FIRST, "episode": 1, "revision": 7}]})
        if path in ("/ios-data/v1/latest-updates", "/ios-data/v1/weekly-updates"):
            return self.reply({"items": WEEKLY})
        if path == "/api/v1/search":
            return self.reply({"messages": [{"ID": "fixture"}]})
        if path == "/api/v1/message/fixture":
            return self.reply({"Text": CODE})
        if not path.startswith("/ios-account/"):
            return self.reply({"error": "Unknown fixture route"}, 404)
        self.account(path.removeprefix("/ios-account/"), query, body, opening=opening, reroll=reroll, mode=mode)

    def account(self, path, query, body, opening=False, reroll=False, mode=""):
        if path == "fixture-watch-count":
            count = self.server.companion_confirmations if reroll else self.server.activity_confirmations
            return self.reply({"confirmations": count})
        if mode:
            if self.server.entry_states is None:
                self.server.entry_states = {}
            state = self.server.entry_states.setdefault(mode, {
                "watched": False, "rooms": {}, "status_calls": 0, "events": [], "send_id": None,
                "claimed": False,
            })
            if path == "guest/session" and body is not None:
                return self.reply({"id": GUEST_ID, "token": GUEST_GRANT})
            if path == "activity" and self.headers.get("X-Guest-Token") == GUEST_GRANT:
                return self.reply({"conversations": [], "guesses": []})
            if mode == "entry-chat" and path == f"exploration/{ROLE_WORK}" and body is None:
                return self.reply({"sessionId": CHAT_ID, "chapter": "", "scene": "", "contextKind": "work", "turns": []})
            if path == "fixture-state":
                return self.reply({"events": state["events"], "claimed": state["claimed"],
                    "statusCalls": state["status_calls"]})
            if path == "fixture-reset" and body == {}:
                state.update(watched=False, rooms={}, status_calls=0, events=[], send_id=None, claimed=False)
                return self.reply({})
            if path.startswith("roleplay/"):
                return self.entry_roleplay(mode, state, path, query, body)
        if path == "code" and body and body.get("email", "").endswith("@example.invalid"):
            return self.reply({})
        if (path == "verify" and body and body.get("code") == CODE
                and body.get("email", "").endswith("@example.invalid")):
            if opening:
                self.server.opening_watched = False
                self.server.opening_rooms = {}
            elif reroll:
                self.server.reroll_id = None
                self.server.rerolled = False
                self.server.role_room_opened = False
                self.server.companion_watched = False
                self.server.companion_id = None
                self.server.companion_turn = None
                self.server.companion_confirmations = 0
            elif mode:
                guest = self.headers.get("X-Guest-Token") == GUEST_GRANT
                state["claimed"] = guest
                if not guest:
                    state.update(watched=False, rooms={}, status_calls=0, events=[], send_id=None)
            else:
                self.server.watched = False
                self.server.rejected_second_page = False
                self.server.activity_confirmations = 0
            token = OTHER_GRANT if mode == "entry-guest" and body["email"] == "ios-change@example.invalid" else TEST_GRANT
            return self.reply({"token": token})
        if path == f"{ROLE_PATH}/status" and body is None:
            return self.reply({"status": "aired", "episode": 1, "revision": 7})
        if path == f"{TARGET_PATH}/status" and body is None:
            return self.reply({"status": "aired", "episode": 2, "revision": 8})
        if opening and path == OPENING_PATH + "/status" and body is None:
            return self.opening_roleplay(path, body)
        authorization = self.headers.get("Authorization")
        other_reader = mode == "entry-guest" and authorization == "Bearer " + OTHER_GRANT
        if authorization != "Bearer " + TEST_GRANT and not other_reader:
            return self.reply({"error": "Test reader session required"}, 401)
        if path == "state":
            return self.reply({
                "id": OTHER_READER if other_reader else REROLL_READER if reroll else READER_ID,
                "email": "ios-change@example.invalid" if other_reader else "ios-hub@example.invalid", "plan": "free",
                "pending": False, "wechatLinked": False, "bookmarks": [], "positions": [],
            })
        if path == "membership":
            return self.reply({"plan": "free", "periodEnd": "", "credits": 60, "usedMicro": 0})
        if path in {"progress", "bookmark"} and body is not None:
            return self.reply({})
        if path == "logout" and body is not None:
            return self.reply({})
        if path == "weekly-follows":
            return self.reply({"works": [ROLE_WORK]})
        if path == "weekly-watches":
            watched = [f"{ROLE_WORK}/{FIRST}"]
            if self.server.watched:
                watched.append(f"{ROLE_WORK}/{NEXT}")
            return self.reply({"watched": watched, "chatted": [f"{ROLE_WORK}/{FIRST}"]})
        if path == "activity":
            if opening or mode:
                return self.reply({"conversations": [], "guesses": []})
            return self.activity(query)
        if opening and (path == OPENING_PATH or path.startswith(OPENING_PATH + "/")):
            return self.opening_roleplay(path, body)
        if reroll and path in (ROLE_PATH, REROLL_ROOM, f"{ROLE_PATH}/confirm",
                f"exploration/{ROLE_WORK}", f"exploration/{ROLE_WORK}/sessions"):
            return self.reroll_roleplay(path, query, body)
        if path.startswith("roleplay/"):
            return self.roleplay(path, query, body)
        if path == f"exploration/{CHAT_WORK}" and query.get("session") == [CHAT_ID] and body is None:
            return self.reply({
                "sessionId": CHAT_ID, "chapter": "first-voyage", "scene": "", "contextKind": "chapter",
                "turns": [{
                    "id": "map-turn", "question": "先读哪一张地图？", "answer": "陪聊只回到原来的夜航地图。",
                    "chapter": "first-voyage", "scene": "", "status": "completed",
                }],
            })
        return self.reply({"error": "Unknown fixture account route"}, 404)

    def activity(self, query):
        now = int(time.time() * 1000)
        if query.get("cursor") == ["fixture-page-2"]:
            if not self.server.rejected_second_page:
                self.server.rejected_second_page = True
                return self.reply({"error": "Fixture requests one pagination retry"}, 503)
            return self.reply({
                "conversations": [{
                    "kind": "roleplay", "work": ROLE_WORK, "updatedAt": now - 86400000,
                    "sessionId": OLDER_ID, "chapter": FIRST, "episode": 1, "revision": 7,
                    "scene": ENTRY["id"], "characterName": ENTRY["characterName"],
                }],
                "guesses": [],
            })
        return self.reply({
            "conversations": [
                {
                    "kind": "roleplay", "work": ROLE_WORK, "updatedAt": now,
                    "sessionId": ROLE_ID, "chapter": FIRST, "episode": 1, "revision": 7,
                    "scene": ENTRY["id"], "characterName": ENTRY["characterName"],
                },
                {
                    "kind": "exploration", "work": CHAT_WORK, "updatedAt": now - 60000,
                    "sessionId": CHAT_ID, "chapter": "first-voyage", "episode": 1,
                },
            ],
            "guesses": [{
                "work": ROLE_WORK, "chapter": FIRST, "revision": 7, "predictionIndex": 0,
                "updatedAt": now - 120000, "episode": 1, "revealChapter": NEXT,
                "revealEpisode": 2, "watched": self.server.watched,
            }],
            "nextCursor": "fixture-page-2",
        })

    def roleplay(self, path, query, body):
        if path == ROLE_PATH and query.get("history") == ["1"] and body is None:
            return self.reply({
                "status": "aired", "episode": 1, "revision": 7, "watched": True,
                "entries": [ENTRY], "editorial": {"predictions": [PREDICTION]},
            })
        if (path == f"{ROLE_PATH}/sessions/{ROLE_ID}" and query.get("history") == ["1"]
                and body is None):
            return self.reply({
                "id": ROLE_ID, "entry": ENTRY, "revisionChanged": False,
                "state": {"mode": "acting", "turns": [{
                    "id": "lighthouse-turn", "text": "塔上还有人吗？", "answer": "我一直守在这座塔上。",
                }]},
            })
        if path == f"{ROLE_PATH}/guess" and body is None:
            return self.reply({"guess": {"revision": 7, "predictionIndex": 0, "note": "还有一盏灯。"}})
        if path == f"{TARGET_PATH}/status" and body is None:
            return self.reply({"status": "aired", "episode": 2, "revision": 8})
        if path == TARGET_PATH and body is None:
            watched = self.server.watched
            return self.reply({"status": "aired", "episode": 2, "watched": watched,
                               **({"revision": 8} if watched else {})})
        if path == f"{TARGET_PATH}/confirm" and body and body.get("watched") is True:
            self.server.activity_confirmations += 1
            self.server.watched = True
            return self.reply({"status": "aired", "episode": 2, "revision": 8, "watched": True})
        if path == f"{TARGET_PATH}/reveal" and self.server.watched and body is None:
            return self.reply({"items": [{
                "sourceChapter": FIRST, "sourceRevision": 7, "predictionIndex": 0,
                "title": PREDICTION["title"], "outcome": "confirmed", "reason": "值夜灯在清晨亮起。",
                "evidence": [],
            }]})
        return self.reply({"error": "Fixture blocks this roleplay operation"}, 404)

    def reroll_roleplay(self, path, query, body):
        if path == ROLE_PATH and query.get("history") == ["1"] and body is None:
            watched = not self.server.role_room_opened or self.server.companion_watched
            return self.reply({
                "status": "aired", "episode": 1, "revision": 7, "watched": watched,
                "entries": [ENTRY] if watched else [],
            })
        if path == f"{ROLE_PATH}/confirm" and body and body.get("watched") is True:
            self.server.companion_confirmations += 1
            self.server.companion_watched = True
            return self.reply({"status": "aired", "episode": 1, "revision": 7, "watched": True})
        if path == REROLL_ROOM:
            if body is None and query.get("history") == ["1"]:
                self.server.role_room_opened = True
            elif body and body.get("action") == "reroll" and body.get("targetId") == REROLL_TURN:
                try:
                    operation = UUID(body["id"])
                except (KeyError, TypeError, ValueError):
                    return self.reply({"error": "Expected a replacement operation ID"}, 400)
                if operation.version != 4:
                    return self.reply({"error": "Expected a UUIDv4 replacement operation ID"}, 400)
                if self.server.reroll_id is None:
                    self.server.reroll_id = operation
                    time.sleep(1)
                    return self.reply({"code": "reroll_same_reply", "error": "Fixture same reply"}, 503)
                if self.server.reroll_id != operation:
                    return self.reply({"error": "Retry changed the operation ID"}, 400)
                self.server.rerolled = True
            else:
                return self.reply({"error": "Unexpected roleplay request"}, 404)
            turns = [
                {"id": OTHER_TURN, "text": "海上有什么？", "answer": "只看得见海面。"},
                {"id": REROLL_TURN, "text": "塔上还有人吗？", "answer": "我一直守在这座塔上。"},
            ]
            if self.server.rerolled:
                turns[-1].update(answer="我守到晨班来接。", rerollId=str(self.server.reroll_id))
            return self.reply({
                "id": ROLE_ID, "entry": ENTRY, "revisionChanged": False,
                "rerollAvailable": not self.server.rerolled,
                "state": {"mode": "acting", "turns": turns},
            })
        if path == f"exploration/{ROLE_WORK}/sessions":
            if not self.server.companion_watched or not body or body.get("chapter") != FIRST:
                return self.reply({"error": "An explicit watched chapter is required"}, 400)
            if self.server.companion_id != body["id"]:
                self.server.companion_turn = None
            self.server.companion_id = body["id"]
        elif path == f"exploration/{ROLE_WORK}" and body is None and not query:
            return self.reply({
                "sessionId": LATER_CHAT, "chapter": NEXT, "scene": "", "contextKind": "chapter",
                "turns": [{
                    "id": OTHER_TURN, "question": "灯后来怎么了？", "answer": "后续剧情不应出现在这里。",
                    "chapter": NEXT, "scene": "", "status": "completed", "contextKind": "chapter",
                }],
            })
        elif path == f"exploration/{ROLE_WORK}" and query.get("session") == [self.server.companion_id]:
            if body:
                if body.get("chapter") != FIRST or body.get("contextKind") != "chapter":
                    return self.reply({"error": "The companion must stay on the selected chapter"}, 400)
                self.server.companion_turn = {
                    "id": body["id"], "question": body["question"], "answer": "这集只出现了一盏值夜灯。",
                    "chapter": FIRST, "scene": "", "status": "completed", "contextKind": "chapter",
                }
                if body["question"] == "wrong chapter fixture":
                    self.server.companion_turn.update(answer="另一集的会话不应出现。", chapter="episode-99")
        else:
            return self.reply({"code": "session_unavailable", "error": "The selected chapter chat is unavailable"}, 404)
        turn = self.server.companion_turn
        return self.reply({
            "sessionId": self.server.companion_id, "chapter": FIRST, "scene": "", "contextKind": "chapter",
            "turns": [turn] if turn else [],
        })

    def opening_roleplay(self, path, body):
        episode = {"status": "aired", "episode": 3, "revision": 9}
        if path == OPENING_PATH + "/status" and body is None:
            return self.reply(episode)
        if path == OPENING_PATH + "/confirm" and body and body.get("watched") is True:
            self.server.opening_watched = True
        if path in (OPENING_PATH, OPENING_PATH + "/confirm"):
            if not self.server.opening_watched:
                return self.reply({**episode, "watched": False})
            rooms = self.server.opening_rooms or {}
            return self.reply({
                **episode, "watched": True, "entries": OPENING_SCENES,
                "sessions": [{"id": key, "scene": room["entry"]["id"]} for key, room in rooms.items()],
            })
        if path == OPENING_PATH + "/reveal" and body is None:
            return self.reply({"items": []})
        if not self.server.opening_watched or self.server.opening_rooms is None:
            return self.reply({"error": "Watch confirmation required"}, 403)

        session_path = OPENING_PATH + "/sessions"
        if path == session_path and body and body.get("id"):
            scene = next((entry for entry in OPENING_SCENES if entry["id"] == body.get("scene")), None)
            if scene is not None:
                room = {
                    "id": body["id"], "entry": scene, "revisionChanged": False,
                    "state": {"mode": "acting", "turns": []},
                }
                self.server.opening_rooms[room["id"]] = room
                return self.reply(room)
        if path.startswith(session_path + "/"):
            room = self.server.opening_rooms.get(path.removeprefix(session_path + "/"))
            if room is not None:
                if body is None:
                    return self.reply(room)
                text = body.get("text")
                prompt = room["entry"]["prompt"]
                expected = prompt + "!" if room["entry"]["id"] == "exit" else prompt
                if (body.get("action") == "speak" and body.get("recommended") is (expected == prompt)
                        and text == expected and 0 < len(text) <= 1500):
                    room["state"]["turns"].append({
                        "id": body["id"], "text": text, "answer": "收到完整编辑台词。",
                    })
                    return self.reply(room)
                return self.reply({"error": "Expected the full editorial line"}, 400)
        return self.reply({"error": "Unknown opening fixture route"}, 404)

    def entry_roleplay(self, mode, state, path, query, body):
        keeper = KEEPER_ALIAS if mode == "entry-chat" else "keeper"
        episode_path, number, revision = (ROLE_PATH, 1, 7) if mode == "entry-ordinary" else (TARGET_PATH, 2, 9)
        # Public cast lookups are independent of the reader's watch/room actions.
        if path.endswith("/status") and "characters" in query and body is None:
            if path != episode_path + "/status" or mode == "entry-withdrawn":
                return self.reply({"code": "not_available"}, 404)
            ids = query["characters"][0].split(",")
            return self.reply({"status": "aired", "episode": number, "revision": revision,
                               "characters": [slug for slug in ids if slug == keeper]})
        if mode == "entry-oneshot" and path == f"roleplay/{CHAT_WORK}/first-voyage/status":
            return self.reply({"status": "scheduled", "episode": 1, "revision": 5})
        if not (path == episode_path or path.startswith(episode_path + "/")):
            state["events"].append("wrong-chapter")
            return self.reply({"code": "not_available"}, 404)
        public = {"status": "aired", "episode": number, "revision": revision}
        guest = self.headers.get("X-Guest-Token") == GUEST_GRANT
        reader = self.headers.get("Authorization") in {"Bearer " + TEST_GRANT, "Bearer " + OTHER_GRANT}
        if path == episode_path + "/status" and body is None:
            state["status_calls"] += 1
            if mode == "entry-withdrawn":
                return self.reply({"code": "not_available"}, 404)
            if mode == "entry-recommendation" and state["status_calls"] == 1:
                return self.reply({"error": "Connection interrupted"}, 503)
            return self.reply({**public, **({"characterAvailable": query["character"] == [keeper]}
                if "character" in query else {})})
        if not (guest or reader):
            return self.reply({"error": "Test reader required"}, 401)
        scenes = [ENTRY, {**ENTRY, "id": "shore", "character": "sailor", "characterName": "海岸水手", "label": "礁石"}]
        if mode == "entry-chat":
            scenes[0] = {**ENTRY, "character": keeper, "readerStarters": ["你一直在等我吗？", "今晚换我守灯吧。"]}
        if mode in {"entry-oneshot", "entry-ordinary"}:
            scenes = [ENTRY]
        if path == episode_path + "/confirm":
            if body != {"watched": True, "expectedRevision": revision, "expectedEpisode": number}:
                return self.reply({"code": "revision_changed"}, 409)
            state["watched"] = True
            state["events"].append("confirm")
        if path in (episode_path, episode_path + "/confirm"):
            if not state["watched"]:
                return self.reply({"status": "aired", "episode": number, "watched": False})
            return self.reply({**public, "watched": True, "entries": scenes, "sessions": [
                {"id": key, "scene": room["entry"]["id"], "resumable": True} for key, room in state["rooms"].items()
            ]})
        if path == episode_path + "/reveal":
            return self.reply({"items": []})
        sessions = episode_path + "/sessions"
        if path == sessions and body and state["watched"]:
            scene = next((scene for scene in scenes if scene["id"] == body.get("scene")), None)
            if not scene or body.get("expectedRevision") != revision or body.get("expectedCharacter") != scene["character"]:
                return self.reply({"code": "revision_changed"}, 409)
            room = state["rooms"].setdefault(body["id"], {
                "id": body["id"], "entry": scene, "revisionChanged": False, "revision": revision,
                "opening": "欢迎来到信号台。", "state": {"mode": "acting", "turns": []},
            })
            state["events"].append("open:" + room["entry"]["id"])
            return self.reply(room)
        if mode == "entry-chat" and path.endswith("/suggestions"):
            room = state["rooms"].get(path.split("/")[-2])
            if not room or not room["state"]["turns"] or body != {
                    "turnId": room["state"]["turns"][-1]["id"], "locale": "zh-CN"}:
                return self.reply({"code": "invalid_turn"}, 409)
            state["events"].append("suggestions")
            return self.reply({"turnId": body["turnId"], "suggestions": ["那你先歇一会儿。", "我陪你一起等。"]})
        if path.startswith(sessions + "/"):
            room = state["rooms"].get(path.removeprefix(sessions + "/"))
            if room is None:
                return self.reply({"code": "not_available"}, 404)
            if body is None:
                return self.reply(room)
            if body.get("action") == "exit":
                state["events"].append("exit")
                room["state"]["mode"] = "ended"
                return self.reply(room)
            if body.get("action") == "speak":
                state["events"].append("speak")
                if mode == "entry-guest" and guest:
                    if room["state"]["turns"]:
                        return self.reply({"code": "guest_trial_exhausted", "error": "试聊次数已用完。"}, 429)
                    if state["send_id"] is None:
                        state["send_id"] = body["id"]
                        return self.reply({"error": "Fixture connection interrupted"}, 503)
                    if state["send_id"] != body["id"]:
                        return self.reply({"error": "Retry changed the original message ID"}, 400)
                room["state"]["turns"].append({
                    "id": body["id"], "text": body["text"], "answer": "原会话收到消息。", "mode": "acting", "mood": "warm",
                })
                return self.reply(room)
        return self.reply({"error": "Unexpected roleplay entry fixture operation"}, 404)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=4310)
    with ActivityServer(("127.0.0.1", parser.parse_args().port), Handler) as server:
        server.serve_forever()
