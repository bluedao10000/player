"""Host entrypoint. Keep provider secrets out of both Ops and the unit journal."""
import argparse
import os
from pathlib import Path
import re
import subprocess


def evaluator_env():
    key_name = os.environ["HARNESS_PROVIDER_KEY_NAME"]
    keys = {key_name, "CONTENT_AI_MODEL", "CONTENT_AI_PROVIDER", "CONTENT_AI_BASE_URL"}
    source = Path(os.environ["CREDENTIALS_DIRECTORY"]) / "provider.env"
    fields = {}
    for line in source.read_text().splitlines():
        key, _, value = line.partition("=")
        if key in keys:
            fields[key] = value.strip().strip('"').strip("'")
    base = os.environ["FOLIO_HARNESS_STAGING_BASE_URL"].rstrip("/")
    model = fields.get("CONTENT_AI_MODEL")
    if (not model or not fields.get(key_name)
            or fields.get("CONTENT_AI_PROVIDER") != os.environ["HARNESS_EXPECTED_PROVIDER"]
            or not base.startswith("https://")
            or (fields.get("CONTENT_AI_BASE_URL") or base).rstrip("/") != base):
        raise SystemExit("Provider configuration mismatch. Check the runner binding.")
    return {
        "PATH": "/usr/bin:/bin",
        "HARNESS_RUNS_DIR": os.environ["HARNESS_RUNS_DIR"],
        "FOLIO_HARNESS_STAGING_MODEL": model,
        "FOLIO_HARNESS_STAGING_BASE_URL": base,
        "FOLIO_HARNESS_STAGING_API_STYLE": os.environ["FOLIO_HARNESS_STAGING_API_STYLE"],
        "FOLIO_HARNESS_STAGING_API_KEY": fields[key_name],
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("family", choices=("story-qa", "role-dialogue"))
    parser.add_argument("--check", action="store_true", help="verify deployment without model calls or DB writes")
    args = parser.parse_args()
    root = Path(__file__).resolve().parent
    env = evaluator_env()
    for name in ("propose_compose", "render", "staging_eval", "evaluate.sh",
                 "control/harness-sync.sh", f"propose-compose-{args.family}-manifest.json",
                 f"{args.family}.json"):
        if not (root / name).is_file():
            raise SystemExit(f"Missing {name}")
    if args.check:
        print(args.family, "binding OK")
        return
    result = subprocess.run(["/bin/bash", root / "evaluate.sh", args.family],
                            env=env, text=True, capture_output=True)
    run_id = result.stdout.strip()
    if result.returncode or not re.fullmatch(r"srun-" + args.family + r"-[0-9]{14}-[a-f0-9]{8}", run_id):
        raise SystemExit(f"Staging runner failed (exit {result.returncode}). No promotion requested.")
    print("Syncing", run_id, flush=True)
    subprocess.run(["/bin/bash", root / "control/harness-sync.sh", run_id], check=True)


if __name__ == "__main__":
    main()
