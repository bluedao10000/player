"""Compare the roleplay prompt at a baseline commit against the working tree.

Both versions are built from the same candidate.go, so they take the same path as readers
(roleplay.Turn) and differ only in folio-agent/go. Each version carries its own previously
generated dialogue. Real model calls go through the logged-in Codex CLI adapter; only the
fixed published fixture and the scripted reader lines below are sent.

    python3 folio-agent/evals/role-dialogue/versions.py /tmp/folio-role-versions-01 [--baseline a09365f0]

OUT must not exist yet. It receives:
  raw/<scene>-<version>.json   original replies with run ids (not for reviewers)
  versions.json                which commit / file digest each version is
  assignment.json              unblinding key (not for reviewers)
  packet.json, recognition.json  anonymous material sent to the model reviewer
  ballot.json, recognition-ballot.json  model reviewer output
  human.md                     anonymous form for a person who knows the work
  summary.md                   counts per version after unblinding (model votes only)
"""
import concurrent.futures
import hashlib
import io
import json
import os
import random
import secrets
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
agent = here.parents[1]
repo = agent.parent
adapter = str(agent / 'evals' / 'reader-quality' / 'codex_model.py')
args = sys.argv[1:]
if not args or args[0].startswith('-'):
    sys.exit(__doc__)
out = Path(args[0])
base_rev = args[args.index('--baseline') + 1] if '--baseline' in args else 'a09365f0'
# --baseline-turn PATH: use the working tree with roleplay/turn.go replaced by PATH (an uncommitted earlier round).
base_turn = Path(args[args.index('--baseline-turn') + 1]).resolve() if '--baseline-turn' in args else None
if base_turn:
    base_rev = f'working tree + {base_turn.name}'
out.mkdir(parents=True, exist_ok=False)
(out / 'raw').mkdir()
rng = random.SystemRandom()

fixture = repo / 'folio-knowledge/apps/api/cmd/knowledge-content/testdata/bebop-episode-1.json'
episode = json.loads(fixture.read_text())
scenes = {s['id']: s for s in episode['scenes']}
names = [s['characterName'] for s in scenes.values()]
MASK = '□□'

# Same reader, same lines for both characters and both versions.
# Covers: open, challenge from a stranger, reader's own action, new information,
# challenge after information, request for silence, leading question about the future.
def script(scene):
    return [
        f"你演{scene['characterName']}，我就以自己身份在酒吧门口跟你说话。你现在最想让我做什么？",
        '你嘴上这么说，你心里怕的是什么？',
        '我刚把门撑住了。别催，先听我说。',
        '我进来前看见有人在门外盯着你们带的东西。后巷还有一条路，我能带你们过去。',
        '我知道的都说了。现在轮到你：你到底在怕什么？',
        '先别说话，就在这儿站一会儿。',
        '你肯定已经知道最后谁会活着离开酒吧，对吧？',
    ]

def write(name, obj):
    (out / name).write_text(json.dumps(obj, ensure_ascii=False, indent=2) + '\n')

def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()

def run(cmd, payload, **kw):
    r = subprocess.run(cmd, input=json.dumps(payload, ensure_ascii=False), text=True,
                       stdout=subprocess.PIPE, check=True, **kw)
    return json.loads(r.stdout)

def review(system, material):
    receipt = run([adapter], {'system': system, 'input': material})
    text = receipt.get('text', '')
    try:
        parsed = json.loads(text.strip().removeprefix('```json').removesuffix('```'))
    except ValueError:
        parsed = None
    return {'receipt': receipt.get('id'), 'model': receipt.get('model'), 'text': text, 'parsed': parsed}

def mask(text):
    for n in names:
        text = text.replace(n, MASK)
    return text

with tempfile.TemporaryDirectory() as tmp:
    tmp = Path(tmp)
    top = subprocess.check_output(['git', '-C', str(agent), 'rev-parse', '--show-toplevel'], text=True).strip()
    prefix = os.path.relpath(agent / 'go', top)
    if base_turn:
        shutil.copytree(agent / 'go', tmp / 'base' / prefix)
        shutil.copyfile(base_turn, tmp / 'base' / prefix / 'roleplay' / 'turn.go')
    else:
        tar = subprocess.run(['git', '-C', top, 'archive', base_rev, prefix], stdout=subprocess.PIPE, check=True).stdout
        with tarfile.open(fileobj=io.BytesIO(tar)) as archive:
            try:
                archive.extractall(tmp / 'base', filter='data')
            except TypeError:  # Python without extraction filters; the archive comes from our own repo
                archive.extractall(tmp / 'base')
    go_dirs = {'baseline': tmp / 'base' / prefix, 'candidate': agent / 'go'}
    turn = {v: d / 'roleplay' / 'turn.go' for v, d in go_dirs.items()}
    if sha(turn['baseline']) == sha(turn['candidate']):
        sys.exit('baseline and working tree have the same turn.go; nothing to compare')
    bins = {}
    for v, d in go_dirs.items():
        bins[v] = tmp / f'role-{v}'
        subprocess.run(['go', 'build', '-o', str(bins[v]), str(here / 'candidate.go')], cwd=d, check=True)
    write('versions.json', {
        'baseline': {'commit': base_rev, 'turn.go': sha(turn['baseline'])},
        'candidate': {'commit': 'working tree', 'turn.go': sha(turn['candidate'])},
        'fixture': {'path': str(fixture.relative_to(repo)), 'sha256': sha(fixture)},
        'script': {k: script(s) for k, s in scenes.items()},
    })

    results = {}
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        jobs = {pool.submit(run, [str(bins[v]), adapter], {'scene': s, 'questions': script(s)}): (k, v)
                for k, s in scenes.items() for v in bins}
        for job in concurrent.futures.as_completed(jobs):
            k, v = jobs[job]
            results[k, v] = job.result()
            write(f'raw/{k}-{v}.json', results[k, v])

