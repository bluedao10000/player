"""Paired probes with frozen reader and actor histories. Offline unless --live."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import random
import subprocess
import tempfile
import time
import urllib.request

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
URL = "https://api.deepseek.com/chat/completions"
OPTIONS = dict(model="deepseek-flash", temperature=0.8, top_p=1, max_tokens=512,
               thinking={"type": "disabled"}, stream=False)


def json_bytes(value, *, sort_keys=False):
    return json.dumps(
        value, ensure_ascii=False, allow_nan=False, separators=(",", ":"), sort_keys=sort_keys
    ).encode("utf-8")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def token_usage(usage, budget):
    if not isinstance(usage, dict):
        raise ValueError("invalid provider token usage")
    prompt, completion = usage.get("prompt_tokens"), usage.get("completion_tokens")
    if any(type(count) is not int or not 0 <= count <= 2147483647 for count in (prompt, completion)):
        raise ValueError("invalid provider token usage")
    if "total_tokens" in usage and (
        type(usage["total_tokens"]) is not int or usage["total_tokens"] != prompt + completion
    ):
        raise ValueError("inconsistent provider token usage")
    if completion > budget:
        raise ValueError("provider exceeded completion budget")
    return prompt, completion


def driver(binary, case, raw=""):
    return json.loads(subprocess.check_output(
        [binary], input=json_bytes(dict(case, raw=raw)), timeout=5))


def generate(request):
    payload = dict(OPTIONS, messages=[
        {"role": "system", "content": request["system"]},
        {"role": "user", "content": json_bytes(request["input"]).decode()}])
    req = urllib.request.Request(URL, data=json_bytes(payload), headers={
        "Authorization": "Bearer " + os.environ["DEEPSEEK_API_KEY"],
        "Content-Type": "application/json"})
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    start = time.monotonic()
    with client.open(req, timeout=35) as response:
        data = json.load(response)
    if data["model"] != OPTIONS["model"] or len(data["choices"]) != 1:
        raise ValueError("model or choice mismatch")
    choice = data["choices"][0]
    if choice["finish_reason"] != "stop" or not choice["message"]["content"].strip():
        raise ValueError("incomplete generation")
    inp, out = token_usage(data["usage"], OPTIONS["max_tokens"])
    return dict(raw=choice["message"]["content"], fingerprint=data.get("system_fingerprint"),
                ms=round(1000*(time.monotonic()-start)), tokens=[inp, out])


def prepare(tmp, base):
    revision = subprocess.check_output(["git", "rev-parse", "--verify", base+"^{commit}"],
                                       cwd=ROOT, text=True).strip()
    # Keep historical baselines reproducible across the module move. Compile
    # the same probe against both sources, adapting only the old import path.
    legacy = subprocess.run(["git", "cat-file", "-e", revision+":folio-agent/go/go.mod"],
                            cwd=ROOT, stderr=subprocess.DEVNULL).returncode == 0
    tree = [revision+":folio-agent/go"] if legacy else [revision, "go.mod", "go.sum", "apps/agent"]
    archive = subprocess.check_output(["git", "archive", *tree], cwd=ROOT)
    subprocess.run(["tar", "-xf", "-"], input=archive, check=True, cwd=tmp)
    source = HERE/"capture.go"
    baseline = source
    if legacy:
        baseline = tmp/"probe.go"
        baseline.write_text(source.read_text().replace("folio.local/apps/agent/", "folio.local/agent/"))
    for name, src, probe in [("base", tmp, baseline), ("new", ROOT, source)]:
        subprocess.run(["go", "build", "-o", tmp/name, probe], cwd=src, check=True)
    return revision


def digest(request):
    return hashlib.sha256(json_bytes(request)).hexdigest()


def verify(directory, meta, pairs, tmp):
    if json.loads((directory/"config.json").read_text()) != meta:
        raise ValueError("revision, fixtures, sample count or model options changed")
    expected = {(key, n+1, name): (case, request)
                for key, case, requests in pairs
                for name, request in requests.items() for n in range(meta["samples"])}
    rows = (directory/"raw.jsonl").read_text().splitlines()
    for line in rows:
        row = json.loads(line)
        index = row["case"], row["sample"], row["version"]
        case, request = expected.pop(index)
        if digest(request) != row["request_sha256"]:
            raise ValueError(f"request changed: {index}")
        reply = driver(tmp/row["version"], case, row["raw"])
        if (reply["answer"], reply.get("cue", "")) != (row["answer"], row["cue"]):
            raise ValueError(f"rendered response changed: {index}")
    if expected:
        raise ValueError("missing responses")
    print(len(rows), "requests and rendered replies verified")


def run(args, tmp):
    revision = prepare(tmp, args.base)
    fixture = args.fixture.read_bytes()
    data = json.loads(fixture)
    pairs = []
    for key, scene, _, history, reader in data["cases"]:
        case = dict(scene=data["scenes"][scene], history=history, reader=reader)
        requests = {name: driver(tmp/name, case) for name in ("base", "new")}
        # Legacy prompts added derived agreement indices to the same dialogue.
        # Compare the underlying history without changing either captured request.
        baseline = requests["base"]["input"].copy()
        baseline.pop("Agreements", None)
        if baseline != requests["new"]["input"]:
            raise ValueError("unmatched model input: "+key)
        pairs.append((key, case, requests))
    print(len(pairs), "matched dialogue histories", flush=True)
    meta = dict(base=revision, options=OPTIONS, samples=args.samples,
                fixture_sha256=hashlib.sha256(fixture).hexdigest())
    if args.verify:
        return verify(args.verify, meta, pairs, tmp)
    if not args.live:
        return
    if not args.output or not os.environ.get("DEEPSEEK_API_KEY") or args.samples < 2:
        raise SystemExit("require --output, DEEPSEEK_API_KEY and >=2 samples")
    args.output.mkdir(mode=0o700)
    (args.output/"config.json").write_bytes(json_bytes(meta))
    rng = random.Random(71)
    failures = 0
    with (args.output/"raw.jsonl").open("x") as raw, (args.output/"blind.jsonl").open("x") as blind:
        for n in range(args.samples):
            for i, (key, case, requests) in enumerate(pairs):
                rows = []
                order = ["base", "new"] if (n+i)%2 == 0 else ["new", "base"]
                for name in order:
                    request = requests[name]
                    row = dict(case=key, sample=n+1, version=name,
                               request_sha256=digest(request))
                    try:
                        row.update(generate(request))
                        reply = driver(tmp/name, case, row["raw"])
                        row.update(answer=reply["answer"], cue=reply.get("cue", ""))
                    except (OSError, KeyError, ValueError, subprocess.SubprocessError) as exc:
                        row["error"] = type(exc).__name__
                        failures += 1
                    print(json.dumps(row, ensure_ascii=False), file=raw, flush=True)
                    rows.append([row.get("cue",""), row.get("answer","[failed]")])
                    if failures >= 3:
                        raise SystemExit("three failures, stopping")
                rng.shuffle(rows)
                print(json.dumps([key, n+1, rows], ensure_ascii=False), file=blind, flush=True)
    if failures:
        raise SystemExit("incomplete pairs, see raw.jsonl")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fixture", type=Path, default=HERE/"cases.json")
    parser.add_argument("--base", default="badf813e")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--live", action="store_true")
    mode.add_argument("--verify", type=Path)
    parser.add_argument("--samples", type=int, default=2)
    parser.add_argument("--output", type=Path)
    with tempfile.TemporaryDirectory() as directory:
        run(parser.parse_args(), Path(directory))
