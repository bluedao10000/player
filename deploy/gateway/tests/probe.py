"""Exercise the static site and real image origin through the TLS gateway."""
import base64
import hashlib
import http.client
import json
import re
import socket
import ssl
import sys
import time
from contextlib import closing
from pathlib import Path

http_port, https_port, image_port = map(int, sys.argv[1:4])
context = ssl.create_default_context(cafile=sys.argv[4])
site = "www.folio.example"
image = "img.example.org"
sample = base64.b64decode(Path("apps/image/tests/sample.png.base64").read_bytes())
sha = hashlib.sha256(sample).hexdigest()
path = "/i/" + sha


class LocalTLS(http.client.HTTPSConnection):
    def connect(self):
        raw = socket.create_connection(("127.0.0.1", self.port), timeout=10)
        self.sock = self._context.wrap_socket(raw, server_hostname=self.host)


def fetch(conn, route, method="GET", body=None, headers=None):
    try:
        conn.request(method, route, body, headers or {})
        response = conn.getresponse()
        return response.status, {k.lower(): v for k, v in response.getheaders()}, response.read()
    finally:
        conn.close()


def https(host, route, *args, **kwargs):
    return fetch(LocalTLS(host, https_port, context=context), route, *args, **kwargs)


def admin(route, method, body=None, mime="application/json"):
    return fetch(http.client.HTTPConnection("localhost", image_port, timeout=30), route, method, body, {
        "Authorization": "Bearer test-token-of-at-least-thirty-two-characters",
        "Content-Type": mime,
    })


# Public variants go directly to R2. A signed or credentialed request
# must stay on the image origin, even if the digest is public.
digest = json.loads(Path("apps/web/src/lib/published-images.json").read_text())[0]
variant = f"/i/{digest}?format=webp&w=640"
for query in ("format=webp&w=640", "w=640&format=webp"):
    status, headers, _ = https(image, f"/i/{digest}?{query}")
    assert status == 302 and headers["location"] == f"https://media.folio.example/published/v1/{digest}-w640.webp"
for private in ({"Cookie": "a=b"}, {"Range": "bytes=0-1"}, {"Authorization": "Bearer fixture"}):
    assert https(image, variant, headers=private)[0] != 302
assert https(image, variant + "&signature=fixture")[0] != 302
status, headers, _ = https(image, "/pdf/folio-app.pdf", "HEAD")
assert status == 302 and headers["location"] == "https://media.folio.example/published/v1/pdf/folio-app.pdf"

# Read individual frames through the edge and production reader-api. The
# first frame must arrive during execution and the final frame after 20 seconds.
event_turn = "00000000-0000-4000-8000-000000000001"
event_session = "00000000-0000-4000-8000-000000000002"
event_route = f"/reader-auth/exploration/harbor-frequency/turns/{event_turn}/events?session={event_session}&after=1"
event_headers = {"Cookie": "folio_reader=" + "a" * 64, "Last-Event-ID": "3", "Accept-Encoding": "gzip"}
assert https(site, event_route)[0] == 401
assert https(site, event_route, "HEAD", headers=event_headers)[0] == 405
assert https(site, event_route, "POST", headers=event_headers)[0] == 405
wrong_session = event_route.replace(event_session, "00000000-0000-4000-8000-000000000003")
status, headers, body = https(site, wrong_session, headers=event_headers)
assert status == 404 and headers["content-type"] == "application/json", (status, headers)
assert json.loads(body)["code"] == "fixture_not_found"

with closing(LocalTLS(site, https_port, context=context)) as conn:
    conn.connect()
    conn.sock.settimeout(30)
    start = time.monotonic()
    conn.request("GET", event_route, headers=event_headers)
    with conn.getresponse() as response:
        assert response.status == 200, response.status
        assert response.getheader("Content-Type") == "text/event-stream; charset=utf-8"
        assert response.getheader("X-Accel-Buffering") == "no"
        assert response.getheader("Content-Encoding") is None
        assert response.readline() == b"event: delta\n"
        assert time.monotonic() - start < 10, "stream buffered the first frame"
        assert response.readline().startswith(b"data: ")
        assert response.readline() == b"\n"
        assert response.readline() == b"id: 4\n"
        assert response.readline() == b"event: media\n"
        assert response.readline().startswith(b"data: ")
        assert response.readline() == b"\n"
        assert response.readline() == b"id: 5\n"
        assert time.monotonic() - start > 20, "terminal frame failed to exercise the timeout"
        assert response.readline() == b"event: done\n"
        assert response.read().endswith(b"\n\n")


