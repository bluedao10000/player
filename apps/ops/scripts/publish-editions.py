"""Guangzhou publisher. Run under the newsroom host lock, never through the public API."""

import os, sys, re, hashlib, json, subprocess, urllib.request as http
from concurrent.futures import ThreadPoolExecutor
from html import unescape
from urllib.error import HTTPError
from pathlib import Path

out = Path(__file__).resolve().parent / "public"
site = os.environ["FOLIO_SITE_DOMAIN"]
origin = "https://www." + site
pilot = "apothecary-diaries-s3-2026"


def command(*args, stdin=None):
    return subprocess.check_output(args, input=stdin, text=True, timeout=45).strip()


def query(statement, reader=False):
    prefix = "READER_DB_" if reader else "OPS_DB_"
    result = command(
        "docker",
        "exec",
        "-i",
        os.environ[prefix + "CONTAINER"],
        "psql",
        "-qXAt",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        os.environ[prefix + "USER"],
        "-d",
        os.environ[prefix + "NAME"],
        stdin=statement,
    )
    return [json.loads(row) for row in result.splitlines()]


def literal(value):
    return "'" + str(value).replace("'", "''") + "'"


def get(url):
    return http.urlopen(
        http.Request(url, headers={"User-Agent": "FolioPublication/1.0"}), timeout=20
    )


def check_image(digest):
    url = "https://img." + site + "/i/" + digest
    with get(url) as raw:
        if hashlib.sha256(raw.read(18000000)).hexdigest() != digest:
            raise ValueError("checksum")
    with get(url + "?format=webp&w=360") as thumb:
        if thumb.read(12)[8:] != b"WEBP":
            raise ValueError("thumbnail")


def upload(row):
    art = row["art"]
    if art["id"] == "existing":
        with get(origin + "/api/v1/knowledge/worlds/" + row["work"]) as result:
            cards = json.load(result)["chapters"]
        image = next(c["image"] for c in cards if c["slug"] == row["chapter"])
        digest = re.search("[0-9a-f]{64}", image)[0]
    else:
        digest = art["digest"]
        if not re.fullmatch("[a-f0-9]{64}", digest):
            raise ValueError("digest")
        images = Path(os.environ["OPS_NEWSROOM_IMAGES"])
        data = (images / (digest + ".jpg")).read_bytes()
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError("bytes")
        container = os.environ["OPS_IMAGE_CONTAINER"]
        network = json.dumps(os.environ["OPS_IMAGE_NETWORK"])
        host = command(
            "docker",
            "inspect",
            "-f",
            '{{(index .NetworkSettings.Networks ' + network + ').IPAddress}}',
            container,
        )
        token = command("docker", "exec", container, "printenv", "IMAGE_API_TOKEN")

        def post(path, body, kind):
            req = http.Request(
                "http://" + host + ":14580/v1/assets/" + path,
                data=body,
                headers={"Content-Type": kind, "Authorization": "Bearer " + token},
            )
            with http.build_opener(http.ProxyHandler({})).open(
                req, timeout=45
            ) as response:
                return json.load(response)

        receipt = out.parent / (digest + ".receipt")
        if receipt.exists():
            try:
                check_image(digest)
                return "/i/" + digest
            except HTTPError as err:
                if err.code != 404:
                    raise
        if not receipt.exists() or not receipt.read_text().strip():
            media = post("upload?name=" + digest + ".jpg", data, "image/jpeg")
            if media["sha256"] != digest:
                raise ValueError("upload")
            receipt.write_text(media["id"])
        post(
            receipt.read_text().strip() + "/publish",
            json.dumps(
                {"reference": "edition/" + row["work"] + "/" + row["chapter"]}
            ).encode(),
            "application/json",
        )
    check_image(digest)
    return "/i/" + digest


def match(row):
    return (
        "work="
        + literal(row["work"])
        + " and chapter="
        + literal(row["chapter"])
        + " and version="
        + str(int(row["version"]))
        + " and stage="
        + literal(row["stage"])
    )


def event(row, stage, detail):
    where = match(row)
    payload = literal(json.dumps(detail, ensure_ascii=False)) + "::jsonb"
    sets = (
        "stage="
        + literal(stage)
        + ",updated=now(),issue=null,attempts=0,next_run=now()"
    )
    if stage == "staged":
        sets += ",live=" + payload
    query(
        "with saved as (update discovery.editions set "
        + sets
        + " where "
        + where
        + " returning work,chapter) insert into discovery.edition_log(work,chapter,action,detail) select work,chapter,"
        + literal(stage)
        + ","
        + payload
        + " from saved;"
    )


def failure(row, step, error):
    reason = step + " " + type(error).__name__ + " " + str(error)[:90]
    print(row["work"], row["episode"], reason, flush=True)
    # Transport faults stay on automatic retry. Never unpublish content on a network error.
    query(
        "with failed as (update discovery.editions set attempts=least(attempts+1,12),issue="
        + literal(reason)
        + ",next_run=now()+interval '1 minute'*power(2,least(attempts,7)) where "
        + match(row)
        + " returning work,chapter) insert into discovery.edition_log(work,chapter,action,detail) select work,chapter,'health',jsonb_build_object('problem',"
        + literal(reason)
        + ") from failed;"
    )


def export():
    rows = query(
        "select json_build_object('work',work,'chapter',chapter,'live',live) from discovery.editions where live is not null"
    )
    book = {r["work"] + "/" + r["chapter"]: r["live"] for r in rows}
    data = json.dumps(book, ensure_ascii=False, sort_keys=True)
    if (out / "editions.json").exists() and (out / "editions.json").read_text() == data:
        return
    temp = out / "next.json"
    temp.write_text(data)
    temp.chmod(0o644)
    temp.replace(out / "editions.json")