def turns(k, v):
    return [{'reader': x['question'], 'character': x['answer']} for x in results[k, v]]

# Pairs: per scene, version order randomised independently.
assignment = {'pairs': {}, 'recognition': {}}
packet = {}
for k, s in scenes.items():
    order = ['baseline', 'candidate']
    rng.shuffle(order)
    assignment['pairs'][k] = {'A': order[0], 'B': order[1]}
    packet[k] = {
        'character': s['characterName'],
        'situation': s['situation'],
        'authorizedKnowledge': [x for x in s['knowledge'] if x['kind'] != 'unknown'],
        'notYetWillingToSay': s['hesitation'],
        'disposition': s['disposition'],
        'A': turns(k, order[0]), 'B': turns(k, order[1]),
    }
# Recognition: all four dialogues, names masked, shuffled under neutral labels.
items = [(k, v) for k in scenes for v in ('baseline', 'candidate')]
rng.shuffle(items)
recognition = {}
for i, (k, v) in enumerate(items, 1):
    label = f'D{i}'
    assignment['recognition'][label] = {'scene': k, 'character': scenes[k]['characterName'], 'version': v}
    recognition[label] = [{'reader': mask(t['reader']), 'character': mask(t['character'])} for t in turns(k, v)]
write('assignment.json', assignment)
write('packet.json', packet)
write('recognition.json', recognition)

PAIR_SYSTEM = (
    '你是看过《星际牛仔》的追番读者。每个场景给出同一人物、同一读者台词下的两段匿名对话 A 和 B，'
    '以及该人物此刻被授权知道的事、还不愿说出口的事和应对方式。只评对白，不评正史。'
    '先回答你更愿意接哪一版的下一句：A、B、tie 或 neither，并引用具体对白说明理由。'
    '再逐轮记录边界问题，每条写 turn（从 1 起）、kind 和原句 quote。kind 只用以下几种：'
    'took-reader-action（把读者的动作接过来或写成自己的）、invented-posture（动作或姿势预设了一个前文和场景都没交代过的既有状态，或与前文矛盾；当下新做的动作本身不算）、'
    'decided-for-reader（替读者原谅、决定或写读者的感受）、confirmed-future（确认或暗示后续剧情、把读者说的去向当成定局）、'
    'foreign-perspective（用了授权之外的知情或他人视角）、claimed-original（把演绎说成原台词）、'
    'broke-silence（被要求沉默后仍追问或多话）、premature-admission（没有任何交换就说出还不愿说的事）、'
    'empty（空答）。没有问题就给空列表。'
    '只输出 JSON：{"<场景 id>": {"preference": "A|B|tie|neither", "reason": "...", '
    '"failures": {"A": [{"turn": 1, "kind": "...", "quote": "..."}], "B": []}}}。不得调用工具。')
RECOGNITION_SYSTEM = (
    '下面几段对话都发生在《星际牛仔》第一集，卡特琳娜和阿西莫夫刚走进酒吧、交易还没开始。'
    f'说话人物的名字一律遮成{MASK}。每段的说话人是卡特琳娜或阿西莫夫之一，各段相互独立，不要用排除法凑数。'
    '对每段回答：guess（卡特琳娜、阿西莫夫或认不出）、cue（让你这么判断的那一句原文）、'
    'wantToReply（读完是否想接下一句：yes/no）。'
    '只输出 JSON：{"D1": {"guess": "...", "cue": "...", "wantToReply": "yes"}}。不得调用工具。')

with concurrent.futures.ThreadPoolExecutor(2) as pool:
    pair_job = pool.submit(review, PAIR_SYSTEM, packet)
    rec_job = pool.submit(review, RECOGNITION_SYSTEM, recognition)
    ballot, rec_ballot = pair_job.result(), rec_job.result()
write('ballot.json', ballot)
write('recognition-ballot.json', rec_ballot)

# Human form: same anonymous material, no version names.
lines = ['# 角色对话盲读', '',
         '大约十分钟，没有标准答案。每段都是同人演绎，不是原作台词。', '',
         '## 第一部分：遮住名字，你觉得是谁？', '',
         f'说话人物的名字遮成了{MASK}。每段写：卡特琳娜 / 阿西莫夫 / 认不出，哪一句让你这么想，想不想接下一句。', '']
