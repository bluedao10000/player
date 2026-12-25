"""Export the committed deployment sources with the operator's private site domain."""
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PRIVATE = ROOT / ".local"
EXAMPLE = "folio.example"


def prepare():
    domain = (PRIVATE / "site-domain").read_text().strip().lower()
    label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    if len(domain) > 253 or not re.fullmatch(rf"{label}(?:\.{label})+", domain):
        raise SystemExit("Expected a DNS domain in .local/site-domain")

    # A new directory keeps running builds and previous releases independent.
    release = Path(tempfile.mkdtemp(prefix="site-", dir=PRIVATE))
    try:
        with tempfile.TemporaryFile() as archive:
            subprocess.run(["git", "archive", "--format=tar", "HEAD"], cwd=ROOT,
                           stdout=archive, check=True)
            archive.seek(0)
            subprocess.run(["tar", "-xf", "-", "-C", str(release)], stdin=archive, check=True)

        isolated = tuple(release / p for p in (
            "apps/ops", "apps/web/sites/global", "apps/api/global", "apps/agent/compat/global",
            "packages/global-shared", "deploy/global",
        ))
        for folder in ("apps", "deploy", "packages"):
            for path in (release / folder).rglob("*"):
                if path.is_symlink() or not path.is_file() or path == release / "deploy/prepare-site.py":
                    continue
                if any(parent in path.parents for parent in isolated):
                    continue
                data = path.read_bytes()
                if b"\0" in data:
                    continue
                rendered = data.replace(EXAMPLE.encode(), domain.encode()).replace(
                    EXAMPLE.replace(".", r"\.").encode(), domain.replace(".", r"\.").encode())
                if rendered != data:
                    path.write_bytes(rendered)
    except BaseException:
        shutil.rmtree(release)
        raise
    return release


if __name__ == "__main__":
    os.umask(0o077)
    print(prepare())
