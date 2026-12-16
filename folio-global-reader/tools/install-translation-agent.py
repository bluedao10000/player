"""Install the checked-out translation tools into the configured macOS publisher."""
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys

os.umask(0o077)
config = Path(sys.argv[1]).resolve()
settings = json.loads(config.read_text())
root = Path(settings["root"]).resolve()
repo = Path(__file__).resolve().parent.parent
runtime = root / "runtime"
label = "com.folio.episode-translations"
plist = Path.home() / "Library" / "LaunchAgents" / (label + ".plist")
domain = f"gui/{os.getuid()}"
for path in (root / "node", root / "state.json", Path(settings["wrangler"]), Path(settings["wranglerConfig"])):
    if not path.is_file():
        raise SystemExit(f"Missing publisher dependency {path}")
if subprocess.run(["launchctl", "print", domain + "/" + label], capture_output=True).returncode == 0:
    raise SystemExit("Stop the idle translation agent before upgrading")
for name in (
    "tools/auto-translate.mjs", "tools/episode-translations.mjs", "tools/translation-source.mjs",
    "tools/translation-editorial.mjs", "tools/translations.mjs",
    "apps/web/src/features/translations/core.ts", "apps/web/src/features/translations/editorial.ts",
    "apps/web/src/features/i18n/registry.ts", "apps/web/src/features/post/editorial-source.ts",
):
    target = runtime / name
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(repo / name, target)
(runtime / "package.json").write_text('{"type":"module"}\n')
entry = runtime / "tools" / "auto-translate.mjs"
subprocess.run([root / "node", "--input-type=module", "-e", "await import('./tools/auto-translate.mjs')"],
               cwd=runtime, check=True)
plist.parent.mkdir(parents=True, exist_ok=True)
plist.write_bytes(plistlib.dumps(dict(
    Label=label, ProgramArguments=[str(root / "node"), str(entry), str(config)],
    WorkingDirectory=str(runtime), RunAtLoad=True, StartInterval=300,
    EnvironmentVariables=dict(HOME=str(Path.home()), PATH=f"{root}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"),
    StandardOutPath=str(root / "publisher.log"), StandardErrorPath=str(root / "errors.log"),
)))
subprocess.run(["plutil", "-lint", plist], check=True)
subprocess.run(["launchctl", "bootstrap", domain, plist], check=True)
