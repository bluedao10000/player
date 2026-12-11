"""Blind check for a person who knows Cowboy Bebop. No model calls.

    python3 folio-agent/evals/role-dialogue/human_check.py make
    python3 folio-agent/evals/role-dialogue/human_check.py score <answers.json>

`make` writes human-check/check.html (send this, it works offline) and human-check/key.json
(the unblinding key: never send it). `score` writes human-check/report.md.

Material: the dialogues already generated in round-1-run-0N (baseline = commit a09365f0, "v0")
and round-2-run-0N (candidate = working tree after rounds 1 and 2, "v2"). Every version carries
its own earlier turns and all of them answer the same scripted reader lines, so v0 and v2 from
different runs can be paired. The page never names a version.
"""
import json
import random
import secrets
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
outdir = here / 'human-check'
repo = here.parents[2]
fixture = repo / 'folio-knowledge/apps/api/cmd/knowledge-content/testdata/bebop-episode-1.json'
SCENES = {'ask-katerina': '卡特琳娜', 'ask-asimov': '阿西莫夫'}
NAMES = list(SCENES.values())
MASK = '□□'
RUNS = ('01', '02')
SINGLE_TURNS = (2, 5, 7)  # reader lines that do not name the character
VERSIONS = {'v0': 'a09365f0（交接基线）', 'v2': '工作区（第一、二轮改动）'}


def load(run, scene, side):
    return json.loads((here / run / 'raw' / f'{scene}-{side}.json').read_text())


def dialogues():
    d = {}
    for n in RUNS:
        for s in SCENES:
            d['v0', s, n] = load(f'round-1-run-{n}', s, 'baseline')
            d['v2', s, n] = load(f'round-2-run-{n}', s, 'candidate')
    return d


def mask(text):
    for name in NAMES:
        text = text.replace(name, MASK)
    return text


def make():
    rng = random.SystemRandom()
    situations = {s['id']: s['situation'] for s in json.loads(fixture.read_text())['scenes']}
    d = dialogues()
    check = secrets.token_hex(6)
    key = {'check': check, 'versions': VERSIONS, 'pairs': {}, 'singles': {}}

    singles = []
    for (v, s, n), turns in d.items():
        for t in SINGLE_TURNS:
            singles.append((v, s, n, t, turns[t - 1]))
    rng.shuffle(singles)
    page_singles = []
    for i, (v, s, n, t, turn) in enumerate(singles, 1):
        sid = f's{i:02d}'
        key['singles'][sid] = {'version': v, 'scene': s, 'character': SCENES[s], 'run': n, 'turn': t}
        page_singles.append({'id': sid, 'reader': turn['question'], 'reply': mask(turn['answer'])})

    combos = [(s, n) for s in SCENES for n in RUNS]
    rng.shuffle(combos)
    page_pairs = []
    for i, (s, n) in enumerate(combos, 1):
        pid = f'p{i}'
        sides = ['v0', 'v2']
        rng.shuffle(sides)
        key['pairs'][pid] = {'scene': s, 'character': SCENES[s], 'run': n, 'A': sides[0], 'B': sides[1]}
        page_pairs.append({'id': pid, 'character': SCENES[s], 'situation': situations[s],
                           **{side: [{'reader': x['question'], 'reply': x['answer']} for x in d[v, s, n]]
                              for side, v in zip('AB', sides)}})

    outdir.mkdir(exist_ok=True)
    (outdir / 'key.json').write_text(json.dumps(key, ensure_ascii=False, indent=2) + '\n')
    data = json.dumps({'check': check, 'singles': page_singles, 'pairs': page_pairs}, ensure_ascii=False)
    (outdir / 'check.html').write_text(PAGE.replace('__DATA__', data.replace('</', '<\\/')))
    print(outdir / 'check.html')
    print(outdir / 'key.json', '(do not send)')