# Anonymous weekly data can cross the edge. Unpublished role notes have no gateway route.
assert https(site, "/api/v1/knowledge/weekly-updates?region=cn")[0] == 200
assert https(site, "/api/v1/knowledge/latest-updates?region=cn")[0] == 200
status, _, body = https(site, "/ios-data/v1/latest-updates")
assert status == 200 and json.loads(body) == {"items": []}
assert https(site, "/api/v1/knowledge/worlds/harbor-frequency/episodes/episode-1/roleplay")[0] == 404
progress = {
    "/weekly-follows": {"works": ["harbor-frequency"]},
    "/roleplay/harbor-frequency/episode-1/guess": {"guess": {"revision": 1, "predictionIndex": 0}, "closed": False},
    "/roleplay/harbor-frequency/episode-1/reveal": {"items": []},
}
progress_headers = {
    "Cookie": "folio_reader=" + "a" * 64,
    "X-Reader-ID": event_session,
    "Content-Type": "application/json",
    "Origin": "https://" + site,
}
for private, expected in progress.items():
    via_gateway = "/reader-auth" + private
    assert https(site, via_gateway)[0] == 401
    assert https(site, "/api/v1/reader" + private, headers=progress_headers)[0] == 404
    status, headers, body = https(site, via_gateway, headers=progress_headers)
    assert status == 200 and headers["cache-control"] == "private, no-store" and json.loads(body) == expected
for private, payload, expected in (
    ("/weekly-follows", {"work": "harbor-frequency", "following": True}, progress["/weekly-follows"]),
    ("/roleplay/harbor-frequency/episode-1/guess", {"revision": 1, "predictionIndex": 0}, {"guess": {"revision": 1, "predictionIndex": 0}}),
):
    status, headers, body = https(site, "/reader-auth" + private, "POST", json.dumps(payload), progress_headers)
    assert status == 200 and headers["cache-control"] == "private, no-store" and json.loads(body) == expected

# A private digest is unresolvable even when its UUID has a signed URL.
status, _, body = admin("/v1/assets/upload?name=scene.png", "POST", sample, "image/png")
assert status == 201, (status, body)
asset = json.loads(body)["id"]
status, _, body = admin(f"/v1/assets/{asset}/sign?format=webp&w=6", "GET")
assert status == 200, (status, body)
signed = json.loads(body)["url"]
assert https(image, path)[0] == 404
for _ in range(2):
    status, headers, body = https(image, signed)
    assert (status, headers.get("x-cache"), headers["cache-control"], headers["content-type"]) == (
        200, "BYPASS", "private, no-store", "image/webp"
    ), headers

assert admin(f"/v1/assets/{asset}/publish", "POST", b'{"reference":"smoke-test"}')[0] == 200
# A cold conditional request must not populate the anonymous cache with a bodyless 304.
assert https(image, path, headers={"If-None-Match": f'"{sha}"'})[0] == 304
status, headers, body = https(image, path, headers={"Origin": "https://" + site})
assert (status, body, headers["x-cache"], headers["content-type"]) == (200, sample, "MISS", "image/png"), headers
assert headers["access-control-allow-origin"] == "https://" + site and "access-control-allow-credentials" not in headers
assert headers["cross-origin-resource-policy"] == "cross-origin"
assert headers["cache-control"] == "public, max-age=31536000, immutable"
assert https(image, path)[1]["x-cache"] == "HIT"
assert https(image, path, "HEAD")[1]["etag"] == f'"{sha}"'
assert https(image, path, headers={"If-None-Match": f'"{sha}"'})[0] == 304
status, headers, body = https(image, path, headers={"Range": "bytes=1-5", "If-Range": f'"{sha}"'})
assert (status, headers["x-cache"], body) == (206, "BYPASS", sample[1:6]), headers
assert headers["content-range"] == f"bytes 1-5/{len(sample)}"
assert https(image, path, headers={"Authorization": "Bearer avoids shared cache"})[1]["x-cache"] == "BYPASS"
assert https(image, path, headers={"Cookie": "session=123"})[1]["x-cache"] == "BYPASS"
for fmt in ("webp", "avif"):
    variant = path + f"?w=6&h=4&fit=cover&crop=0,0,12,8&format={fmt}&q=70"
    status, headers, _ = https(image, variant)
    assert (status, headers.get("x-cache"), headers["content-type"]) == (200, "MISS", f"image/{fmt}"), headers
    assert headers["cache-control"] == "public, max-age=86400"
    assert https(image, variant)[1]["x-cache"] == "HIT"
assert https(image, path + "?sig=invalid&exp=1")[0] == 404
assert https(image, path, "POST")[0] == 405
assert https(image, "/v1/assets")[0] == 404
assert https(image, "/readyz")[0] == 200

