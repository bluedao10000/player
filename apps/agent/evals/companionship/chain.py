"""Free-running follow-up. Each version retains its own accepted exchanges."""
import argparse
import json
import tempfile
from pathlib import Path

from run import HERE, OPTIONS, prepare, driver, generate, digest

READERS = [
    "我也怕自己帮倒忙，你当时是怎么鼓起勇气的？",
    "我只是还没决定。别劝我，也不用问，就陪我坐一会儿。",
    "想聊点轻松的。假如云朵会说话，你猜它会说什么？",
    "刚才那是咱们想象的吧？雷恩来找你的时候到底说过什么？",
]


def chain(tmp, output, base):
    revision = prepare(tmp, base)
    data = json.loads((HERE/"cases.json").read_text())
    _, scene, _, history, _ = next(c for c in data["cases"] if c[0] == "M1")
    output.mkdir(mode=0o700)
    config = dict(base=revision, options=OPTIONS, history=history, scene=data["scenes"][scene],
                  readers=READERS)
    (output/"config.json").write_text(json.dumps(config, ensure_ascii=False, indent=2))
    with (output/"raw.jsonl").open("x") as log:
        for sample in (1, 2):
            states = {"base": [], "new": []}
            for turn, reader in enumerate(READERS):
                for name in (["base", "new"] if sample == 1 else ["new", "base"]):
                    case = dict(scene=config["scene"], history=history, reader=reader,
                                accepted=states[name])
                    request = driver(tmp/name, case)
                    row = generate(request)
                    reply = driver(tmp/name, case, row["raw"])
                    states[name].append(reply)
                    row.update(sample=sample, version=name, turn=turn+1, reader=reader,
                               answer=reply["answer"], cue=reply.get("cue", ""),
                               request_sha256=digest(request))
                    print(json.dumps(row, ensure_ascii=False), file=log, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", required=True, action="store_true")
    parser.add_argument("--base", default="badf813e")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        chain(Path(directory), args.output, args.base)
