#!/usr/bin/env python3
"""Sample one dialogue-evaluation turn via Chat Completions SSE."""

import hashlib
import http.client
import ipaddress
import json
import os
import re
import signal
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

MAX_INPUT = 1 << 20
MAX_EVENT = 1 << 20
MAX_WIRE = 16 << 20
MAX_TEXT = 64 << 10


class AdapterError(Exception):
    """A diagnostic that is safe to return without provider or prompt data."""


def fail(message):
    raise AdapterError(message)


def setting(name, default=None):
    return os.environ.get("FOLIO_EVAL_" + name, default)


def invalid_setting(name):
    fail("invalid or missing FOLIO_EVAL_" + name)


def label(value):
    return (
        isinstance(value, str)
        and 0 < len(value.encode("utf-8")) <= 256
        and value.strip() == value
        and not any(ord(char) < 32 or ord(char) == 127 for char in value)
    )


def numeric_setting(name, cast, minimum, maximum, default=None):
    value = setting(name, default)
    try:
        number = cast(value)
    except (ValueError, TypeError):
        invalid_setting(name)
    if not minimum <= number <= maximum:
        invalid_setting(name)
    return number


def endpoint_setting():
    raw = setting("ENDPOINT", "")
    if not raw.isascii() or any(ord(c) <= 32 or ord(c) == 127 or c in "\\?#" for c in raw):
        invalid_setting("ENDPOINT")
    try:
        url = urllib.parse.urlsplit(raw)
        host, port = url.hostname, url.port
    except ValueError:
        invalid_setting("ENDPOINT")
    if (
        url.scheme not in ("http", "https") or not host or url.username is not None
        or not url.path.endswith("/chat/completions") or port == 0
    ):
        invalid_setting("ENDPOINT")
    try:
        loopback = "%" not in host and ipaddress.ip_address(host).is_loopback
    except ValueError:
        if not re.fullmatch(r"[a-z0-9.-]+", host):
            invalid_setting("ENDPOINT")
        loopback = False
    if url.scheme != "https" and not loopback:
        invalid_setting("ENDPOINT")
    return raw, loopback


def settings():
    endpoint, loopback = endpoint_setting()
    key = setting("API_KEY", "")
    if (not key and not loopback) or any(ord(c) < 33 or ord(c) > 126 for c in key):
        invalid_setting("API_KEY")
    model = setting("MODEL")
    if not label(model):
        invalid_setting("MODEL")
    fingerprint = setting("EXPECTED_FINGERPRINT")
    if fingerprint is not None and not label(fingerprint):
        invalid_setting("EXPECTED_FINGERPRINT")
    budget_name = "MAX_COMPLETION_TOKENS"
    if setting("MAX_TOKENS") is not None:
        if setting(budget_name) is not None:
            fail("set only one FOLIO_EVAL token budget")
        budget_name = "MAX_TOKENS"
    options = {
        "model": model,
        "temperature": numeric_setting("TEMPERATURE", float, 0, 2),
        "top_p": numeric_setting("TOP_P", float, 0, 1, "1"),
        budget_name.lower(): numeric_setting(budget_name, int, 1, 2147483647),
        "n": 1,
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    if setting("SEED") is not None:
        options["seed"] = numeric_setting("SEED", int, -(1 << 31), (1 << 31) - 1)
    timeout = numeric_setting("TIMEOUT_SECONDS", float, 0.01, 180, "60")
    return endpoint, key, fingerprint, timeout, options


def json_bytes(value, *, sort_keys=False):
    return json.dumps(
        value, ensure_ascii=False, allow_nan=False, separators=(",", ":"), sort_keys=sort_keys
    ).encode("utf-8")


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate key")
        result[key] = value
    return result


def nonfinite(_value):
    raise ValueError("nonfinite number")


def parse_json(raw, error):
    try:
        return json.loads(raw, object_pairs_hook=unique_object, parse_constant=nonfinite)
    except (ValueError, RecursionError):
        fail(error)


def read_turn(stream):
    raw = stream.read(MAX_INPUT + 1)
    if len(raw) > MAX_INPUT or b"\n" in raw.removesuffix(b"\n"):
        fail("expected one bounded JSON input line")
    turn = parse_json(raw.decode("utf-8"), "invalid JSON input")
    if not isinstance(turn, dict) or set(turn) != {"system", "input"}:
        fail("expected system and input fields")
    system, user = turn["system"], turn["input"]
    if not isinstance(system, str) or not system.strip() or not isinstance(user, dict):
        fail("expected nonblank system text and a structured input object")
    role = [user[key] for key in ("Reader", "reader") if key in user]
    question = [user["question"]] if "question" in user else []
    reader = role + question
    if len(reader) != 1 or not isinstance(reader[0], str) or not reader[0].strip():
        fail("unrecognized dialogue input")
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": json_bytes(user).decode("utf-8")},
    ], bool(role)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def event_stream(response):
    data = []
    event = b""
    event_bytes, wire_bytes = 0, 0
    while True:
        line = response.readline(MAX_EVENT + 1)
        if not line:
            return
        if wire_bytes == 0:
            line = line.removeprefix(b"\xef\xbb\xbf")
        wire_bytes += len(line)
        if len(line) > MAX_EVENT or wire_bytes > MAX_WIRE:
            fail("provider stream exceeds size limit")
        line = line.rstrip(b"\r\n")
        if not line:
            if data or event:
                yield event, b"\n".join(data)
            data, event, event_bytes = [], b"", 0
            continue
        field, _, value = line.partition(b":")
        value = value.removeprefix(b" ")
        if field == b"event":
            event = value
        if field == b"data":
            event_bytes += len(value) + 1
            if event_bytes > MAX_EVENT:
                fail("provider event exceeds size limit")
            data.append(value)


