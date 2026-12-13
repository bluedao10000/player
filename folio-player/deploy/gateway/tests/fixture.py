"""Private upstream fixture for the gateway smoke test."""
import json
import re
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

world = {
    "slug": "tidepost",
    "title": "白帆港",
    "edition_label": "原创",
    "intro": "业务节点读者数据",
    "origin": "original",
    "href": "/work/tidepost",
    "hero_asset_key": "/art/night-post.webp",
}
chapter = {
    "slug": "night-courier", "title": "夜班信使", "label": "第一章",
    "intro": "白帆港的夜晚", "image": "/art/night-post.webp", "href": "/story/night-courier",
}


# Four works exercise both featured and strip layouts plus the chapter/scene sections.
pre_sized = "/i/1d9f12ff9797c51e70f40931b000303efc1bbd8fe1ef01101b6c7403f5869829?format=webp&w=320"
discovery = [
    {**world, "characters": [], "chapters": [chapter], "scene": None},
    {**world, "slug": "fixture-lead", "title": "测试精选", "edition_label": "2026", "origin": "external",
     "href": "/work/fixture-lead", "chapters": [{**chapter, "image": pre_sized}], "scene": None,
     "characters": [{"name": "测试角色", "role": "主角", "href": "/work/fixture-lead/character/test",
                     "portrait": world["hero_asset_key"]}]},
    {**world, "slug": "fixture-classic", "title": "测试经典", "edition_label": "2019", "origin": "external",
     "href": "/work/fixture-classic", "characters": [], "chapters": [],
     "scene": {"title": "测试片段", "place": "港口", "href": "/work/fixture-classic/scene/test",
               "image": world["hero_asset_key"]}},
    {**world, "slug": "fixture-tile", "title": "测试卡片", "edition_label": "2025", "origin": "external",
     "href": "/work/fixture-tile", "characters": [], "chapters": [chapter], "scene": None},
]


stream_path = "/api/v1/reader/exploration/tidepost/turns/"
stream_turn = "00000000-0000-4000-8000-000000000001"
stream_session = "00000000-0000-4000-8000-000000000002"

progress_follows = "/api/v1/reader/weekly-follows"
progress_guess = "/api/v1/reader/roleplay/tidepost/night-courier/guess"
progress_reveal = "/api/v1/reader/roleplay/tidepost/night-courier/reveal"
progress_paths = {
    progress_follows: {"works": ["tidepost"]},
    progress_guess: {"guess": {"revision": 1, "predictionIndex": 0}, "closed": False},
    progress_reveal: {"items": []},
}


class Service(BaseHTTPRequestHandler):
    def reply(self, code, data, headers=None):
        self.send_response(code)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def explore_events(self, turn, query):
        if self.headers.get("Authorization") != "Bearer " + "a" * 64:
            return self.reply(401, b'{"code":"fixture_auth"}')
        if turn != stream_turn or parse_qs(query).get("session") != [stream_session]:
            return self.reply(404, b'{"code":"fixture_not_found"}')
        if self.headers.get("Last-Event-ID") != "3" or self.headers.get("Accept") != "text/event-stream":
            return self.reply(400, b'{"code":"fixture_cursor"}')
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        frames = (
            (0, b'event: delta\ndata: {"delta":"first","attempt":1,"fromByte":0}\n\n'),
            (0.3, b'id: 4\nevent: media\ndata: {"seq":"4","media":[]}\n\n'),
            (20.7, b'id: 5\nevent: done\ndata: {"seq":"5","status":"completed"}\n\n'),
        )
        for delay, frame in frames:
            time.sleep(delay)
            self.wfile.write(frame)
            self.wfile.flush()

    def progress(self, path, body=None):
        if self.headers.get("Authorization") != "Bearer " + "a" * 64:
            return self.reply(401, b'{"code":"fixture_auth"}')
        if self.headers.get("X-Reader-ID") != stream_session:
            return self.reply(409, b'{"code":"fixture_wrong_reader"}')
        value = progress_paths[path].copy()
        if body is not None:
            expected = {"work": "tidepost", "following": True} if path == progress_follows else value["guess"]
            if json.loads(body) != expected:
                return self.reply(400, b'{"code":"fixture_body"}')
            value.pop("closed", None)
        return self.reply(200, json.dumps(value).encode(), {
            "Content-Type": "application/json", "Cache-Control": "private, no-store",
        })

    def do_GET(self):
        url = urlsplit(self.path)
        path = url.path
        if path in progress_paths:
            return self.progress(path)
        if match := re.fullmatch(stream_path + r"([0-9a-f-]+)/events", path):
            return self.explore_events(match[1], url.query)
        if path == "/api/v1/knowledge/discovery":
            data = {"items": discovery}
        elif path == "/api/v1/knowledge/worlds/tidepost/chapters/night-courier":
            data = {
                "work": world, "chapter": chapter,
                "blocks": [{"key": "first", "text": "测试章节正文", "anchors": ["passage-unstamped-letter"]}],
                "scenes": [], "chapter_cast": [],
            }
        elif path == "/api/v1/knowledge/worlds/tidepost/chapters/legacy":
            data = {
                "work": world, "chapter": {**chapter, "slug": "legacy", "href": "/work/tidepost/chapter/legacy"},
                "research": {"paragraphs": [{"text": "旧版导读正文"}]},
                "blocks": [{"key": "pier", "text": "码头的场景", "anchors": ["passage-pier", "old-pier"]}],
                "scenes": [], "attribution": [],
            }
        elif path == "/api/v1/knowledge/worlds/tidepost/scenes/unstamped-letter":
            data = {
                "work": world, "chapter": chapter, "scene": {"href": "/work/tidepost/scene/unstamped-letter", "title": "邮局的灯", "place": "邮局", "text": "回到章节"},
                "scene_cast": [], "attribution": [],
                "return_to": {"href": "/story/night-courier#passage-unstamped-letter"},
            }
        elif path == "/api/v1/knowledge/worlds/tidepost":
            data = {"work": world, "storylines": [], "characters": [], "scenes": []}
        elif path in ("/api/v1/knowledge/weekly-updates", "/api/v1/knowledge/latest-updates"):
            data = {"items": []}
        elif path == "/api/v1/knowledge/sitemap-entries":
            data = {"items": [{"href": chapter["href"], "lastmod": "2026-10-20T01:25:00Z"}]}
        elif path == "/api/v1/knowledge/works":
            data = {"items": [], "next_cursor": None}
        else:
            self.reply(404, b"")
            return
        self.reply(200, json.dumps(data).encode(), {"Content-Type": "application/json"})

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        if self.path in (progress_follows, progress_guess):
            return self.progress(self.path, body)
        if self.path == "/api/billing/alipay/notify":
            self.reply(200 if body == b"out_trade_no=reader-order&test=%2B+%26" else 422, b"success")
        elif self.path == "/api/v1/reader/wechat/start":
            self.reply(200, json.dumps({"proof": "a" * 64, "url": "https://open.weixin.qq.com/test"}).encode())
        else:
            self.reply(404, b"")


ThreadingHTTPServer(("0.0.0.0", 4311), Service).serve_forever()
