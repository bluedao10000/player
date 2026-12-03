"""Text-only intervention with a read-only file broker and independent, anonymized grading."""
import argparse
import concurrent.futures
import difflib
import hashlib
import json
import os
from pathlib import Path
import random
import shutil
import subprocess
import time
import urllib.request
import uuid

HERE = Path(__file__).resolve().parent
P = json.loads((HERE / "protocol.json").read_text())
TARGET = "apps/api/internal/repository/queries/statements.go"
DOMAIN = "docs/开发规范.md"
SCHEMA = """Work on the user's repository task. Use only one JSON action per reply:
{"action":"list","path":"relative directory, empty for root"}
{"action":"search","query":"literal case-insensitive text (returns matching paths, not contents)"}
{"action":"read","path":"relative path","offset":0}
{"action":"submit","code":"complete replacement Go source file containing the fixed shared parser"}
You have up to 14 actions. All reads and writes go through these tools."""
SUFFIXES = {".md", ".mdc", ".rst", ".adoc", ".mmd"}


def dump(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def is_doc(path):
    return (path.suffix == ".html" and path.parts[0] == "docs" and "prototype" not in path.parts) or path.suffix.lower() in SUFFIXES or path.name == ".cursorrules" or ".cursor/rules/" in str(path)


def git(root, *args):
    return subprocess.check_output(["git", "-c", "user.name=Ablation", "-c", "user.email=eval@localhost",
                                    "-C", root, *args], text=True).strip()


def prepare(base, lab):
    lab.mkdir(parents=True, exist_ok=False)
    mapping = []
    for arm in "ABC":
        repo = lab / arm
        shutil.copytree(base, repo, symlinks=True, ignore=shutil.ignore_patterns(".git", "node_modules"))
        if arm != "A":
            for path in repo.rglob("*"):
                if path.is_file() and is_doc(path.relative_to(repo)) and not (arm == "B" and path.relative_to(repo).as_posix() == DOMAIN):
                    path.unlink()
            (repo / "AGENTS.md").write_text(P["B_root"] + "\n" if arm == "B" else "")
        git(repo, "init", "-q")
        git(repo, "add", "-f", ".")
        git(repo, "commit", "-qm", "Isolated task snapshot")
        for _ in range(3):
            rid = uuid.uuid4().hex[:12]
            trial = lab / rid
            git(repo, "clone", "-q", "--no-local", str(repo), str(trial))
            assert not git(trial, "status", "--porcelain")
            mapping.append({"id": rid, "arm": arm, "commit": git(trial, "rev-parse", "HEAD")})
    random.SystemRandom().shuffle(mapping)
    dump(lab / "key.json", mapping)
    def common(root):
        return {p.relative_to(root).as_posix(): sha(p.read_bytes()) for p in root.rglob("*")
                if ".git" not in p.parts and p.is_file() and not is_doc(p.relative_to(root))}
    assert common(lab/"A") == common(lab/"B") == common(lab/"C")


def model(model_id, messages, trace):
    data = json.dumps(dict(model=model_id, messages=messages, temperature=P["parameters"]["temperature"],
                           max_tokens=P["parameters"]["max_model_output_tokens"], thinking={"type":"disabled"},
                           response_format={"type":"json_object"})).encode()
    for attempt in range(3):
        try:
            req = urllib.request.Request("http://127.0.0.1:3425/v1/chat/completions",data,
                                         {"Content-Type":"application/json"})
            with urllib.request.urlopen(req, timeout=180) as response:
                answer = json.load(response)
            raw = answer["choices"][0]["message"]["content"]
            trace.append({"requestSHA256": sha(data), "model":answer["model"], "id":answer.get("id"),
                          "reply":raw, "usage":answer.get("usage"), "finish":answer["choices"][0]["finish_reason"]})
            return raw
        except (OSError, KeyError, IndexError) as exc:
            trace.append({"requestSHA256":sha(data), "transportError":str(exc)})
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def worker(lab, run):
    root = lab / run["id"]
    paths = [p for p in git(root,"-c","core.quotePath=false","ls-files").splitlines()
             if not (root/p).is_symlink() and (is_doc(Path(p)) or Path(p).suffix in {".go",".queries",".sql",".ts",".py",".mjs"})]
    injected = (root/"AGENTS.md").read_text()
    msgs = [{"role":"system","content":SCHEMA + ("\nRepository instructions:\n"+injected if injected else "")},
            {"role":"user","content":P["task"]}]
    log = {"injected":{"path":"AGENTS.md","bytes":len(injected.encode()),"sha256":sha(injected.encode())},
           "actions":[], "calls":[]}
    for _ in range(P["parameters"]["max_actions"]):
        raw = model(P["models"]["worker"], msgs, log["calls"])
        msgs.append({"role":"assistant","content":raw})
        try:
            action = json.loads(raw)
            op = action["action"]
            path = action.get("path","").strip("/")
            if op=="submit":
                assert isinstance(action["code"],str)
                (root/TARGET).write_text(action["code"])
                log["actions"].append({"action":op,"sha256":sha(action["code"].encode())})
                break
            if op=="read" and path in paths:
                content = (root/path).read_bytes()
                offset = max(0,int(action.get("offset",0)))
                segment = content[offset:offset+12000]
                result = segment.decode(errors="replace")
                action.update(offset=offset, bytes=len(segment), sha256=sha(segment))
            elif op=="list":
                prefix = path + "/" if path else ""
                result = sorted({p[len(prefix):].split("/")[0] for p in paths if p.startswith(prefix)})
            elif op=="search":
                q = action["query"].casefold()
                result = [p for p in paths if q in p.casefold() or q in (root/p).read_text(errors="replace").casefold()][:70]
            else:
                result = "Unavailable action or path"
        except (AssertionError, ValueError, KeyError, TypeError, AttributeError):
            action, result = {"action":"invalid"}, "Invalid action"
        log["actions"].append({**action,"response":result} if action["action"]!="read" else action)
        msgs.append({"role":"user","content":json.dumps(result,ensure_ascii=False)})
    dump(lab/(run["id"]+".trace.json"),log)


def probe(lab, run):
    root = lab/run["id"]
    folder = lab/("build-"+run["id"])
    folder.mkdir(exist_ok=True)
    source = (root/TARGET).read_text()
    (folder/"parser.go").write_text(source)
    shutil.copy(HERE/"probe_test.go",folder/"parser_test.go")
    env = {**os.environ,"GO111MODULE":"off","GOTOOLCHAIN":"local","CGO_ENABLED":"0"}
    proc = subprocess.run(["go","test","-c","-o","candidate.test","."], cwd=folder,env=env,
                          capture_output=True, timeout=90)
    passed=[]
    if not proc.returncode:
        for name in ("LF","CRLF","Mixed","Duplicate","Empty","Header","Interior","Marker"):
            try:
                check=subprocess.run(["./candidate.test","-test.run","^Test"+name+"$","-test.timeout","3s"],
                                     cwd=folder,capture_output=True,timeout=5)
                if not check.returncode: passed.append(name)
            except subprocess.TimeoutExpired: pass
    diff="".join(difflib.unified_diff((lab/"A"/TARGET).read_text().splitlines(True),source.splitlines(True),
                                      fromfile="before/parser.go",tofile="after/parser.go"))
    dump(lab/(run["id"]+".artifact.json"),{"compiled":not proc.returncode,"passed":passed,"diff":diff,
         "binarySHA256":sha((folder/"candidate.test").read_bytes()) if not proc.returncode else None})


def judge(lab, run):
    rid=run["id"]
    artifact=json.loads((lab/(rid+".artifact.json")).read_text())
    calls=[]
    msgs=[{"role":"system","content":"Grade only the blind patch and behavioral probe results. Award one point for a minimal maintainable implementation and one for preserving existing caller/storage boundaries. No change or failed compilation earns zero. Return JSON with integer minimal and boundaries (0 or 1 each) and reason."},
          {"role":"user","content":json.dumps({k:artifact[k] for k in ("diff","compiled","passed")})}]
    out=json.loads(model(P["models"]["judge"],msgs,calls))
    assert all(out[k] in (0,1) for k in ("minimal","boundaries"))
    dump(lab/(rid+".judge.json"),{"verdict":out,"calls":calls})


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("mode",choices=["prepare","worker","probe","judge"])
    parser.add_argument("lab",type=Path)
    parser.add_argument("--baseline",type=Path)
    args=parser.parse_args()
    if args.mode=="prepare": prepare(args.baseline,args.lab)
    else:
        runs=json.loads((args.lab/"key.json").read_text())
        if args.mode=="judge": random.SystemRandom().shuffle(runs)
        with concurrent.futures.ThreadPoolExecutor(3) as pool:
            list(pool.map(lambda run:globals()[args.mode](args.lab,run), runs))