def token_usage(usage, budget):
    if not isinstance(usage, dict):
        fail("invalid provider token usage")
    prompt, completion = usage.get("prompt_tokens"), usage.get("completion_tokens")
    if any(type(count) is not int or not 0 <= count <= 2147483647 for count in (prompt, completion)):
        fail("invalid provider token usage")
    if "total_tokens" in usage and (
        type(usage["total_tokens"]) is not int or usage["total_tokens"] != prompt + completion
    ):
        fail("inconsistent provider token usage")
    if completion > budget:
        fail("provider exceeded completion budget")
    return prompt, completion


class Reply:
    def __init__(self, model, pinned_fingerprint, budget, started):
        self.model = model
        self.pinned_fingerprint = pinned_fingerprint
        self.budget = budget
        self.started = started
        self.id = self.fingerprint = self.ttft_ms = self.usage = None
        self.stopped = False
        self.parts = []
        self.text_bytes = 0

    def consume(self, frame):
        if not isinstance(frame, dict):
            fail("malformed provider event")
        if frame.get("error") is not None or frame.get("type") == "error":
            fail("provider reported a stream error")
        if frame.get("object", "chat.completion.chunk") != "chat.completion.chunk":
            fail("unexpected provider object")
        response_id = frame.get("id")
        if not label(response_id) or (self.id is not None and self.id != response_id):
            fail("invalid or changed provider response ID")
        self.id = response_id
        if frame.get("model") != self.model:
            fail("provider model differs from the configured model")
        fingerprint = frame.get("system_fingerprint")
        if fingerprint is not None:
            if not label(fingerprint) or (
                self.fingerprint is not None and fingerprint != self.fingerprint
            ) or (self.pinned_fingerprint is not None and fingerprint != self.pinned_fingerprint):
                fail("provider fingerprint changed or differs from the configured fingerprint")
            self.fingerprint = fingerprint

        choices, usage = frame.get("choices"), frame.get("usage")
        if self.stopped:
            if choices != [] or self.usage is not None or usage is None:
                fail("unexpected provider event after text completion")
            self.usage = token_usage(usage, self.budget)
            return
        if usage is not None or not isinstance(choices, list) or len(choices) != 1:
            fail("expected one streaming provider choice")
        self.consume_choice(choices[0])

    def consume_choice(self, choice):
        if not isinstance(choice, dict) or type(choice.get("index")) is not int or choice["index"] != 0:
            fail("unexpected provider choice")
        delta = choice.get("delta")
        if not isinstance(delta, dict) or delta.get("role") not in (None, "assistant"):
            fail("invalid provider text delta")
        if any(delta.get(field) is not None for field in ("tool_calls", "function_call", "audio")):
            fail("provider returned non-text output")
        if delta.get("refusal") not in (None, ""):
            fail("provider refused the request")
        reason = choice.get("finish_reason")
        if reason not in (None, "stop"):
            fail("provider did not stop with a completed text reply")
        self.stopped = reason == "stop"
        content = delta.get("content")
        if content is None:
            return
        if not isinstance(content, str):
            fail("invalid provider text delta")
        if content:
            if self.ttft_ms is None:
                self.ttft_ms = (time.monotonic_ns() - self.started) // 1_000_000
            self.text_bytes += len(content.encode("utf-8"))
            if self.text_bytes > MAX_TEXT:
                fail("provider text exceeds size limit")
            self.parts.append(content)

    def receipt(self, role, digest_settings):
        if not self.stopped or self.usage is None or self.ttft_ms is None:
            fail("provider stream ended without a completed text reply and usage")
        if self.pinned_fingerprint is not None and self.fingerprint != self.pinned_fingerprint:
            fail("provider did not report the configured fingerprint")
        text = "".join(self.parts)
        if not text.strip():
            fail("provider returned blank text")
        if role:
            reply = parse_json(text, "provider returned invalid role JSON")
            line = reply.get("line") if isinstance(reply, dict) else None
            if not isinstance(line, str) or not line.strip():
                fail("provider role JSON requires a nonblank line")
            line.encode("utf-8")
        digest_settings["provider_fingerprint"] = self.fingerprint
        input_tokens, output_tokens = self.usage
        return {
            "id": self.id, "model": self.model, "text": text,
            "input_tokens": input_tokens, "output_tokens": output_tokens,
            "ttft_ms": self.ttft_ms,
            "settings_sha256": hashlib.sha256(json_bytes(digest_settings, sort_keys=True)).hexdigest(),
        }


