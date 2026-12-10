"""Parse the v1 reader SSE wire format and reproduce its visible turn state."""

import math
import re
import time

from fixtures import strict_json


TERMINALS = {"done": "completed", "interrupted": "interrupted", "failed": "failed"}
PRESENTATION = ("answer", "cards", "media", "bindings", "followUps")
FINAL_FIELDS = (*PRESENTATION, "status", "outcome", "artifact", "errorCode", "usedWeb")
MAX_FRAME = 2_000_000


def read_frames(response, started, deadline):
    """Yield complete SSE frames with arrival times, including explicit empty IDs."""
    fields, parts, pending, size = {}, [], b"", 0
    skip_lf, first_line = False, True
    while True:
        if time.monotonic() >= deadline:
            raise TimeoutError("SSE deadline exceeded")
        chunk = response.read1(65536)
        if not chunk:
            if pending or fields or parts:
                raise EOFError("truncated SSE frame")
            return
        if time.monotonic() >= deadline:
            raise TimeoutError("SSE deadline exceeded")
        if skip_lf and chunk.startswith(b"\n"):
            chunk = chunk[1:]
        if not chunk:
            skip_lf = False
            continue
        skip_lf = chunk.endswith(b"\r")
        lines = re.split(rb"\r\n?|\n", chunk)
        lines[0] = pending + lines[0]
        pending = lines.pop()
        for line in lines:
            if first_line:
                line = line.removeprefix(b"\xef\xbb\xbf")
                first_line = False
            if not line:
                if parts:
                    frame = {**fields, "data": "\n".join(parts), "at": time.monotonic() - started}
                    yield frame
                fields, parts, size = {}, [], 0
                continue
            size += len(line)
            if size > MAX_FRAME:
                raise ValueError("SSE frame too large")
            field, _, value = line.decode("utf-8").partition(":")
            if value.startswith(" "):
                value = value[1:]
            if field == "data":
                parts.append(value)
            elif field == "event":
                fields["type"] = value
            elif field == "id":
                fields["id"] = value
        if len(pending) + size > MAX_FRAME:
            raise ValueError("SSE frame too large")


def frame_data(frame):
    data = frame["data"]
    if isinstance(data, str):
        data = strict_json(data)
    if not isinstance(data, dict):
        raise ValueError("SSE data must be an object")
    return data


def valid_seq(seq):
    if not isinstance(seq, str) or not re.fullmatch(r"[0-9]+", seq):
        return False
    digits = seq.lstrip("0")
    return len(digits) < 19 or (len(digits) == 19 and digits <= "9223372036854775807")


class TurnStream:
    """Keep the durable answer separate from ephemeral UTF-8 previews."""

    def __init__(self, turn_id):
        self.turn = {"id": turn_id, "seq": "0", "status": "running",
                     "answer": "", "cards": [], "media": [], "bindings": [], "followUps": []}
        self.committed = ""
        self.first_prose = None
        self.terminal_at = None
        self.last_at = 0

    def reconnect(self):
        self.turn["answer"] = self.committed

    def apply(self, frame):
        at = frame["at"]
        if type(at) not in {int, float} or at < self.last_at or not math.isfinite(at):
            raise ValueError("invalid SSE frame arrival time")
        self.last_at = at
        kind = frame["type"]
        data = frame_data(frame)
        if self.turn["status"] != "running":
            raise ValueError("SSE frame after terminal event")
        if kind == "delta":
            if "id" in frame:
                raise ValueError("delta carried an SSE id")
            offset, text, attempt = data["fromByte"], data["delta"], data["attempt"]
            if (type(offset) is not int or offset < 0 or not isinstance(text, str)
                    or type(attempt) is not int or attempt < 1):
                raise ValueError("malformed SSE delta")
            if self.turn.get("streamAttempt", attempt) != attempt:
                return
            visible, delta = self.turn["answer"].encode(), text.encode()
            overlap = len(visible) - offset
            if 0 <= overlap < len(delta) and visible[offset:] == delta[:overlap]:
                self.turn["answer"] += delta[overlap:].decode("utf-8")
                self.turn["streamAttempt"] = attempt
                if self.first_prose is None and self.turn["answer"].strip():
                    self.first_prose = at
            return

        seq = data["seq"]
        snapshot = data.get("turn")
        if (not valid_seq(seq) or
                (frame.get("id") != seq and not (snapshot is not None and "id" not in frame))):
            raise ValueError("SSE id and sequence disagree")
        current = int(self.turn["seq"])
        if snapshot is None:
            if int(seq) != current + 1:
                raise ValueError("SSE durable sequence is discontinuous")
            update = data
        else:
            if (kind not in (*TERMINALS, "snapshot") or snapshot["id"] != self.turn["id"]
                    or snapshot["seq"] != seq):
                raise ValueError("SSE snapshot identity or sequence disagrees")
            update = snapshot

        if kind in ("stage", "tool"):
            attempt = data["attempt"]
            if type(attempt) is not int or attempt < 1:
                raise ValueError("malformed SSE attempt")
            if kind == "stage" and data["stage"] not in {"understand", "gather", "compose", "check"}:
                raise ValueError("unknown SSE stage")
            if kind == "tool" and (data["status"] not in {"searching", "completed", "failed", "interrupted"}
                    or not isinstance(data["tool"], str) or type(data["count"]) is not int or data["count"] < 0
                    or not isinstance(data.get("cards", []), list)):
                raise ValueError("malformed SSE tool event")
            if attempt > self.turn.get("streamAttempt", 0):
                self.reconnect()
                self.turn["streamAttempt"] = attempt
        elif kind == "media":
            if not isinstance(data["media"], list):
                raise ValueError("malformed SSE media event")
            self.turn["media"] = data["media"]
        elif kind in (*TERMINALS, "checkpoint", "snapshot"):
            if (not isinstance(update["answer"], str) or not isinstance(update["cards"], list)
                    or any(not isinstance(update.get(key, [] if snapshot is not None else None), list)
                           for key in PRESENTATION[2:])):
                raise ValueError("malformed SSE presentation")
            if not update["answer"].startswith(self.committed):
                raise ValueError("SSE rewrote durable prose")
            if kind in TERMINALS and update.get("status") != TERMINALS[kind]:
                raise ValueError("SSE terminal event and status disagree")
            if kind == "snapshot" and update.get("status") != "running":
                raise ValueError("SSE running snapshot has the wrong status")
            if snapshot is not None:
                self.turn = dict(snapshot)
            else:
                self.turn.update({key: update[key] for key in FINAL_FIELDS if key in update})
            self.committed = update["answer"]
            if self.first_prose is None and self.committed.strip():
                self.first_prose = frame.get("at")
            if kind in TERMINALS:
                self.terminal_at = frame.get("at")
        else:
            raise ValueError("unknown SSE event")
        self.turn["seq"] = seq


def differences(actual, expected):
    return [key for key in (*FINAL_FIELDS, "id", "seq")
            if actual.get(key, [] if key in PRESENTATION[2:] else None)
            != expected.get(key, [] if key in PRESENTATION[2:] else None)]
