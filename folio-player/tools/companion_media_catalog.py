#!/usr/bin/env python3
"""Audit published companion artwork and optionally import it into local PostgreSQL."""

import argparse
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import subprocess
from urllib.parse import parse_qs, unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]


def local_database():
    dsn = os.environ.get("DATABASE_URL", "")
    url = urlsplit(dsn)
    if url.scheme not in ("postgres", "postgresql") or not url.hostname:
        raise SystemExit("DATABASE_URL must be a local PostgreSQL URL")
    try:
        loopback = ipaddress.ip_address(url.hostname).is_loopback
    except ValueError:
        loopback = url.hostname == "localhost"
    if not loopback or set(parse_qs(url.query)) & {"host", "hostaddr", "service", "port", "options"}:
        raise SystemExit("DATABASE_URL must point to local PostgreSQL without host overrides")
    config = {key: value for key, value in os.environ.items() if not key.startswith("PG")}
    config.update(PGHOST=url.hostname, PGPORT=str(url.port or 5432), PGDATABASE=unquote(url.path[1:]),
                  PGUSER=unquote(url.username or ""), PGPASSWORD=unquote(url.password) if url.password is not None else os.environ.get("PGPASSWORD", ""))
    sslmode = parse_qs(url.query).get("sslmode", ["prefer"])[0]
    config["PGSSLMODE"] = sslmode
    return config


def original_portraits():
    manifest_path = ROOT / "apps/api/internal/testsupport/knowledge/worlddata/tidepost.json"
    manifest = json.loads(manifest_path.read_text())
    public_manifest = (ROOT / "apps/web/src/lib/images.generated.ts").read_text()
    rows = []
    for person in manifest["people"]:
        image = person.get("portrait", "")
        if not re.fullmatch(r"/art/[a-zA-Z0-9_-]+\.webp", image):
            continue
        path = ROOT / "apps/web/public" / image.lstrip("/")
        if not path.is_file():
            continue
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if json.dumps(image) + ": " + json.dumps(digest) not in public_manifest:
            continue
        rows.append({"slug": person["slug"], "image": image, "digest": digest})
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="register the verified published assets")
    args = parser.parse_args()
    database_env = local_database()
    params = json.dumps(original_portraits(), ensure_ascii=False)
    return subprocess.run([
        "psql", "-XqAt", "--no-password", "--set", "ON_ERROR_STOP=1", "--set", "local_originals=" + params,
        "--set", "apply=" + str(int(args.apply)), "--file", str(ROOT / "tools/companion_media_catalog.sql")
    ], cwd=ROOT, env=database_env).returncode


if __name__ == "__main__":
    raise SystemExit(main())
