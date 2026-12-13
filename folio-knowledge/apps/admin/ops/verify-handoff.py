"""Check local Knowledge processes before an approved scheduler cutover."""

import argparse
from http.client import HTTPConnection
import json
import os


def request(port, path, *, token="", body=None):
    conn = HTTPConnection("127.0.0.1", port, timeout=5)
    headers = {"Content-Type": "application/json"} if body is not None else {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    try:
        conn.request("POST" if body is not None else "GET", path, json.dumps(body) if body is not None else None, headers)
        response = conn.getresponse()
        return response.status, response.read()
    finally:
        conn.close()


def report(port, path, **kwargs):
    status, body = request(port, path, **kwargs)
    if status != 200:
        raise ValueError(f"{path} 响应 {status}，预期 200")
    return json.loads(body)


def verify(args):
    discovery = os.environ.get("KNOWLEDGE_DISCOVERY_TOKEN", "").strip()
    editor = os.environ.get("KNOWLEDGE_EDITOR_TOKEN", "").strip()
    if not discovery or not editor or discovery == editor:
        raise ValueError("请从私有配置加载两个独立的 Knowledge Ops 令牌")

    inventory_path = "/internal/ops/inventory"
    state = {"work": args.work, "chapter": args.chapter}
    works = report(args.ops_port, inventory_path, token=discovery, body={})["works"]
    if not any(work["work"] == args.work for work in works):
        raise ValueError("追更清单中缺少验收作品")
    report(args.ops_port, "/internal/ops/state", token=editor, body=state)
    if request(args.ops_port, inventory_path, token=editor, body={})[0] not in (401, 403):
        raise ValueError("编辑令牌的采集权限隔离校验失败")
    if request(args.ops_port, "/internal/ops/state", token=discovery, body=state)[0] not in (401, 403):
        raise ValueError("采集令牌的编辑权限隔离校验失败")
    if request(args.content_port, inventory_path, body={})[0] not in (404, 405):
        raise ValueError("共享内容进程暴露了私有路径")

    latest = report(args.content_port, "/api/v1/knowledge/latest-updates?region=cn")
    if not any(
        row["work"] == args.work and row["chapter"] == args.chapter and row["revision"] == args.revision
        for row in latest["items"]
    ):
        raise ValueError("公开列表中未找到验收分集及修订")
    report(args.content_port, f"/api/v1/knowledge/worlds/{args.work}/chapters/{args.chapter}")


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--approved-change", required=True, help="已审核的切换记录编号")
    cli.add_argument("--work", required=True)
    cli.add_argument("--chapter", required=True)
    cli.add_argument("--revision", type=int, required=True)
    cli.add_argument("--ops-port", type=int, default=4325)
    cli.add_argument("--content-port", type=int, default=4324)
    args = cli.parse_args()
    if not args.approved_change.strip() or args.revision < 1:
        cli.exit(2, "请提供切换记录编号和有效修订\n")
    try:
        verify(args)
    except (OSError, TimeoutError):
        cli.exit(1, "校验失败。请检查两个本机 Knowledge 进程的监听端口和数据库连接。\n")
    except (KeyError, TypeError, json.JSONDecodeError):
        cli.exit(1, "校验失败。Knowledge 响应格式不符合预期。\n")
    except ValueError as err:
        cli.exit(1, f"校验失败。{err}\n")
    print(f"切换记录 {args.approved_change} 的本机校验通过。")


if __name__ == "__main__":
    main()
