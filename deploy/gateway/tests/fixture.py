"""Private upstream fixture for the gateway smoke test."""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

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


class Service(BaseHTTPRequestHandler):
    def reply(self, code, data, headers=None):
        self.send_response(code)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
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
        if self.path == "/api/billing/alipay/notify":
            self.reply(200 if body == b"out_trade_no=reader-order&test=%2B+%26" else 422, b"success")
        elif self.path == "/api/v1/reader/wechat/start":
            self.reply(200, json.dumps({"proof": "a" * 64, "url": "https://open.weixin.qq.com/test"}).encode())
        else:
            self.reply(404, b"")


ThreadingHTTPServer(("0.0.0.0", 4311), Service).serve_forever()