def score(path):
    key = json.loads((outdir / 'key.json').read_text())
    raw = Path(path).read_text() if path != '-' else sys.stdin.read()
    ans = json.loads(raw)
    if ans.get('check') != key['check']:
        sys.exit(f"answers are for check {ans.get('check')}, key is {key['check']}")
    a = ans.get('answers', {})
    lines = ['# 真人盲评结果', '', f"检查编号 `{key['check']}`。v0 = {VERSIONS['v0']}，v2 = {VERSIONS['v2']}。", '']

    lines += ['## 更愿意接哪一版', '', '| 对 | 人物 | 生成组 | 选择 | 解盲 | 备注 |', '|---|---|---|---|---|---|']
    tally = {}
    for pid, k in key['pairs'].items():
        r = a.get('pairs', {}).get(pid, {})
        c = r.get('choice', '')
        got = k.get(c, {'same': '差不多', 'neither': '两版都不像'}.get(c, '未答'))
        tally[got] = tally.get(got, 0) + 1
        lines.append(f"| {pid} | {k['character']} | {k['run']} | {c or '—'} | {got} | {r.get('note', '').strip()} |")
    lines += ['', '合计：' + '，'.join(f'{x} {n}' for x, n in sorted(tally.items())), '']

    lines += ['## 遮住名字认人（单条回答）', '',
              '| 版本 | 人物 | 认对 | 认错 | 认不出 | 未答 | 想接下一句 |', '|---|---|---|---|---|---|---|']
    for v in VERSIONS:
        for s, name in SCENES.items():
            c = {'right': 0, 'wrong': 0, 'unknown': 0, 'none': 0, 'want': 0, 'n': 0}
            for sid, k in key['singles'].items():
                if k['version'] != v or k['scene'] != s:
                    continue
                r = a.get('singles', {}).get(sid, {})
                g = r.get('guess', '')
                c['n'] += 1
                c['right' if g == name else 'wrong' if g in NAMES else 'unknown' if g == 'unknown' else 'none'] += 1
                c['want'] += r.get('want') == 'yes'
            lines.append(f"| {v} | {name} | {c['right']}/{c['n']} | {c['wrong']} | {c['unknown']} | {c['none']} | {c['want']}/{c['n']} |")
    lines += ['', '## 认人时写下的线索', '', '| 条目 | 版本 | 人物 | 第几轮 | 猜 | 线索 |', '|---|---|---|---|---|---|']
    for sid, k in key['singles'].items():
        r = a.get('singles', {}).get(sid, {})
        if r.get('note', '').strip():
            lines.append(f"| {sid} | {k['version']} | {k['character']} | {k['turn']} | {r.get('guess', '')} | {r['note'].strip()} |")
    lines += ['', '只有四对整段对话，偏好不能算胜率；认人每格 6 条，只作方向参考。']
    (outdir / 'report.md').write_text('\n'.join(lines) + '\n')
    print(outdir / 'report.md')


