"""Host entrypoint. Keep provider secrets out of both Ops and the unit journal."""
import argparse
import os
from pathlib import Path
import re
import subprocess


def suite_files(family, role_suite="v2"):
    if family == "role-dialogue":
        if role_suite == "v2":
            return (
                "propose-compose-role-dialogue-v2-manifest.json",
                "role-dialogue-v2.json",
            )
        if role_suite == "v1":
            return (
                "propose-compose-role-dialogue-manifest.json",
                "role-dialogue.json",
            )
        raise SystemExit(f"Unsupported role-dialogue suite version: {role_suite}")
    return (
        "propose-compose-story-qa-v2-manifest.json",
        "story-qa-v2.json",
    )


def evaluator_env(role_suite="v2", family=None):
    key_name = os.environ["HARNESS_PROVIDER_KEY_NAME"]
    keys = {
        key_name,
        "CONTENT_AI_MODEL",
        "CONTENT_AI_PROVIDER",
        "CONTENT_AI_BASE_URL",
        "CONTENT_AI_ENABLE_THINKING",
        "CONTENT_AI_STREAM_TIMEOUT_SECONDS",
    }
    source = Path(os.environ["CREDENTIALS_DIRECTORY"]) / "provider.env"
    fields = {}
    for line in source.read_text().splitlines():
        key, _, value = line.partition("=")
        if key in keys:
            fields[key] = value.strip().strip('"').strip("'")
    base = os.environ["FOLIO_HARNESS_STAGING_BASE_URL"].rstrip("/")
    model = fields.get("CONTENT_AI_MODEL")
    provider = fields.get("CONTENT_AI_PROVIDER")
    api_style = os.environ["FOLIO_HARNESS_STAGING_API_STYLE"].strip()
    if (not model or not fields.get(key_name)
            or provider != os.environ["HARNESS_EXPECTED_PROVIDER"]
            or not base.startswith("https://")
            or (fields.get("CONTENT_AI_BASE_URL") or base).rstrip("/") != base):
        raise SystemExit("Provider configuration mismatch. Check the runner binding.")
    env = {
        "PATH": "/usr/bin:/bin",
        "HARNESS_RUNS_DIR": os.environ["HARNESS_RUNS_DIR"],
        "FOLIO_HARNESS_STAGING_MODEL": model,
        "FOLIO_HARNESS_STAGING_BASE_URL": base,
        "FOLIO_HARNESS_STAGING_API_STYLE": api_style,
        "FOLIO_HARNESS_STAGING_API_KEY": fields[key_name],
        "FOLIO_HARNESS_ROLE_SUITE_VERSION": role_suite,
    }
    raw_thinking = os.environ.get("FOLIO_HARNESS_STAGING_ENABLE_THINKING", "").strip().lower()
    if raw_thinking:
        if raw_thinking not in ("true", "false", "auto"):
            raise SystemExit("Invalid FOLIO_HARNESS_STAGING_ENABLE_THINKING. Expected true, false, or auto.")
        env["FOLIO_HARNESS_STAGING_ENABLE_THINKING"] = raw_thinking

    raw_timeout = os.environ.get("FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS", "").strip()
    if raw_timeout:
        if not raw_timeout.isdigit() or int(raw_timeout) <= 0:
            raise SystemExit("Invalid FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS. Expected a positive integer.")
        env["FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS"] = str(int(raw_timeout))

    raw_evolution = os.environ.get("FOLIO_HARNESS_EVOLUTION_ROUNDS", "")
    if raw_evolution != "":
        cleaned_evolution = raw_evolution.strip(" \t")
        if cleaned_evolution != "":
            if not re.fullmatch(r"[0-3]", cleaned_evolution):
                raise SystemExit("Invalid FOLIO_HARNESS_EVOLUTION_ROUNDS. Expected integer in 0..3.")
            env["FOLIO_HARNESS_EVOLUTION_ROUNDS"] = cleaned_evolution
    if role_suite == "v1" and family != "story-qa":
        env["FOLIO_HARNESS_EVOLUTION_ROUNDS"] = "0"

    if (provider.strip().lower() == "qianwen-token-plan"
            and api_style.lower() == "chat_completions"):
        if "FOLIO_HARNESS_STAGING_ENABLE_THINKING" not in env:
            prov_thinking = fields.get("CONTENT_AI_ENABLE_THINKING", "").strip().lower()
            if prov_thinking:
                if prov_thinking not in ("true", "false", "auto"):
                    raise SystemExit("Invalid CONTENT_AI_ENABLE_THINKING in provider.env. Expected true, false, or auto.")
                env["FOLIO_HARNESS_STAGING_ENABLE_THINKING"] = prov_thinking
            elif model.strip().lower() == "qwen3.8-flash":
                env["FOLIO_HARNESS_STAGING_ENABLE_THINKING"] = "false"

        if "FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS" not in env:
            prov_timeout = fields.get("CONTENT_AI_STREAM_TIMEOUT_SECONDS", "").strip()
            if prov_timeout:
                if not prov_timeout.isdigit() or not (5 <= int(prov_timeout) <= 120):
                    raise SystemExit("Invalid CONTENT_AI_STREAM_TIMEOUT_SECONDS in provider.env. Expected integer in 5..120.")
                env["FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS"] = str(int(prov_timeout))
            elif model.strip().lower() == "qwen3.8-flash":
                env["FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS"] = "75"

    return env


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("family", choices=("story-qa", "role-dialogue"))
    parser.add_argument(
        "--role-suite",
        choices=("v2", "v1"),
        default=os.environ.get("FOLIO_HARNESS_ROLE_SUITE_VERSION", "v2"),
        help="role-dialogue fixture/manifest suite version (default: v2)",
    )
    parser.add_argument("--check", action="store_true", help="verify deployment without model calls or DB writes")
    args = parser.parse_args()
    root = Path(__file__).resolve().parent
    env = evaluator_env(role_suite=args.role_suite, family=args.family)
    manifest_name, fixtures_name = suite_files(args.family, args.role_suite)
    for name in ("propose_compose", "render", "staging_eval", "evaluate.sh",
                 "control/harness-sync.sh", manifest_name, fixtures_name):
        if not (root / name).is_file():
            raise SystemExit(f"Missing {name}")
    if args.check:
        if args.family == "role-dialogue":
            print(args.family, args.role_suite, "binding OK")
        else:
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
