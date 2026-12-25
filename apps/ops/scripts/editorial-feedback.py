"""Use only counts and predefined option positions. No reader identifiers or prompts leave Player."""

import json, math
from pathlib import Path
from runpy import run_path

pub = run_path(str(Path(__file__).with_name("publish-editions.py")))
query, literal = pub["query"], pub["literal"]


def collect():
    rows = query(
        """with a as (
    select event_time at time zone 'Asia/Shanghai' as stamp,anonymous_id,work_id,content_id,
    case when event_name='edition_prompt' then 'prompt'||milestone else replace(event_name,'edition_','') end as kind
    from reader_events where event_time >=now()-interval '8 days' and page_type='chapter'
    and environment='production' and traffic_type='reader' and
    event_name in ('chapter_view','chapter_complete','reading_start','edition_prompt','edition_seen_a','edition_seen_b','edition_open_a','edition_open_b','edition_turn1','edition_turn2'))
    select json_build_array(stamp::date,work_id,content_id,kind,count(distinct anonymous_id)) from a group by stamp::date,work_id,content_id,kind""",
        True,
    )
    if rows:
        vals = ",".join("(" + ",".join(literal(x) for x in row) + ")" for row in rows)
        query(
            """insert into discovery.interactions(day,work,chapter,event,total,version)
            select v.day::date,v.work,v.chapter,v.kind,v.total::integer,0 from (values """
            + vals
            + """) v(day,work,chapter,kind,total)
            join discovery.editions e using(work,chapter)
            on conflict(day,work,chapter,version,event) do update set total=excluded.total;"""
        )


def decision(m, testing):
    a, b = m.get("seen_a", 0), m.get("seen_b", 0)
    ac, bc = m.get("open_a", 0), m.get("open_b", 0)
    if testing:
        if min(a, b) < 200 or ac > a or bc > b:
            return
        p = (ac + bc) / (a + b)
        return (
            "winner"
            if bc / b - ac / a
            > max(0.02, 2.58 * math.sqrt(p * (1 - p) * (1 / a + 1 / b)))
            else "retain"
        )
    if a >= 200 and ac / a < 0.06:
        return "experiment"
    if m.get("chapter_view", 0) >= 100 and m.get("turn1", 0) < m["chapter_view"] * 0.08:
        i = max(range(1, 4), key=lambda i: m.get("prompt" + str(i), 0))
        if i > 1 and m.get("prompt" + str(i), 0) >= 12:
            return "prompt" + str(i)


def plan():
    if query("select to_json(paused) from discovery.editorial_policy")[0]:
        return
    collect()
    rows = query("""select row_to_json(a) from (select e.work,e.chapter,e.episode,e.version,e.copy,e.live,e.source->>'title' as title,
      (select jsonb_object_agg(event,n) from (select event,sum(total) n from discovery.interactions i
       where (i.work,i.chapter)=(e.work,e.chapter) and day > (e.updated at time zone 'Asia/Shanghai')::date and day>=current_date-7 group by event)s) m
       from discovery.editions e where e.stage='verified' and live is not null) a""")
    if not rows:
        return

    def where(r):
        return "work=" + literal(r["work"]) + " and chapter=" + literal(r["chapter"])

    for r in rows:
        v = r["live"]
        m = r["m"] or {}
        action = decision(m, bool(v.get("alternative")))
        if not action:
            continue
        if query(
            "select count(*) from discovery.edition_log where "
            + where(r)
            + " and action="
            + literal(action)
        )[0]:
            continue
        if action == "experiment":
            v["alternative"] = r["copy"]["alternative"]
            note = "卡片打开率低于 6%，测试另一个已审标题"
        elif action.startswith("prompt"):
            prompts = v["guide"]["questions"]
            prompts.insert(0, prompts.pop(int(action[-1]) - 1))
            note = "将本集点选最多的问题提前"
        else:
            alt = v.pop("alternative")
            if action == "winner":
                v["title"] = alt
            note = (
                "新版标题通过提升门槛"
                if action == "winner"
                else "未见稳定提升，保留原标题"
            )
        v["guide"]["version"] = r["version"] + 1
        query(
            "with changed as (update discovery.editions set stage='staged',version=version+1,updated=now(),live="
            + literal(json.dumps(v))
            + " where "
            + where(r)
            + " and stage='verified' and version="
            + str(int(r["version"]))
            + " returning *) insert into discovery.edition_log(work,chapter,action,detail) select work,chapter,"
            + literal(action)
            + ","
            + literal(json.dumps(dict(note=note, counts=m)))
            + " from changed;"
        )
    best = max(rows, key=lambda r: (r["m"] or {}).get("turn2", 0))
    n = (best["m"] or {}).get("turn2", 0)
    note = (
        "近七日互动样本不足，暂不推荐重点选题。"
        if n < 10
        else "重点选题 · "
        + best["title"]
        + " 第"
        + str(best["episode"])
        + "集，建议以「"
        + best["live"]["guide"]["questions"][0]
        + "」制作传播素材。"
    )
    query(
        "insert into discovery.edition_log(work,chapter,action,detail) select work,chapter,'plan',"
        + literal(json.dumps(dict(note=note)))
        + " from discovery.editions where "
        + where(best)
        + " and not exists(select from discovery.edition_log where action='plan' and created>now()-interval '6 hours');"
    )


if __name__ == "__main__":
    plan()
