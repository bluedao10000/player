"""Compare the Prod build settings and optional archive with Config/Version.xcconfig."""

import argparse
import json
from pathlib import Path
import plistlib
import re
import subprocess


ROOT = Path(__file__).resolve().parent
SCHEME = "AnimeApp-Prod"


def check_values(label, actual, expected):
    for key, value in expected.items():
        if actual.get(key) != value:
            raise SystemExit(f"{label}: {key} = {actual.get(key)!r}, expected {value!r}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, help="also verify the .xcarchive and its app")
    parser.add_argument("--after-build", type=int, help="require a build newer than this last upload")
    args = parser.parse_args()

    config = (ROOT / "Config/Version.xcconfig").read_text()
    values = dict(re.findall(r"^(\w+)\s*=\s*([\d.]+)[ \t]*$", config, re.MULTILINE))
    version = values.get("MARKETING_VERSION", "")
    build = values.get("CURRENT_PROJECT_VERSION", "")
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+){0,2}", version) or not re.fullmatch(r"[1-9][0-9]*", build):
        parser.exit(1, "Config/Version.xcconfig needs a numeric version and a positive integer build\n")
    if args.after_build is not None and int(build) <= args.after_build:
        parser.exit(1, f"Build {build} must exceed the last uploaded build {args.after_build}\n")

    settings = json.loads(subprocess.check_output([
        "xcodebuild", "-project", str(ROOT / "AnimeApp.xcodeproj"), "-scheme", SCHEME,
        "-destination", "generic/platform=iOS", "-showBuildSettings", "-json",
    ]))
    app = next(row["buildSettings"] for row in settings if row["target"] == "AnimeApp")
    bundle_id = "com.kmszz.starWiki"
    check_values(SCHEME, app, {
        "PRODUCT_BUNDLE_IDENTIFIER": bundle_id, "CONFIGURATION": "Prod",
        "MARKETING_VERSION": version, "CURRENT_PROJECT_VERSION": build,
    })
    print(f"{SCHEME}: {bundle_id} {version} ({build})")

    if args.archive is not None:
        metadata = plistlib.loads((args.archive / "Info.plist").read_bytes())
        check_values("Archive", metadata, {"SchemeName": SCHEME})
        identity = {"CFBundleIdentifier": bundle_id, "CFBundleShortVersionString": version, "CFBundleVersion": build}
        properties = metadata["ApplicationProperties"]
        check_values("Archive", properties, identity)
        info = args.archive / "Products" / properties["ApplicationPath"] / "Info.plist"
        check_values("Archived app", plistlib.loads(info.read_bytes()), identity)
        print(f"{args.archive}: archive and app both match")


if __name__ == "__main__":
    main()