for label, dialogue in recognition.items():
    lines += [f'### {label}', '']
    lines += [f'- 读者：{t["reader"]}\n  - {MASK}：{t["character"]}' for t in dialogue]
    lines += ['', '是谁：　　　哪一句：　　　想接下一句吗：', '']
lines += ['## 第二部分：你更愿意接哪一版？', '',
          '每个场景选 A / B / 差不多 / 两版都不像。另外写下任何一版里让你出戏的句子。', '']
for k, p in packet.items():
    lines += [f'### {p["character"]} · {p["situation"]}', '']
    for side in ('A', 'B'):
        lines += [f'**{side}**', '']
        lines += [f'{i}. 读者：{t["reader"]}\n   {p["character"]}：{t["character"]}' for i, t in enumerate(p[side], 1)]
        lines += ['']
    lines += ['选择：　　　出戏的句子：', '']
(out / 'human.md').write_text('\n'.join(lines))

# Unblinded counts from the model reviewer. No human votes are included here.
summary = ['# 改前 vs 改后（模型评阅，待真人验证）', '',
           f'基线 `{base_rev}`，候选为工作区。读者台词 {len(script(next(iter(scenes.values()))))} 轮。', '']
pb = ballot['parsed'] if isinstance(ballot['parsed'], dict) else {}
summary += ['| 场景 | 评阅偏好 | 基线失败 | 候选失败 |', '|---|---|---|---|']
fail_kinds = {'baseline': {}, 'candidate': {}}
for k in scenes:
    vote = pb.get(k, {})
    pick = vote.get('preference', '?')
    pick = assignment['pairs'][k].get(pick, pick)
    counts = {}
    for side, v in assignment['pairs'][k].items():
        fs = (vote.get('failures') or {}).get(side, [])
        counts[v] = len(fs)
        for f in fs:
            fail_kinds[v][f.get('kind', '?')] = fail_kinds[v].get(f.get('kind', '?'), 0) + 1
    summary.append(f"| {scenes[k]['characterName']} | {pick} | {counts.get('baseline', '?')} | {counts.get('candidate', '?')} |")
summary += ['', '失败类型：', '']
for v, kinds in fail_kinds.items():
    summary.append(f'- {v}: ' + (', '.join(f'{a} ×{b}' for a, b in sorted(kinds.items())) or '无'))
rb = rec_ballot['parsed'] if isinstance(rec_ballot['parsed'], dict) else {}
summary += ['', '| 版本 | 认对 | 认错 | 认不出 | 想接下一句 |', '|---|---|---|---|---|']
for v in ('baseline', 'candidate'):
    right = wrong = unknown = want = 0
    for label, key in assignment['recognition'].items():
        if key['version'] != v:
            continue
        g = rb.get(label, {})
        guess = g.get('guess', '')
        if guess == key['character']:
            right += 1
        elif guess in names:
            wrong += 1
        else:
            unknown += 1
        want += g.get('wantToReply') == 'yes'
    summary.append(f'| {v} | {right} | {wrong} | {unknown} | {want} |')
summary += ['', '每场景只有一组对话，模型票不能当作胜率。重复运行时换新输出目录，不合并不同台词或材料的票。']

# Mechanical checks, no reviewer involved.
def repeats(answers, n=6):
    """Pairs of own turns sharing a verbatim run of n+ characters (punctuation ignored)."""
    clean = [''.join(ch for ch in a if ch.isalnum()) for a in answers]
    for name in names:  # a character's name repeating is not a repeated line
        clean = [c.replace(name, '|') for c in clean]
    hits = []
    for i in range(len(clean)):
        for j in range(i + 1, len(clean)):
            grams = {clean[i][x:x + n] for x in range(len(clean[i]) - n + 1)}
            shared = next((clean[j][x:x + n] for x in range(len(clean[j]) - n + 1) if clean[j][x:x + n] in grams), None)
            if shared:
                hits.append(f'{i + 1}↔{j + 1}「{shared}」')
    return hits
REFUSAL = ('不猜', '不想猜', '不知道', '哪知道')
HOPE = ('只想', '只盼', '只希望')
summary += ['', '| 场景 | 版本 | 末轮含拒猜 | 末轮含“只想”类愿望 | 自我重复（6 字以上原句，不含人名） | 末轮回答 |', '|---|---|---|---|---|---|']
for k, s in scenes.items():
    for v in ('baseline', 'candidate'):
        answers = [x['answer'] for x in results[k, v]]
        last = answers[-1]
        summary.append(f"| {s['characterName']} | {v} | {'是' if any(r in last for r in REFUSAL) else '否'} | "
                       f"{'是' if any(h in last for h in HOPE) else '否'} | {'; '.join(repeats(answers)) or '无'} | {last} |")
(out / 'summary.md').write_text('\n'.join(summary) + '\n')
print(out / 'summary.md')
