"""Offline unit tests for run-once.py and evaluate.sh v2 defaults and staging env propagation."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest


TOOLS_DIR = Path(__file__).resolve().parent


def load_run_once():
    spec = importlib.util.spec_from_file_location("run_once", TOOLS_DIR / "run-once.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class RunOnceTests(unittest.TestCase):
    def setUp(self):
        self.mod = load_run_once()
        self.orig_env = os.environ.copy()

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self.orig_env)

    def _setup_provider(
        self,
        tmpdir,
        *,
        provider,
        model,
        api_style,
        base_url="https://dashscope.example/v1",
        extra_provider_lines=(),
    ):
        creds = Path(tmpdir) / "creds"
        creds.mkdir(exist_ok=True)
        lines = [
            f'CONTENT_AI_PROVIDER="{provider}"',
            f'CONTENT_AI_MODEL="{model}"',
            f'CONTENT_AI_BASE_URL="{base_url}"',
            'TEST_API_KEY="dummy-secret-token"',
            'UNRELATED_DB_SECRET="never-forward-me"',
            *extra_provider_lines,
        ]
        (creds / "provider.env").write_text("\n".join(lines) + "\n")
        runs = Path(tmpdir) / "runs"
        runs.mkdir(exist_ok=True)
        os.environ.clear()
        os.environ.update({
            "CREDENTIALS_DIRECTORY": str(creds),
            "HARNESS_PROVIDER_KEY_NAME": "TEST_API_KEY",
            "HARNESS_EXPECTED_PROVIDER": provider,
            "HARNESS_RUNS_DIR": str(runs),
            "FOLIO_HARNESS_STAGING_BASE_URL": base_url,
            "FOLIO_HARNESS_STAGING_API_STYLE": api_style,
        })

    def test_suite_files_defaults_to_v2_and_allows_v1(self):
        self.assertEqual(
            self.mod.suite_files("role-dialogue"),
            ("propose-compose-role-dialogue-v2-manifest.json", "role-dialogue-v2.json"),
        )
        self.assertEqual(
            self.mod.suite_files("role-dialogue", "v1"),
            ("propose-compose-role-dialogue-manifest.json", "role-dialogue.json"),
        )
        self.assertEqual(
            self.mod.suite_files("story-qa"),
            ("propose-compose-story-qa-v2-manifest.json", "story-qa-v2.json"),
        )

    def test_qianwen_qwen38_flash_chat_completions_defaults(self):
        with tempfile.TemporaryDirectory() as tmp:
            self._setup_provider(
                tmp,
                provider="qianwen-token-plan",
                model="qwen3.8-flash",
                api_style="chat_completions",
            )
            env = self.mod.evaluator_env()
            self.assertEqual(env["FOLIO_HARNESS_STAGING_ENABLE_THINKING"], "false")
            self.assertEqual(env["FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS"], "75")
            self.assertEqual(env["FOLIO_HARNESS_ROLE_SUITE_VERSION"], "v2")

    def test_explicit_thinking_and_timeout_override_defaults(self):
        with tempfile.TemporaryDirectory() as tmp:
            self._setup_provider(
                tmp,
                provider="qianwen-token-plan",
                model="qwen3.8-flash",
                api_style="chat_completions",
            )
            os.environ["FOLIO_HARNESS_STAGING_ENABLE_THINKING"] = "auto"
            os.environ["FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS"] = "90"
            env = self.mod.evaluator_env()
            self.assertEqual(env["FOLIO_HARNESS_STAGING_ENABLE_THINKING"], "auto")
            self.assertEqual(env["FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS"], "90")

    def test_other_provider_not_affected_by_qianwen_defaults(self):
        with tempfile.TemporaryDirectory() as tmp:
            self._setup_provider(
                tmp,
                provider="openai-compatible",
                model="gpt-5-mini",
                api_style="chat_completions",
            )
            env = self.mod.evaluator_env()
            self.assertNotIn("FOLIO_HARNESS_STAGING_ENABLE_THINKING", env)
            self.assertNotIn("FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS", env)

            os.environ["FOLIO_HARNESS_STAGING_ENABLE_THINKING"] = "true"
            os.environ["FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS"] = "60"
            env = self.mod.evaluator_env()
            self.assertEqual(env["FOLIO_HARNESS_STAGING_ENABLE_THINKING"], "true")
            self.assertEqual(env["FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS"], "60")

    def test_qianwen_responses_or_other_model_not_affected(self):
        with tempfile.TemporaryDirectory() as tmp:
            self._setup_provider(
                tmp,
                provider="qianwen-token-plan",
                model="qwen3.8-flash",
                api_style="responses",
            )
            env = self.mod.evaluator_env()
            self.assertNotIn("FOLIO_HARNESS_STAGING_ENABLE_THINKING", env)
            self.assertNotIn("FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS", env)

            self._setup_provider(
                tmp,
                provider="qianwen-token-plan",
                model="qwen-plus",
                api_style="chat_completions",
            )
            env = self.mod.evaluator_env()
            self.assertNotIn("FOLIO_HARNESS_STAGING_ENABLE_THINKING", env)
            self.assertNotIn("FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS", env)

    def test_invalid_thinking_or_timeout_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            self._setup_provider(
                tmp,
                provider="qianwen-token-plan",
                model="qwen3.8-flash",
                api_style="chat_completions",
            )
            os.environ["FOLIO_HARNESS_STAGING_ENABLE_THINKING"] = "maybe"
            with self.assertRaises(SystemExit):
                self.mod.evaluator_env()

            os.environ.pop("FOLIO_HARNESS_STAGING_ENABLE_THINKING")
            os.environ["FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS"] = "0"
            with self.assertRaises(SystemExit):
                self.mod.evaluator_env()

    def test_provider_env_precedence_and_no_secret_forwarding(self):
        with tempfile.TemporaryDirectory() as tmp:
            self._setup_provider(
                tmp,
                provider="qianwen-token-plan",
                model="qwen3.8-flash",
                api_style="chat_completions",
                extra_provider_lines=(
                    'CONTENT_AI_ENABLE_THINKING="true"',
                    'CONTENT_AI_STREAM_TIMEOUT_SECONDS="60"',
                ),
            )
            env = self.mod.evaluator_env()
            self.assertEqual(env["FOLIO_HARNESS_STAGING_ENABLE_THINKING"], "true")
            self.assertEqual(env["FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS"], "60")
            self.assertNotIn("UNRELATED_DB_SECRET", env)
            self.assertNotIn("CONTENT_AI_ENABLE_THINKING", env)
            self.assertNotIn("CONTENT_AI_STREAM_TIMEOUT_SECONDS", env)

            # Explicit staging env overrides provider.env.
            os.environ["FOLIO_HARNESS_STAGING_ENABLE_THINKING"] = "false"
            os.environ["FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS"] = "95"
            env = self.mod.evaluator_env()
            self.assertEqual(env["FOLIO_HARNESS_STAGING_ENABLE_THINKING"], "false")
            self.assertEqual(env["FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS"], "95")

    def test_provider_env_timeout_range_enforced_5_to_120(self):
        for bad in ("4", "121", "abc"):
            with tempfile.TemporaryDirectory() as tmp:
                self._setup_provider(
                    tmp,
                    provider="qianwen-token-plan",
                    model="qwen3.8-flash",
                    api_style="chat_completions",
                    extra_provider_lines=(f'CONTENT_AI_STREAM_TIMEOUT_SECONDS="{bad}"',),
                )
                with self.assertRaises(SystemExit):
                    self.mod.evaluator_env()

        for good in ("5", "120"):
            with tempfile.TemporaryDirectory() as tmp:
                self._setup_provider(
                    tmp,
                    provider="qianwen-token-plan",
                    model="qwen3.8-flash",
                    api_style="chat_completions",
                    extra_provider_lines=(f'CONTENT_AI_STREAM_TIMEOUT_SECONDS="{good}"',),
                )
                env = self.mod.evaluator_env()
                self.assertEqual(env["FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS"], good)

    def test_other_provider_ignores_provider_env_thinking_and_timeout(self):
        with tempfile.TemporaryDirectory() as tmp:
            self._setup_provider(
                tmp,
                provider="openai-compatible",
                model="gpt-5-mini",
                api_style="chat_completions",
                extra_provider_lines=(
                    'CONTENT_AI_ENABLE_THINKING="false"',
                    'CONTENT_AI_STREAM_TIMEOUT_SECONDS="75"',
                ),
            )
            env = self.mod.evaluator_env()
            self.assertNotIn("FOLIO_HARNESS_STAGING_ENABLE_THINKING", env)
            self.assertNotIn("FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS", env)
            self.assertNotIn("UNRELATED_DB_SECRET", env)

    def test_evaluate_sh_syntax_is_valid(self):
        proc = subprocess.run(
            ["/bin/bash", "-n", str(TOOLS_DIR / "evaluate.sh")],
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)

    def test_evolution_rounds_env_forwarding_and_v1_force_zero(self):
        with tempfile.TemporaryDirectory() as tmp:
            self._setup_provider(
                tmp,
                provider="openai-compatible",
                model="gpt-5-mini",
                api_style="chat_completions",
            )
            # Unset -> omitted for v2 and story-qa so evaluate.sh applies default 3.
            env = self.mod.evaluator_env(role_suite="v2", family="role-dialogue")
            self.assertNotIn("FOLIO_HARNESS_EVOLUTION_ROUNDS", env)

            # Explicit valid values 0..3 forwarded for v2 and story-qa.
            for val in ("0", "1", "2", "3"):
                os.environ["FOLIO_HARNESS_EVOLUTION_ROUNDS"] = val
                env_v2 = self.mod.evaluator_env(role_suite="v2", family="role-dialogue")
                self.assertEqual(env_v2["FOLIO_HARNESS_EVOLUTION_ROUNDS"], val)
                env_story = self.mod.evaluator_env(role_suite="v2", family="story-qa")
                self.assertEqual(env_story["FOLIO_HARNESS_EVOLUTION_ROUNDS"], val)

            # v1 forces 0 even when runner.env globally sets a valid 1..3.
            os.environ["FOLIO_HARNESS_EVOLUTION_ROUNDS"] = "3"
            env_v1 = self.mod.evaluator_env(role_suite="v1", family="role-dialogue")
            self.assertEqual(env_v1["FOLIO_HARNESS_EVOLUTION_ROUNDS"], "0")
            env_v1_no_family = self.mod.evaluator_env(role_suite="v1")
            self.assertEqual(env_v1_no_family["FOLIO_HARNESS_EVOLUTION_ROUNDS"], "0")

            # story-qa is NOT forced to 0 even if role_suite env defaulted to v1.
            env_story_with_v1 = self.mod.evaluator_env(role_suite="v1", family="story-qa")
            self.assertEqual(env_story_with_v1["FOLIO_HARNESS_EVOLUTION_ROUNDS"], "3")

    def test_invalid_or_dangerous_evolution_rounds_fails_closed(self):
        bad_values = (
            "-1",
            "4",
            "03",
            "+1",
            "abc",
            "3; rm -rf /",
            "3\n0",
            "3\r",
            "$(id)",
            "²",
        )
        for bad in bad_values:
            with tempfile.TemporaryDirectory() as tmp:
                self._setup_provider(
                    tmp,
                    provider="openai-compatible",
                    model="gpt-5-mini",
                    api_style="chat_completions",
                )
                os.environ["FOLIO_HARNESS_EVOLUTION_ROUNDS"] = bad
                with self.assertRaises(SystemExit, msg=f"expected failure for {bad!r}"):
                    self.mod.evaluator_env(role_suite="v2", family="role-dialogue")
                # Even on v1, invalid/dangerous env must still fail closed.
                with self.assertRaises(SystemExit, msg=f"expected v1 failure for {bad!r}"):
                    self.mod.evaluator_env(role_suite="v1", family="role-dialogue")


def _write_executable(path: Path, content: str):
    path.write_text(content)
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def _make_stub_artifact(
    *,
    run_id: str,
    sha: str,
    quality_status: str = "PASS",
    staging_status: str = "PASS",
    with_evolution: bool = True,
    max_rounds: int = 3,
    stop_reason: str = "passed",
    evolution_passed=True,
    include_evolution_passed: bool = True,
    final_candidate_id: str = "cand-final-r2",
):
    checks = {
        "selected": True,
        "candidateEvaluated": True,
        "holdoutEvaluated": True,
    }
    if include_evolution_passed:
        checks["evolutionPassed"] = evolution_passed
    trace_summary = {
        "traceSchemaVersion": "folio-trace/v1",
        "totalTraces": 24,
        "errorTraces": 0,
        "holdoutTraces": 8,
    }
    if with_evolution:
        trace_summary["evolution"] = {
            "maxRounds": max_rounds,
            "stopReason": stop_reason,
            "rounds": [
                {
                    "round": 1,
                    "candidateId": "cand-seed-r1",
                    "focus": "seed",
                    "delta": {"empathy": 0.0},
                    "blockers": ["empathy"],
                },
                {
                    "round": 2,
                    "candidateId": final_candidate_id,
                    "parentCandidateId": "cand-seed-r1",
                    "focus": "empathy",
                    "delta": {"empathy": 0.08},
                },
            ],
        }
    return {
        "schemaVersion": "folio-harness-artifact/v1",
        "runId": run_id,
        "selectedCandidateId": final_candidate_id,
        "candidateConfig": {
            "promptVersion": "v2",
            "strategy": "evolved-final",
            "parameters": {"empathy_focus": "validate-emotion-first"},
        },
        "qualityGate": {
            "status": quality_status,
            "checks": checks,
        },
        "stagingStatus": staging_status,
        "baselineSummary": {"holdoutTotal": 4},
        "candidateSummary": {"holdoutTotal": 4, "holdoutErrors": 0},
        "traceSummary": trace_summary,
        "artifactSha256": sha,
    }


class StubbedRunnerIntegrationTests(unittest.TestCase):
    def _setup_workspace(self, tmp: Path, artifact_template: dict):
        work = tmp / "harness"
        work.mkdir()
        (work / "control").mkdir()
        runs = tmp / "runs"
        runs.mkdir()
        creds = tmp / "creds"
        creds.mkdir()

        shutil.copy2(TOOLS_DIR / "evaluate.sh", work / "evaluate.sh")
        shutil.copy2(TOOLS_DIR / "run-once.py", work / "run-once.py")
        for name in (
            "propose-compose-role-dialogue-v2-manifest.json",
            "role-dialogue-v2.json",
            "propose-compose-role-dialogue-manifest.json",
            "role-dialogue.json",
            "propose-compose-story-qa-v2-manifest.json",
            "story-qa-v2.json",
        ):
            (work / name).write_text("{}\n")

        (creds / "provider.env").write_text(
            'CONTENT_AI_PROVIDER="openai-compatible"\n'
            'CONTENT_AI_MODEL="gpt-5-mini"\n'
            'CONTENT_AI_BASE_URL="https://gateway.example/v1"\n'
            'TEST_API_KEY="dummy-secret-token"\n'
        )

        # Stub propose_compose: emits seed candidate config (round 1 only).
        _write_executable(
            work / "propose_compose",
            "#!/bin/bash\n"
            'printf \'{"generate":{"selected":{"config":{"promptVersion":"v2","strategy":"seed-r1","parameters":{"tone":"seed-only"}}}}}\\n\'\n',
        )

        # Stub staging_eval: logs CLI args and writes the configured artifact JSON.
        template_path = tmp / "artifact_template.json"
        template_path.write_text(json.dumps(artifact_template))
        eval_log = tmp / "staging_eval_args.txt"
        _write_executable(
            work / "staging_eval",
            "#!/bin/bash\n"
            "set -euo pipefail\n"
            f'printf "%s\\n" "$@" > "{eval_log}"\n'
            'out=""\n'
            'run_id=""\n'
            'while [[ $# -gt 0 ]]; do\n'
            '  case "$1" in\n'
            '    -out) out="$2"; shift 2 ;;\n'
            '    -run-id) run_id="$2"; shift 2 ;;\n'
            '    *) shift ;;\n'
            '  esac\n'
            'done\n'
            f'jq --arg id "$run_id" \'.runId = $id\' "{template_path}" > "$out"\n',
        )

        # Stub render: verifies stdin is the final artifact (NOT .candidate) and records invocation.
        render_log = tmp / "render_called.txt"
        _write_executable(
            work / "render",
            "#!/bin/bash\n"
            "set -euo pipefail\n"
            f'cat > "{render_log}"\n'
            'printf "rendered-final-suffix"\n',
        )

        # Stub control/harness-sync.sh: records synced run_id.
        sync_log = tmp / "synced_run_id.txt"
        _write_executable(
            work / "control" / "harness-sync.sh",
            "#!/bin/bash\n"
            "set -euo pipefail\n"
            f'printf "%s" "$1" > "{sync_log}"\n',
        )

        base_env = {
            "PATH": "/usr/bin:/bin",
            "CREDENTIALS_DIRECTORY": str(creds),
            "HARNESS_PROVIDER_KEY_NAME": "TEST_API_KEY",
            "HARNESS_EXPECTED_PROVIDER": "openai-compatible",
            "HARNESS_RUNS_DIR": str(runs),
            "FOLIO_HARNESS_STAGING_BASE_URL": "https://gateway.example/v1",
            "FOLIO_HARNESS_STAGING_API_STYLE": "chat_completions",
        }
        return work, runs, base_env, eval_log, render_log, sync_log

    def test_role_v2_default_3_rounds_renders_final_cleans_seed_and_syncs(self):
        sha = "a" * 64
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            artifact = _make_stub_artifact(run_id="placeholder", sha=sha, max_rounds=3)
            work, runs, env, eval_log, render_log, sync_log = self._setup_workspace(tmp, artifact)

            proc = subprocess.run(
                [sys.executable, str(work / "run-once.py"), "role-dialogue"],
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            args = eval_log.read_text().splitlines()
            idx = args.index("-evolution-rounds")
            self.assertEqual(args[idx + 1], "3")

            run_id = sync_log.read_text().strip()
            self.assertTrue(run_id.startswith("srun-role-dialogue-"))
            # Seed .candidate temp file must be cleaned up; final artifact JSON remains.
            self.assertFalse((runs / f"{run_id}.candidate").exists())
            final_artifact = json.loads((runs / f"{run_id}.json").read_text())
            self.assertEqual(final_artifact["candidateConfig"]["strategy"], "evolved-final")
            # Render was invoked on final artifact and wrote .suffix.
            self.assertTrue(render_log.exists())
            self.assertEqual((runs / f"{sha}.suffix").read_text(), "rendered-final-suffix")

    def test_story_qa_default_3_rounds_passes_3(self):
        sha = "b" * 64
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            artifact = _make_stub_artifact(run_id="placeholder", sha=sha, max_rounds=3)
            work, runs, env, eval_log, render_log, sync_log = self._setup_workspace(tmp, artifact)

            proc = subprocess.run(
                [sys.executable, str(work / "run-once.py"), "story-qa"],
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            args = eval_log.read_text().splitlines()
            self.assertEqual(Path(args[args.index("-manifest") + 1]).name, "propose-compose-story-qa-v2-manifest.json")
            self.assertEqual(Path(args[args.index("-fixtures") + 1]).name, "story-qa-v2.json")
            self.assertEqual(args[args.index("-evolution-rounds") + 1], "3")
            self.assertTrue((runs / f"{sha}.suffix").exists())
            self.assertTrue(sync_log.read_text().startswith("srun-story-qa-"))

    def test_role_v1_forces_0_even_when_global_env_is_3(self):
        sha = "c" * 64
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            artifact = _make_stub_artifact(
                run_id="placeholder",
                sha=sha,
                with_evolution=False,
                include_evolution_passed=False,
            )
            work, runs, env, eval_log, render_log, sync_log = self._setup_workspace(tmp, artifact)
            env["FOLIO_HARNESS_EVOLUTION_ROUNDS"] = "3"

            proc = subprocess.run(
                [sys.executable, str(work / "run-once.py"), "role-dialogue", "--role-suite", "v1"],
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            args = eval_log.read_text().splitlines()
            self.assertEqual(args[args.index("-evolution-rounds") + 1], "0")
            self.assertTrue((runs / f"{sha}.suffix").exists())
            self.assertTrue(sync_log.exists())

    def test_failed_evolution_not_rendered_but_always_synced(self):
        sha = "d" * 64
        for stop_reason in ("budget", "duplicate", "technical", "validation", "plateau"):
            with tempfile.TemporaryDirectory() as tmpdir:
                tmp = Path(tmpdir)
                artifact = _make_stub_artifact(
                    run_id="placeholder",
                    sha=sha,
                    quality_status="FAIL",
                    staging_status="FAIL",
                    with_evolution=True,
                    max_rounds=3,
                    stop_reason=stop_reason,
                    evolution_passed=False,
                )
                work, runs, env, eval_log, render_log, sync_log = self._setup_workspace(tmp, artifact)

                proc = subprocess.run(
                    [sys.executable, str(work / "run-once.py"), "role-dialogue"],
                    env=env,
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(proc.returncode, 0, f"{stop_reason}: {proc.stderr}")
                self.assertFalse(render_log.exists(), f"{stop_reason} must not render")
                self.assertFalse((runs / f"{sha}.suffix").exists(), f"{stop_reason} must not write .suffix")
                self.assertTrue(sync_log.exists(), f"{stop_reason} must still sync failed artifact")
                run_id = sync_log.read_text().strip()
                self.assertTrue((runs / f"{run_id}.json").exists())
                self.assertFalse((runs / f"{run_id}.candidate").exists())

    def test_evolution_contract_mismatch_exits_nonzero_and_blocks_sync(self):
        sha = "e" * 64
        mismatch_cases = [
            (
                "rounds_gt_0_missing_evolution",
                "3",
                _make_stub_artifact(run_id="x", sha=sha, with_evolution=False, include_evolution_passed=True),
            ),
            (
                "rounds_gt_0_max_rounds_mismatch",
                "3",
                _make_stub_artifact(run_id="x", sha=sha, with_evolution=True, max_rounds=2),
            ),
            (
                "rounds_gt_0_missing_evolution_passed",
                "3",
                _make_stub_artifact(run_id="x", sha=sha, with_evolution=True, max_rounds=3, include_evolution_passed=False),
            ),
            (
                "rounds_0_unexpected_evolution",
                "0",
                _make_stub_artifact(run_id="x", sha=sha, with_evolution=True, max_rounds=1, include_evolution_passed=False),
            ),
            (
                "rounds_0_unexpected_evolution_passed_false",
                "0",
                _make_stub_artifact(
                    run_id="x",
                    sha=sha,
                    with_evolution=False,
                    include_evolution_passed=True,
                    evolution_passed=False,
                ),
            ),
            (
                "rounds_0_unexpected_evolution_passed_true",
                "0",
                _make_stub_artifact(
                    run_id="x",
                    sha=sha,
                    with_evolution=False,
                    include_evolution_passed=True,
                    evolution_passed=True,
                ),
            ),
        ]
        for name, rounds_env, artifact in mismatch_cases:
            with tempfile.TemporaryDirectory() as tmpdir:
                tmp = Path(tmpdir)
                work, runs, env, eval_log, render_log, sync_log = self._setup_workspace(tmp, artifact)
                env["FOLIO_HARNESS_EVOLUTION_ROUNDS"] = rounds_env

                proc = subprocess.run(
                    [sys.executable, str(work / "run-once.py"), "role-dialogue"],
                    env=env,
                    capture_output=True,
                    text=True,
                )
                self.assertNotEqual(proc.returncode, 0, f"{name} must exit non-zero")
                self.assertFalse(sync_log.exists(), f"{name} must not sync")
                self.assertFalse(render_log.exists(), f"{name} must not render")
                self.assertEqual(list(runs.glob("*.json")), [], f"{name} must not leave finalized artifact")
                self.assertEqual(list(runs.glob("*.suffix")), [], f"{name} must not leave .suffix")

    def test_evaluate_sh_rejects_dangerous_inputs_directly(self):
        sha = "f" * 64
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            artifact = _make_stub_artifact(run_id="x", sha=sha)
            work, runs, _, eval_log, render_log, _ = self._setup_workspace(tmp, artifact)

            for bad_rounds in ("-1", "4", "3; echo pwned", "3\n0", "$(id)"):
                proc = subprocess.run(
                    ["/bin/bash", str(work / "evaluate.sh"), "role-dialogue"],
                    env={
                        "PATH": "/usr/bin:/bin",
                        "HARNESS_RUNS_DIR": str(runs),
                        "FOLIO_HARNESS_STAGING_MODEL": "gpt-5-mini",
                        "FOLIO_HARNESS_EVOLUTION_ROUNDS": bad_rounds,
                    },
                    capture_output=True,
                    text=True,
                )
                self.assertNotEqual(proc.returncode, 0, f"bad rounds {bad_rounds!r} must fail")
                self.assertFalse(eval_log.exists(), f"staging_eval must not run for {bad_rounds!r}")

            # Relative HARNESS_RUNS_DIR and bad family must fail closed.
            proc_rel = subprocess.run(
                ["/bin/bash", str(work / "evaluate.sh"), "role-dialogue"],
                env={
                    "PATH": "/usr/bin:/bin",
                    "HARNESS_RUNS_DIR": "relative/runs",
                    "FOLIO_HARNESS_STAGING_MODEL": "gpt-5-mini",
                },
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(proc_rel.returncode, 0)

            proc_family = subprocess.run(
                ["/bin/bash", str(work / "evaluate.sh"), "../etc"],
                env={
                    "PATH": "/usr/bin:/bin",
                    "HARNESS_RUNS_DIR": str(runs),
                    "FOLIO_HARNESS_STAGING_MODEL": "gpt-5-mini",
                },
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(proc_family.returncode, 0)


if __name__ == "__main__":
    unittest.main()
