"""Offline unit tests for run-once.py and evaluate.sh v2 defaults and staging env propagation."""
import importlib.util
import os
from pathlib import Path
import subprocess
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
            ("propose-compose-story-qa-manifest.json", "story-qa.json"),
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


if __name__ == "__main__":
    unittest.main()