def require(ok, field):
    if not ok:
        raise ValueError(field)


def verify(row):
    work = row["work"]
    ch = row["chapter"]
    live = row["live"]

    def read(path):
        with get(origin + path) as r:
            return json.load(r)

    api = "/api/v1/knowledge/worlds/" + work
    native = "/ios-data/v1/works/" + work
    chapter = read(api + "/chapters/" + ch)
    require(
        chapter["chapter"]["title"] == live["title"]
        and chapter["guide"]["version"] == row["version"],
        "chapter",
    )
    require(
        any(
            x["slug"] == ch and x.get("image") == live["image"]
            for x in read(api)["chapters"]
        ),
        "list",
    )
    require(
        read("/ios-account/roleplay/" + work + "/" + ch + "/status")["episode"]
        == row["episode"],
        "role",
    )
    detail = read(native + "/chapters/" + ch)
    require(
        detail["guide"]["motive"] == live["guide"]["motive"]
        and live["image"] in detail["chapter"]["image"],
        "native-detail",
    )
    require(
        any(
            x["slug"] == ch and live["image"] in x["image"]
            for s in read(native)["stories"]
            for x in s["chapters"]
        ),
        "native-list",
    )
    with get(origin + "/work/" + work + "/chapter/" + ch) as response:
        require(live["title"] in unescape(response.read().decode()), "SSR")
    try:
        check_image(live["image"][3:])
    except HTTPError as err:
        if (
            err.code != 404
            or live["image"] != "/i/" + row["art"]["digest"]
            or row["art"]["id"] == "existing"
        ):
            raise
        upload(row)


def inspect(row):
    try:
        verify(row)
        if row["stage"] == "staged":
            event(row, "verified", {"version": row["version"]})
            print(row["work"], row["episode"], "verified", flush=True)
        elif row["issue"]:
            query(
                "update discovery.editions set issue=null,attempts=0,next_run=now() where "
                + match(row)
            )
    except Exception as e:
        failure(row, "verify", e)


def run():
    policy = query("select row_to_json(p) from discovery.editorial_policy p")[0]
    if policy["paused"]:
        return
    if "--health" in sys.argv:
        rows = query(
            "select row_to_json(e) from discovery.editions e where stage='verified' and next_run<=now() and (updated>now()-interval '24 hours' or mod(abs(hashtext(work||chapter)::bigint),12)=mod(floor(extract(epoch from now())/1800)::bigint,12))"
        )
        with ThreadPoolExecutor(3) as pool:
            list(pool.map(inspect, rows))
        print("inspected", len(rows))
        return
    rows = query("""select row_to_json(e) from discovery.editions e
        where stage='ready' and next_run<=now() and (pilot or (select rollout from discovery.editorial_policy))
        and exists(select from discovery.tasks t where t.mode='active' and t.id=e.source->>'id'
        and t.value->>'work'=e.work and t.value->>'chapter'=e.chapter and t.value->>'externalEpisodeId'=e.source->>'externalEpisodeId' and t.value->>'japanDate' <= to_char(now() at time zone 'Asia/Shanghai','YYYY-MM-DD')
        and split_part(t.value->>'summary','脚本',1) is not distinct from split_part(e.source->>'summary','脚本',1)
        and (t.value->>'status'='published' or t.value->>'hasCatalogueCopy'='true')) order by updated limit 6""")
    if (
        not policy["rollout"]
        and len(rows) < 3
        and query(
            "select count(*) from discovery.editions where pilot and stage='queued' or pilot and stage='art'"
        )[0]
    ):
        return
    for row in rows:
        try:
            if not all(re.fullmatch("[a-z0-9-]+", row[k]) for k in ("work", "chapter")):
                raise ValueError("slug")
            if (
                not row["quality"]["approved"]
                or min(row["art"]["score"], row["quality"]["score"]) < 80
            ):
                raise ValueError("score")
            c = row["copy"]
            guide = {
                k: c[k]
                for k in (
                    "questions",
                    "recap",
                    "motive",
                    "motiveTitle",
                    "details",
                    "connection",
                    "choices",
                )
                if k in c
            }
            source = row["source"]["sourceUrl"]
            if not re.fullmatch(r"https://bgm.tv/ep/[0-9]+", source):
                source = "https://bgm.tv/ep/" + str(
                    int(row["source"]["externalEpisodeId"])
                )
            guide.update(source=source, version=row["version"])
            with get(origin + "/api/v1/knowledge/worlds/" + row["work"]) as result:
                cards = json.load(result)["chapters"]
            if not any(
                x["slug"] == row["chapter"]
                and x.get("episode") == row["episode"]
                and x.get("read_state") == "readable"
                for x in cards
            ):
                raise ValueError("catalogue")
            for x in cards:
                if x.get("episode") == row["episode"] - 1:
                    guide["previous"] = x["slug"]
                if x.get("episode") == row["episode"] + 1:
                    guide["next"] = x["slug"]
            live = dict(
                guide=guide, title=c["title"], intro=c["intro"], image=upload(row)
            )
            event(row, "staged", live)
            print(row["work"], row["episode"], "staged", flush=True)
        except Exception as e:
            failure(row, "stage", e)
    export()
    if "--stage" in sys.argv:
        return
    waiting = query(
        "select row_to_json(e) from discovery.editions e where stage='staged' and next_run<=now() order by updated limit 8"
    )
    with ThreadPoolExecutor(3) as pool:
        list(pool.map(inspect, waiting))


if __name__ == "__main__":
    run()
