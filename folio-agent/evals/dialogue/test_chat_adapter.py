import copy
import http.server
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
import unittest

SCRIPT = Path(__file__).with_name("chat_adapter.py")
MODEL = "mock-pinned-2026-01-01"
PROMPT = "sentinel-private-prompt"
KEY = "sentinel-local-api-key"
READER = "中文 https://127.0.0.1/ignored"
RAW_USAGE = {"prompt_tokens": 32, "completion_tokens": 7, "total_tokens": 39}


def choice(delta, finish=None):
    return {"index": 0, "delta": delta, "finish_reason": finish}


def frame(choices, usage=None):
    return {
        "id": "mock-receipt", "model": MODEL, "object": "chat.completion.chunk",
        "system_fingerprint": "mock-fingerprint", "choices": choices, "usage": usage,
    }


def frames(text):
    return [
        frame([choice({"role": "assistant", "content": ""})]),
        frame([choice({"content": text[:3]})]),
        frame([choice({"content": text[3:]})]),
        frame([choice({}, "stop")]),
        frame([], dict(RAW_USAGE)),
    ]


def encode_events(items, done=True):
    wire = [b"\xef\xbb\xbf: heartbeat\r\n\r\n"]
    for frame in items:
        data = json.dumps(frame, ensure_ascii=False).encode()
        wire.append(b"data: " + data.replace(b', "model":', b',\r\ndata: "model":', 1) + b"\r\n\r\n")
    if done:
        wire.append(b"data: [DONE]\r\n\r\n")
    return b"".join(wire)