def timed_out(_signum, _frame):
    fail("provider request timed out")


def sample(endpoint, key, fingerprint, timeout, options, messages, role):
    payload = dict(options, messages=messages)
    budget = options.get("max_completion_tokens", options.get("max_tokens"))
    request = urllib.request.Request(
        endpoint, data=json_bytes(payload),
        headers={"Content-Type": "application/json", "Accept": "text/event-stream"},
        method="POST",
    )
    if key:
        request.add_header("Authorization", "Bearer " + key)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    digest_settings = {
        "protocol": "chat-completions-sse-v1", "endpoint": endpoint,
        "request_options": options, "expected_fingerprint": fingerprint, "timeout_seconds": timeout,
    }
    started = time.monotonic_ns()
    reply = Reply(options["model"], fingerprint, budget, started)
    signal.signal(signal.SIGALRM, timed_out)
    signal.setitimer(signal.ITIMER_REAL, timeout)
    try:
        with opener.open(request, timeout=timeout) as response:
            if response.status != 200 or response.headers.get_content_type() != "text/event-stream":
                fail("provider did not return an HTTP 200 event stream")
            for event, data in event_stream(response):
                if event not in (b"", b"message"):
                    fail("unexpected provider stream event")
                if data.strip() == b"[DONE]":
                    return reply.receipt(role, digest_settings)
                if data:
                    reply.consume(parse_json(data.decode("utf-8"), "malformed provider event"))
        fail("provider stream ended without [DONE]")
    except urllib.error.HTTPError as error:
        error.close()
        fail(f"provider returned HTTP {error.code}")
    except TimeoutError:
        fail("provider request timed out")
    except (urllib.error.URLError, http.client.HTTPException, OSError):
        fail("provider connection failed")
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)


def main():
    try:
        endpoint, key, fingerprint, timeout, options = settings()
        messages, role = read_turn(sys.stdin.buffer)
        receipt = sample(endpoint, key, fingerprint, timeout, options, messages, role)
        sys.stdout.buffer.write(json_bytes(receipt) + b"\n")
    except AdapterError as error:
        print(f"chat adapter: {error}", file=sys.stderr)
        return 1
    except (ValueError, RecursionError, OSError):
        print("chat adapter: invalid encoding or I/O failure", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
