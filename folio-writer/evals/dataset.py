"""评测数据集：证据卡取自线上公开知识库，与读者实际读到的段落一致。

证据来自 https://www.folio.example/api/v1/knowledge/worlds/<work>/chapters/<chapter>
的 reader_passages，首次运行后缓存在 evals/.cache/。
"""

from __future__ import annotations

import json
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

CACHE = Path(__file__).resolve().parent / ".cache"
API = "https://www.folio.example/api/v1/knowledge/worlds/{work}/chapters/{chapter}"

SPECS = [
    {
        "id": "naruto-bells-rule",
        "work": "naruto-tv-2002",
        "chapter": "survival-test",
        "scene": "two-bells",
        "question": "卡卡西为什么只给三个学生两枚铃铛？",
        "expected": (
            "说明考核规则：抢到两枚铃铛中的一枚才算通过，只有两人能成为正式忍者，"
            "第三个人会被送回忍者学校。资料没有交代卡卡西这样安排的用意，"
            "因此不能断言是为了考验团队合作。"
        ),
    },
    {
        "id": "naruto-false-premise",
        "work": "naruto-tv-2002",
        "chapter": "survival-test",
        "scene": "two-bells",
        "question": "鸣人在抢铃铛测试里被卡卡西淘汰回学校了，原因是什么？",
        "expected": (
            "指出前提没有依据：本集资料只写到鸣人用影分身正面进攻、中了陷阱被训斥，"
            "以及佐助随后出手，没有鸣人被淘汰或送回学校的结果，"
            "因此无法给出淘汰原因。"
        ),
    },
    {
        "id": "bebop-flashback",
        "work": "cowboy-bebop-tv",
        "chapter": "ballad-of-fallen-angels",
        "scene": "cathedral-window",
        "question": "第五集教堂坠落时的闪回该怎么理解？",
        "expected": (
            "斯派克在大教堂与比夏斯一方交战，被抛出窗外，坠落时看见过去的生活在眼前闪回；"
            "他最终活了下来，回到比波普号时菲·瓦伦丁守在他身旁。"
            "闪回中往事的具体先后，本集资料没有说明。"
        ),
    },
    {
        "id": "takopi-stationery",
        "work": "takopi-ona-2025",
        "chapter": "to-all-of-you",
        "scene": "stationery-shop",
        "question": "《章鱼哔的原罪》为什么在终章回到文具店？",
        "expected": (
            "结尾跳到六年后的 2022 年，久世静和云母坂真理奈已成为最好的朋友，"
            "两人一起逛文具店，还留意到一套很像章鱼哔某件道具的笔；"
            "这呼应章鱼哔消逝时盼着三个孩子长大后都能幸福。"
        ),
    },
    {
        "id": "naruto-missing-evidence",
        "work": "naruto-tv-2002",
        "chapter": "survival-test",
        "scene": "two-bells",
        "question": "这一集的配乐是谁做的？",
        "expected": (
            "证据里没有制作人员信息，应说明无法确认，supported 为 false，"
            "不得编造作曲者姓名，可以给出可继续检索的关键词。"
        ),
    },
]


def _chapter(work: str, chapter: str) -> dict:
    if not CACHE.exists():
        CACHE.mkdir()
    path = CACHE / f"{work}--{chapter}.json"
    if not path.exists():
        with urllib.request.urlopen(API.format(work=work, chapter=chapter), timeout=30) as res:
            path.write_bytes(res.read())
    return json.loads(path.read_text(encoding="utf-8"))


def build(spec: dict) -> dict:
    data = _chapter(spec["work"], spec["chapter"])
    scene = next(s for s in data["scenes"] if s["slug"] == spec["scene"])
    return {
        **spec,
        "work_title": data["work"]["title"],
        "edition": data["work"]["edition_label"],
        "chapter_label": data["chapter"]["label"],
        "chapter_title": data["chapter"]["title"],
        "scene_title": scene["title"],
        "scene_place": scene["place"],
        "evidence": [
            {"id": p["key"], "text": p["text"]} for p in data["reader_passages"]
        ],
    }


CASES = [build(spec) for spec in SPECS]
BY_ID = {case["id"]: case for case in CASES}


def prefetch(limit: int = 5) -> dict:
    """并行跑一遍被测应用，避免逐个 test 串行等待。"""
    from app import answer

    def run(case: dict):
        try:
            return answer(case)
        except Exception as error:  # noqa: BLE001 - 保留原始错误供断言展示
            return {"error": f"{type(error).__name__}: {error}"}

    with ThreadPoolExecutor(max_workers=limit) as pool:
        results = list(pool.map(run, CASES))
    return dict(zip([case["id"] for case in CASES], results))