class ChatAdapterTests(unittest.TestCase):
    def setUp(self):
        self.requests = []
        self.status = 200
        self.content_type = "text/event-stream"
        self.wire = encode_events(frames("答复【1】\n"))
        self.delay = 0
        parent = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                data = self.rfile.read(int(self.headers["Content-Length"]))
                parent.requests.append((self.path, self.headers.get("Authorization"), json.loads(data)))
                if parent.delay:
                    time.sleep(parent.delay)
                self.send_response(parent.status)
                self.send_header("Content-Type", parent.content_type)
                self.send_header("Location", "/would-redirect")
                self.end_headers()
                try:
                    self.wfile.write(parent.wire)
                except (BrokenPipeError, ConnectionResetError):
                    pass

            def do_GET(self):
                parent.requests.append((self.path,))
                self.send_response(404)
                self.end_headers()

            def log_message(self, *_args):
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)
        self.endpoint = f"http://127.0.0.1:{self.server.server_port}/v1/chat/completions"
        self.env = {key: value for key, value in os.environ.items() if not key.startswith("FOLIO_EVAL_")}
        self.env.update({
            "FOLIO_EVAL_ENDPOINT": self.endpoint,
            "FOLIO_EVAL_MODEL": MODEL,
            "FOLIO_EVAL_TEMPERATURE": "0.1",
            "FOLIO_EVAL_MAX_COMPLETION_TOKENS": "19",
            "FOLIO_EVAL_API_KEY": KEY,
            "HTTP_PROXY": "http://127.0.0.1:1",
            "NO_PROXY": "",
        })

    def invoke(self, raw=None, **settings):
        env = self.env.copy()
        for key, value in settings.items():
            key = "FOLIO_EVAL_" + key
            if value is None:
                env.pop(key, None)
            else:
                env[key] = value
        if raw is None:
            raw = json.dumps({"system": PROMPT, "input": {"question": READER}}, ensure_ascii=False).encode() + b"\n"
        return subprocess.run(
            [sys.executable, "-B", str(SCRIPT)], input=raw, env=env, capture_output=True, timeout=5,
        )

    def assert_failure(self, process):
        self.assertEqual(process.returncode, 1)
        self.assertEqual(process.stdout, b"")
        self.assertIn(b"chat adapter:", process.stderr)
        self.assertNotIn(KEY.encode(), process.stderr)
        self.assertNotIn(PROMPT.encode(), process.stderr)
        self.assertNotIn(self.endpoint.encode(), process.stderr)
        self.assertNotIn(b"Traceback", process.stderr)

    def sample(self, raw=None, **settings):
        process = self.invoke(raw, **settings)
        self.assertEqual(process.returncode, 0, process.stderr)
        self.assertEqual(process.stderr, b"")
        return json.loads(process.stdout)

    def test_combines_deltas_and_sends_only_fixed_settings(self):
        receipt = self.sample(SEED="42", EXPECTED_FINGERPRINT="mock-fingerprint")
        self.assertEqual(receipt["id"], "mock-receipt")
        self.assertEqual(receipt["model"], MODEL)
        self.assertEqual(receipt["text"], "答复【1】\n")
        self.assertEqual((receipt["input_tokens"], receipt["output_tokens"]), (32, 7))
        self.assertIs(type(receipt["ttft_ms"]), int)
        self.assertGreaterEqual(receipt["ttft_ms"], 0)
        self.assertRegex(receipt["settings_sha256"], r"^[a-f0-9]{64}$")
        self.assertEqual(len(self.requests), 1)
        path, authorization, payload = self.requests[0]
        self.assertEqual(path, "/v1/chat/completions")
        self.assertEqual(authorization, "Bearer " + KEY)
        self.assertEqual(json.loads(payload["messages"][1]["content"]), {"question": READER})
        self.assertEqual(payload.pop("messages")[0], {"role": "system", "content": PROMPT})
        self.assertEqual(payload, {
            "model": MODEL, "temperature": 0.1, "top_p": 1, "seed": 42,
            "max_completion_tokens": 19, "n": 1, "stream": True,
            "stream_options": {"include_usage": True},
        })

    def test_role_contract_and_settings_digest(self):
        default = self.sample()
        role = {"line": "当然。", "mood": "calm", "cue": ""}
        self.wire = encode_events(frames(json.dumps(role, ensure_ascii=False)))
        raw = json.dumps({"system": "Changed", "input": {"Reader": "读者"}}).encode()
        self.assertEqual(json.loads(self.sample(raw)["text"]), role)
        self.assertEqual(self.sample(raw, API_KEY=None)["settings_sha256"], default["settings_sha256"])
        self.assertNotEqual(self.sample(raw, TOP_P="0.7")["settings_sha256"], default["settings_sha256"])
        self.assertNotEqual(
            self.sample(raw, MAX_COMPLETION_TOKENS=None, MAX_TOKENS="19")["settings_sha256"],
            default["settings_sha256"],
        )
        changed = frames(json.dumps(role))
        for frame in changed:
            frame["system_fingerprint"] = "different-fingerprint"
        self.wire = encode_events(changed)
        self.assertNotEqual(self.sample(raw)["settings_sha256"], default["settings_sha256"])
        self.wire = encode_events(frames("ordinary text"))
        self.assert_failure(self.invoke(raw))

    def test_incomplete_or_changed_streams_fail_with_no_retry(self):
        base = frames("完成前的草稿")
        model_drift = copy.deepcopy(base)
        model_drift[1]["model"] = PROMPT
        id_drift = copy.deepcopy(base)
        id_drift[3]["id"] = KEY
        fingerprint_drift = copy.deepcopy(base)
        fingerprint_drift[4]["system_fingerprint"] = "different-fingerprint"
        refusal = copy.deepcopy(base)
        refusal[2]["choices"][0]["delta"]["refusal"] = PROMPT
        tool_call = copy.deepcopy(base)
        tool_call[2]["choices"][0]["delta"]["tool_calls"] = [{"function": {"name": PROMPT}}]
        bad_choice = copy.deepcopy(base)
        bad_choice[1]["choices"][0]["index"] = True
        too_long = copy.deepcopy(base)
        too_long[3]["choices"][0]["finish_reason"] = "length"
        bad_usage = copy.deepcopy(base)
        bad_usage[4]["usage"]["completion_tokens"] = True
        exhausted = copy.deepcopy(base)
        exhausted[4]["usage"] = {"prompt_tokens": 32, "completion_tokens": 20}
        altered = {
            "missing completion": encode_events(base[:3] + base[4:]),
            "missing usage": encode_events(base[:-1]),
            "missing done": encode_events(base, done=False),
            "no events": b"",
            "empty output": encode_events(frames("  ")),
            "error frame": encode_events(base[:2] + [{"error": {"message": KEY + PROMPT}}]),
            "malformed JSON": b"data: {\r\n\r\n",
            "model drift": encode_events(model_drift),
            "id drift": encode_events(id_drift),
            "fingerprint drift": encode_events(fingerprint_drift),
            "refusal": encode_events(refusal),
            "tool call": encode_events(tool_call),
            "bad choice": encode_events(bad_choice),
            "finish by length": encode_events(too_long),
            "bad usage": encode_events(bad_usage),
            "budget exceeded": encode_events(exhausted),
            "oversize": b"data: " + (b"x" * (1 << 20)),
        }
        for name, wire in altered.items():
            with self.subTest(name=name):
                self.requests.clear()
                self.wire = wire
                self.assert_failure(self.invoke())
                self.assertEqual(len(self.requests), 1)

    def test_redirect_http_failures_and_deadline_are_redacted(self):
        self.wire = (PROMPT + KEY).encode()
        for status in (302, 307, 401, 429, 503):
            with self.subTest(status=status):
                self.requests.clear()
                self.status = status
                self.assert_failure(self.invoke())
                self.assertEqual(len(self.requests), 1)
        self.status = 200
        self.content_type = "application/json"
        self.assert_failure(self.invoke())
        self.content_type = "text/event-stream"
        self.delay = 0.25
        self.assert_failure(self.invoke(TIMEOUT_SECONDS="0.03"))

    def test_invalid_configuration_and_input_do_not_dispatch(self):
        for settings in (
            {"MODEL": None}, {"TEMPERATURE": "NaN"}, {"MAX_COMPLETION_TOKENS": "0"},
            {"MAX_TOKENS": "19"}, {"ENDPOINT": self.endpoint + "?forbidden=1"},
            {"ENDPOINT": self.endpoint.replace("127.0.0.1", "127.0.0.1@127.0.0.1")},
            {"ENDPOINT": self.endpoint.replace("127.0.0.1", "0.0.0.0")},
            {"ENDPOINT": self.endpoint.replace("http:", "https:"), "API_KEY": "invalid key"},
        ):
            with self.subTest(settings=settings):
                self.assert_failure(self.invoke(**settings))
        for raw in (
            b"{}", b'{"system":"x","input":{"Reader":"r","question":"r"}}',
            b'{"system":"x","input":{"question":"q","question":"r"}}',
            b'{"system":"x","input":{"question":"q"}}\n{}\n',
        ):
            self.assert_failure(self.invoke(raw))
        self.assertEqual(self.requests, [])

    def test_expected_fingerprint_must_be_reported(self):
        self.assert_failure(self.invoke(EXPECTED_FINGERPRINT="different-fingerprint"))
        no_fingerprint = frames("完成")
        for frame in no_fingerprint:
            frame.pop("system_fingerprint")
        self.wire = encode_events(no_fingerprint)
        self.assert_failure(self.invoke(EXPECTED_FINGERPRINT="mock-fingerprint"))


if __name__ == "__main__":
    unittest.main()