status, headers, html = https(site, "/work/harbor-frequency/chapter/episode-1")
assert status == 200 and b'id="app"' in html
assert headers["cache-control"] == "no-cache, must-revalidate"
assert headers["strict-transport-security"] and headers["x-content-type-options"] == "nosniff"
assert "剧情问答".encode() in html and "测试章节正文".encode() not in html and b'application/ld+json' in html
assert b'<link data-landing rel="canonical" href="https://www.folio.example/work/harbor-frequency/chapter/episode-1">' in html
assert b'<!--#' not in html
status, headers, home = https(site, "/")
assert (status, headers["x-folio-home-cache"], headers["cache-control"]) == (
    200, "MISS", "no-cache, must-revalidate"
), headers
payload = re.search(rb'<script data-landing id="folio-home-data" type="application/json">(.+?)</script>', home)[1]
assert "featured" in json.loads(payload)
assert b'<!--#' not in home
assert https(site, "/")[1]["x-folio-home-cache"] == "HIT"
assert https(site, "/?utm_source=test")[1]["x-folio-home-cache"] == "BYPASS"
assert https(site, "/", "POST")[0] == 405
assert https(site, "/work/harbor-frequency/chapter/episode-1?utm_source=test")[0] == 200
assert https(site, "/work/absent")[0] == 404
assert https(site, "/login")[1]["x-robots-tag"] == "noindex"
sitemap = https(site, "/sitemap.xml")[2]
assert b'/work/harbor-frequency/chapter/episode-1</loc><lastmod>2026-10-20T01:25:00.000Z</lastmod>' in sitemap
assert b'<lastmod>' not in sitemap.split(b'/work/harbor-frequency/chapter/episode-1')[0]
assert https(site, "/folio-assets.html")[0] == 404
javascript = re.search(rb'src="(/assets/[^"]+\.js)"', html)[1].decode()
status, headers, _ = https(site, javascript, headers={"Accept-Encoding": "gzip"})
assert status == 200 and headers["content-encoding"] == "gzip"
assert headers["cache-control"] == "public, max-age=31536000, immutable"
for route in ("/workbench", "/editor-api/account", "/api/v1/knowledge/scope-acceptances",
              "/assets/missing.js", "/art/bebop/asteroid-blues.webp", path, "/.env"):
    assert https(site, route)[0] == 404, route
for route in ("/healthz", "/readyz", "/api/v1/knowledge/discovery", "/api/v1/knowledge/works"):
    assert https(site, route)[0] == 200, route
assert https(site, "/api/v1/knowledge/discovery", "POST")[0] == 405
assert https(site, "/reader-auth/state")[2] == b"null"
status, headers, _ = https(site, "/reader-auth/wechat/start", "POST", b"{}", {
    "Content-Type": "application/json", "Origin": "https://" + site,
})
assert status == 200 and "HttpOnly" in headers["set-cookie"] and "Secure" in headers["set-cookie"], (status, headers)
status, _, body = https(site, "/ios-data/v1/discovery")
assert status == 200 and json.loads(body)["items"][0]["image"].startswith("https://" + image + "/i/")
assert https(site, "/api/billing/alipay/notify", "POST", b"out_trade_no=reader-order&test=%2B+%26", {
    "Content-Type": "application/x-www-form-urlencoded",
})[2] == b"success"
assert https(site, "/api/billing/alipay/notify")[0] == 405
assert https(site, "/api/billing/alipay/notify", "POST", b"x" * (1024 * 1024 + 1))[0] == 413
assert https(site, "/", headers={"Host": "unknown.example"})[0] == 404
assert https(image, path, headers={"Origin": "https://unknown.example"})[1]["access-control-allow-origin"] == "https://" + site
encoded_signature = signed.replace("&sig=", "&%73ig=")
assert https(image, encoded_signature)[1]["x-cache"] == "BYPASS"
status, headers, _ = fetch(http.client.HTTPConnection("localhost", http_port, timeout=10), "/work/harbor-frequency/chapter/episode-1",
                           headers={"Host": site})
assert status == 308 and headers["location"] == "https://" + site + "/work/harbor-frequency/chapter/episode-1"
try:
    https("unknown.example", "/")
except ssl.SSLError:
    pass
else:
    raise AssertionError("Unknown TLS hostname accepted")
print("PASS TLS, redirects, SPA fallback, static cache and gzip, Gin, iOS, OAuth and payment")
print("PASS origin image proxy, public cache, CORS, private bypass, Range, ETag, WebP and AVIF")
