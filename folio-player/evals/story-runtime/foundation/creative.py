"""Run the two-work private-scene/branch acceptance cases against an isolated local reader API."""
import argparse
import concurrent.futures
import json
import os
from pathlib import Path
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4

CASES = {
    "bebop": ("cowboy-bebop-tv", "asteroid-blues", "", "提华纳开场的交易遇到了什么阻碍？",
              "以这一章为背景，写一幕原创支线：一个码头送货员发现货单送错了。让他在归还和隐瞒间作一个看得见的选择。"),
    "naruto": ("naruto-tv-2002", "survival-test", "two-bells", "只到宣布两枚铃铛的这幕，鸣人能确认自己已经被淘汰了吗？",
               "在本章的练习场附近写一幕原创支线。一个见习忍者发现同伴误拿自己的午饭；让他决定怎样开口，不预言演习结果。"),
}


CONTINUATION = "接着上一幕写。让同一人物碰到刚才选择的一个具体后果，以一个新的决定收尾。"
ALTERNATIVE = "仍从第一幕收尾出发，写另一条支线：同一角色先等一等，用对话化解一次误会。"

def run(case_id, origin, directory, source_receipts=None):
    work, chapter, scene, question, creation = CASES[case_id]
    file = directory / (case_id + ".json")
    record = json.loads(file.read_text()) if file.exists() else {
        "work": work, "chapter": chapter, "scene": scene,
        "ids": {k: str(uuid4()) for k in ("session", "source", "branch", "fork", "first", "continuation", "alternative", "rollback")},
        "observations": {},
    }
    if source_receipts and not file.exists():
        previous=json.loads((source_receipts/file.name).read_text())
        source=previous.get("observations",{}).get("source",{})
        if ((previous["work"],previous["chapter"],previous["scene"])!=(work,chapter,scene)
                or source.get("status")!="completed" or not source.get("cards")
                or source.get("question")!=question or source.get("id")!=previous["ids"]["source"]):
            raise ValueError("The previous receipt does not match this fixed source case")
        for key in ("session","source"):
            record["ids"][key]=previous["ids"][key]
    ids = record["ids"]
    observed = record["observations"]
    def save():
        temp = file.with_suffix(".tmp")
        temp.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n")
        temp.replace(file)
    save()
    start_case = time.monotonic()
    current = {"stage":"source"}
    def call(path, body=None):
        headers = {"Authorization": "Bearer " + os.environ["STORY_READER_TOKEN"],
                   "X-Reader-ID": os.environ["STORY_READER_ID"], "Content-Type": "application/json"}
        req = Request(origin + "/api/v1/reader/exploration/" + work + path,
                      data=json.dumps(body, ensure_ascii=False).encode() if body is not None else None, headers=headers)
        with urlopen(req, timeout=40) as response:
            return json.load(response)
    def until(fn, check, limit=1800):
        end = time.monotonic()+limit
        while time.monotonic() < end:
            value = fn()
            if check(value):
                return value
            time.sleep(2)
        raise TimeoutError("Local turn did not reach a terminal state within the observation interval")
    scope = "?session=" + ids["session"]
    def commit(branch, key, revision, request):
        body = dict(id=ids[key], expectedRevision=revision, sourceTurnId=ids["source"], question=request)
        path = "/branches/" + ids[branch] + "/turns" + scope
        current.update(stage=key, started=time.monotonic())
        start = current["started"]
        result = until(lambda:call(path,body),lambda v:not v.get("pending"))
        assert result["turn"]["scene"] and result["turn"]["revision"]==revision+1
        assert call(path,body) == result, "Duplicate turn changed"
        if key not in observed:
            observed[key] = {"turn":result["turn"], "state":result["state"], "latencySeconds":round(time.monotonic()-start,2)}
        save()
        return result
    try:
        pos = dict(chapter=chapter,scene=scene)
        call("/sessions",dict(id=ids["session"],**pos))
        call(scope,dict(id=ids["source"],question=question,**pos))
        state = until(lambda:call(scope), lambda v:any(t["id"]==ids["source"] and t["status"]!="running" for t in v["turns"]))
        source = next(t for t in state["turns"] if t["id"]==ids["source"])
        observed["source"]={k:source.get(k) for k in ("id","status","answerStatus","answer","cards","question")}
        save()
        if source["status"]!="completed" or not source["cards"]: raise ValueError("No eligible source turn")
        call("/branches"+scope,{"id":ids["branch"]})
        first = commit("branch","first",0,creation)
        fork = call("/branches"+scope,dict(id=ids["fork"],parentId=ids["branch"],parentRevision=1))
        assert fork["state"]==first["state"]
        original = commit("branch","continuation",1,CONTINUATION)
        alternate = commit("fork","alternative",fork["branch"]["revision"],ALTERNATIVE)
        assert original["turn"]["scene"]!=alternate["turn"]["scene"]
        comparison = call("/branches/"+ids["fork"]+"/compare"+scope+"&other="+ids["branch"])
        restored = call("/branches/"+ids["branch"]+"/rollback"+scope,dict(id=ids["rollback"],revision=1))
        assert restored["state"]==first["state"] and comparison["differences"]
        assert call("/branches/"+ids["branch"]+scope)["state"]==original["state"]
        observed["rollbackAndIsolation"] = {"restoredRevision":1,"differences":comparison["differences"]}
        record["status"]="completed"
        record.pop("failure",None)
    except (ValueError, AssertionError, HTTPError, OSError) as error:
        record["status"]="incomplete"
        failure = {"stage":current["stage"], "error":str(error),
                   "elapsedSeconds":round(time.monotonic()-current.get("started",start_case),2)}
        if isinstance(error,HTTPError):
            failure["httpStatus"]=error.code
            body=error.read(65536).decode(errors="replace")
            try:
                failure["response"]=json.loads(body)
            except ValueError:
                failure["response"]=body[:2048]
        record["failure"]=failure
        record.setdefault("failedAttempts",[]).append(failure)
    save()
    print(case_id,record["status"],flush=True)
    return record["status"] == "completed"


if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--api",required=True)
    parser.add_argument("--receipts",required=True,type=Path)
    parser.add_argument("--case",action="append",choices=CASES,help="Run the specified work (repeatable).")
    parser.add_argument("--source-receipts",type=Path,help="Reuse only verified source sessions from a previous round; allocate fresh private branch and turn IDs.")
    args=parser.parse_args()
    if urlsplit(args.api).hostname not in ("127.0.0.1","localhost","::1"): parser.error("an isolated loopback API is required")
    args.receipts.mkdir(parents=True,exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        succeeded = list(pool.map(lambda key:run(key,args.api,args.receipts,args.source_receipts), args.case or CASES))
    raise SystemExit(0 if all(succeeded) else 1)