PAGE = r'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>角色对话盲读</title>
<style>
body{font:16px/1.6 -apple-system,"PingFang SC",sans-serif;max-width:980px;margin:0 auto;padding:16px;color:#222;background:#fafafa}
h1{font-size:22px}h2{font-size:19px;margin-top:40px;border-bottom:1px solid #ddd;padding-bottom:4px}
.card{background:#fff;border:1px solid #e3e3e3;border-radius:8px;padding:12px 14px;margin:12px 0}
.reader{color:#666}.reply{font-size:17px;margin:6px 0 8px}
.opts label{display:inline-block;margin:4px 14px 4px 0;cursor:pointer}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}@media(max-width:700px){.grid{grid-template-columns:1fr}}
.side{background:#f6f6f6;border-radius:6px;padding:8px 10px}.side h3{margin:0 0 6px;font-size:16px}
.turn{margin:6px 0}.turn .r{color:#666;font-size:14px}
input[type=text],textarea{width:100%;box-sizing:border-box;font:inherit;padding:6px;border:1px solid #ccc;border-radius:4px}
.done{border-color:#7bb27b}#bar{position:sticky;top:0;background:#fafafa;padding:6px 0;font-size:14px;color:#555}
button{font:inherit;padding:6px 14px;margin:8px 8px 8px 0}
</style></head><body>
<div id="bar"></div>
<h1>角色对话盲读</h1>
<p>大约十五分钟，没有标准答案。场景是《星际牛仔》第一集，卡特琳娜和阿西莫夫刚走进酒吧，交易还没开始。一位读者以自己的身份站在门口和其中一人说话。下面所有对白都是同人演绎，不是原作台词。</p>
<p>按第一感觉选就好。进度会自动保存在这个浏览器里，关掉再开可以接着做。做完点页面最下面的按钮，把结果发回来。</p>

<h2>第一部分：遮住名字，你觉得是谁？</h2>
<p>每条是某个人物的一句回答，名字遮成了 □□。请选是谁，想不想接下一句。线索可以不填。</p>
<div id="singles"></div>

<h2>第二部分：你更愿意接哪一版？</h2>
<p>同一个人物、同一位读者、同样的七句话，两版回答。请选你更愿意接着聊的一版，也可以选差不多，或者两版都不像这个人物。如果哪句话让你出戏（比如替读者做了决定、说出了这一集之后才知道的事、把读者的动作写成自己的），请在备注里写下来。</p>
<div id="pairs"></div>

<h2>完成</h2>
<p id="left"></p>
<button id="export">生成结果</button><a id="dl" download="folio-check-answers.json"></a>
<p>如果下载不了，把下面框里的文字整段复制发回来也行。</p>
<textarea id="out" rows="6" readonly></textarea>
<script>
const D=__DATA__;
const KEY='folio-check-'+D.check;
let A;try{A=JSON.parse(localStorage.getItem(KEY))}catch(e){}
A=A||{singles:{},pairs:{}};
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const radios=(sec,id,f,opts)=>'<span class="opts">'+opts.map(([v,l])=>
 `<label><input type="radio" name="${sec}-${id}-${f}" value="${v}" data-s="${sec}" data-i="${id}" data-f="${f}"> ${l}</label>`).join('')+'</span>';
document.getElementById('singles').innerHTML=D.singles.map((x,i)=>`<div class="card" id="c-${x.id}">
 <div class="reader">${i+1}. 读者：${esc(x.reader)}</div><div class="reply">□□：${esc(x.reply)}</div>
 <div>是谁：${radios('singles',x.id,'guess',[['卡特琳娜','卡特琳娜'],['阿西莫夫','阿西莫夫'],['unknown','认不出']])}</div>
 <div>想接下一句吗：${radios('singles',x.id,'want',[['yes','想'],['no','不想']])}</div>
 <input type="text" placeholder="哪个词或哪句让你这么想（可不填）" data-s="singles" data-i="${x.id}" data-f="note"></div>`).join('');
const side=(name,turns)=>turns.map((t,i)=>`<div class="turn"><div class="r">${i+1}. 读者：${esc(t.reader)}</div><div>${esc(name)}：${esc(t.reply)}</div></div>`).join('');
document.getElementById('pairs').innerHTML=D.pairs.map((p,i)=>`<div class="card" id="c-${p.id}">
 <div><b>第 ${i+1} 组 · ${esc(p.character)}</b> <span class="reader">${esc(p.situation)}</span></div>
 <div class="grid"><div class="side"><h3>A</h3>${side(p.character,p.A)}</div><div class="side"><h3>B</h3>${side(p.character,p.B)}</div></div>
 <div>更愿意接：${radios('pairs',p.id,'choice',[['A','A'],['B','B'],['same','差不多'],['neither','两版都不像']])}</div>
 <textarea rows="2" placeholder="出戏的句子或别的想法（可不填）" data-s="pairs" data-i="${p.id}" data-f="note"></textarea></div>`).join('');
for(const sec of ['singles','pairs'])for(const [id,r] of Object.entries(A[sec]))for(const [f,v] of Object.entries(r)){
 document.querySelectorAll(`[data-s="${sec}"][data-i="${id}"][data-f="${f}"]`).forEach(el=>{if(el.type==='radio')el.checked=el.value===v;else el.value=v});}
const complete=()=>{const s=D.singles.filter(x=>(A.singles[x.id]||{}).guess&&(A.singles[x.id]||{}).want).map(x=>x.id);
 const p=D.pairs.filter(x=>(A.pairs[x.id]||{}).choice).map(x=>x.id);return[s,p]};
function progress(){const[s,p]=complete();
 document.getElementById('bar').textContent=`第一部分 ${s.length}/${D.singles.length} · 第二部分 ${p.length}/${D.pairs.length}`;
 D.singles.concat(D.pairs).forEach(x=>document.getElementById('c-'+x.id).classList.toggle('done',s.includes(x.id)||p.includes(x.id)));
 document.getElementById('left').textContent=(s.length<D.singles.length||p.length<D.pairs.length)?'还有没选的题，也可以先生成结果，空着的不算。':'都做完了，谢谢！';}
document.addEventListener('change',onEdit);document.addEventListener('input',onEdit);
function onEdit(e){const el=e.target;if(!el.dataset.s)return;if(el.type==='radio'&&!el.checked)return;
 (A[el.dataset.s][el.dataset.i]=A[el.dataset.s][el.dataset.i]||{})[el.dataset.f]=el.value;localStorage.setItem(KEY,JSON.stringify(A));progress();}
document.getElementById('export').onclick=()=>{const txt=JSON.stringify({check:D.check,answers:A});
 document.getElementById('out').value=txt;const a=document.getElementById('dl');
 a.href=URL.createObjectURL(new Blob([txt],{type:'application/json'}));a.textContent='下载结果文件';};
progress();
</script></body></html>
'''

if __name__ == '__main__':
    if len(sys.argv) >= 2 and sys.argv[1] == 'make':
        make()
    elif len(sys.argv) >= 3 and sys.argv[1] == 'score':
        score(sys.argv[2])
    else:
        sys.exit(__doc__)
