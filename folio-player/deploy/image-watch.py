"""Public, credential-free probes. A second consecutive failure raises a local alarm."""
import concurrent.futures
import json
from pathlib import Path
import re
import sys
import syslog
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request


def check(ok, message):
    if not ok:
        raise ValueError(message)


class PublicRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        check(newurl.startswith(media + "/published/v1/"), "unexpected redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def read(url, image=False):
    check(url.startswith((site + "/", img + "/i/", media + "/published/v1/")), "unapproved origin")
    request = Request(url, headers={"User-Agent": "FolioImageWatch/1.0"})
    with build_opener(PublicRedirect).open(request, timeout=20) as response:
        check(response.status == 200, "expected full HTTP 200")
        data = response.read(8_000_001)
        check(0 < len(data) <= 8_000_000, "empty or oversized body")
        if image:
            check(response.headers.get_content_type().startswith("image/"), "non-image response")
            check(data.startswith((b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n")) or
                  (data.startswith(b"RIFF") and data[8:12] == b"WEBP"), "bad image signature")
        return data


def probe():
    html = read(site + "/").decode()
    assets = set(re.findall(r'(/assets/[a-zA-Z0-9_.-]+\.js)', html))
    check(assets and len(assets) < 50, "no site bundle")
    with concurrent.futures.ThreadPoolExecutor(5) as workers:
        code = b"".join(workers.map(read, [site + path for path in assets])).decode()
    check(".folio.example" not in code and img in code and media in code, "bad bundle origins")
    api = site + "/ios-data/v1/works/apothecary-diaries-s3-2026"
    work = json.loads(read(api))
    chapter = json.loads(read(api + "/chapters/kusuriya-season-3-episode-57-stacking-problems"))
    cover = work["work"]["image"]
    portrait = next(p["image"] for p in work["characters"] if p.get("image"))
    art = chapter["chapter"]["image"]
    for value in (cover, portrait, art):
        check(value.startswith(img + "/i/"), "wrong native image host")
    path = urlsplit(cover).path
    check(re.fullmatch("/i/[0-9a-f]{64}", path), "invalid cover digest")
    checks = {"cover": cover, "portrait": portrait, "chapter": art, "original": img + path,
              "720px": img + path + "?format=webp&w=720",
              "R2": media + "/published/v1/" + path[3:] + "-w800.webp"}
    with concurrent.futures.ThreadPoolExecutor(4) as workers:
        results = {key: workers.submit(read, url, True) for key, url in checks.items()}
        for key, result in results.items():
            try:
                result.result()
            except Exception as error:
                raise ValueError(f"{key}: {error}") from error


if __name__ == "__main__":
    domain, filename = sys.argv[1:]
    site, img, media = ("https://" + prefix + "." + domain for prefix in ("www", "img", "media"))
    state = Path(filename)
    count = int(state.read_text()) if state.exists() else 0
    syslog.openlog("folio-image-watch")
    try:
        probe()
    except Exception as exc:
        count += 1
        state.write_text(str(count))
        message = f"image probe failure {count}: {exc}"
        syslog.syslog(syslog.LOG_ERR if count >= 2 else syslog.LOG_WARNING, message)
        sys.exit(message)
    if count:
        syslog.syslog(syslog.LOG_NOTICE, "images recovered")
    state.write_text("0")
    print("PASS site bundle, cover, portrait, chapter, original, 720px, R2")
