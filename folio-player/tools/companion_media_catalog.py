#!/usr/bin/env python3
"""Audit published companion artwork and optionally import it into local PostgreSQL."""

import argparse
import ipaddress
import os
from pathlib import Path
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="register the verified published assets")
    args = parser.parse_args()
    database_env = local_database()
    return subprocess.run([
        "psql", "-XqAt", "--no-password", "--set", "ON_ERROR_STOP=1",
        "--set", "apply=" + str(int(args.apply)), "--file", str(ROOT / "tools/companion_media_catalog.sql")
    ], cwd=ROOT, env=database_env).returncode


if __name__ == "__main__":
    raise SystemExit(main())
