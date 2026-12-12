"""Prepare an offline reader ballot and score exported ballots without model calls."""

import argparse
import json
import random
import secrets
import sys
from collections import Counter
from pathlib import Path

from versions import HERE, MASK, SINGLE_TURNS, mask, load_cases, recognition_references, write

LEGACY = HERE / 'human-check'
ZHCN = {
    'title': '角色对话盲读', 'intro': '先熟悉题中作品和人物，答题时按阅读感受选择。虚构改写的对白单独呈现。',
    'singles': '第一部分　认人', 'singlesHelp': '人名和已列入词表的情节词用 □□ 遮住。请把回答与相同作品的声音参考配对，并注明判断有没有借助残留情节词。',
    'references': '人物的说话参考',
    'pairs': '第二部分　更愿意接哪版', 'pairsHelp': '每组里，同一个人物回答读者的同一组话。请选择更想接的一版，记下任何令你出戏的原句。',
    'reader': '读者', 'guess': '你觉得是谁', 'unknown': '认不出', 'want': '想接下一句吗', 'topicCue': '靠剧情细节或身份用语猜的吗',
    'yes': '是', 'no': '否', 'cue': '让你认出来的说话习惯或措辞', 'choose': '更想接', 'same': '差不多',
    'neither': '两版都不像', 'note': '出戏的句子或别的想法', 'export': '下载结果', 'copy': '也可以把下面的内容复制发回。',
    'offline': '本地工具链示例。这里的对白是固定的测试数据，答卷仅用于验证记分流程。',
}
EN = {
    'title': 'Blind dialogue reading', 'intro': 'Familiarize yourself with the stories and characters before starting. Each excerpt is an imagined exchange.',
    'singles': 'Part 1 · Recognize the voice', 'singlesHelp': '□□ covers names and selected plot words. Match the reply to a voice reference from the same work. Flag any remaining plot cues that helped.',
    'references': 'Character voice references',
    'pairs': 'Part 2 · Choose a conversation', 'pairsHelp': 'Each pair uses the same character and reader messages. Pick the version you would continue and quote any reply that broke immersion.',
    'reader': 'Reader', 'guess': 'Who is speaking?', 'unknown': "Can't tell", 'want': 'Would you reply?', 'topicCue': 'Did a plot detail or role-specific term help?',
    'yes': 'Yes', 'no': 'No', 'cue': 'What in the wording gave you a clue?', 'choose': 'I would continue', 'same': 'About the same',
    'neither': 'Neither feels right', 'note': 'Any lines that broke immersion?', 'export': 'Download answers', 'copy': 'You can also send back the text below.',
    'offline': 'Toolchain smoke test. These lines come from a local stub, and responses only exercise ballot scoring.',
}


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def legacy_packets():
    fixtures = load_cases('bebop', 1)
    pairs, singles = {}, {}
    key = {'pairs': {}, 'singles': {}}
    rng = random.SystemRandom()
    single_items = []
    for run in ('01', '02'):
        for scene_id, case in fixtures.items():
            scene = case['scene']
            options = [item['scene']['characterName'] for item in fixtures.values()]
            replies = {
                version: read(HERE / f'round-{round_id}-run-{run}' / 'raw' / f'{scene_id}-{side}.json')
                for version, round_id, side in [('v0', 1, 'baseline'), ('v2', 2, 'candidate')]
            }
            order = list(replies)
            rng.shuffle(order)
            pid = f'p{len(pairs) + 1:02}'
            pairs[pid] = {'character': scene['characterName'], 'locale': case['locale'], 'work': case['title'],
                          'episode': case['episode'], 'situation': scene['situation'],
                          **{side: [{'reader': item['question'], 'character': item['answer']} for item in replies[v]]
                             for side, v in zip('AB', order)}}
            key['pairs'][pid] = {'A': order[0], 'B': order[1], 'character': scene['characterName'], 'run': run,
                                 'scene': scene_id, 'locale': case['locale'], 'work': case['work']}
            for v, dialogue in replies.items():
                for turn in SINGLE_TURNS:
                    item = dialogue[turn - 1]
                    single_items.append((
                        {'locale': case['locale'], 'work': case['title'], 'options': options,
                         'references': recognition_references(case),
                         'reader': mask(item['question'], case), 'reply': mask(item['answer'], case)},
                        {'character': scene['characterName'], 'version': v, 'turn': turn, 'scene': scene_id,
                         'locale': case['locale'], 'work': case['work'], 'run': run},
                    ))
    rng.shuffle(single_items)
    for i, (item, meta) in enumerate(single_items, 1):
        sid = f's{i:02}'
        singles[sid], key['singles'][sid] = item, meta
    key['versions'] = {'v0': 'a09365f0', 'v2': '第一轮和第二轮后的工作区版本'}
    return pairs, singles, key


def make(run, out, locale, allow_offline):
    offline = False
    if run:
        versions = read(run / 'versions.json')
        offline = versions['offline']
        if offline and not allow_offline:
            sys.exit('This run has synthetic answers. Pass --allow-offline only to test the form.')
        pairs, singles = read(run / 'packet.json'), read(run / 'recognition.json')
        assignment = read(run / 'assignment.json')
        key = {'pairs': assignment['pairs'], 'singles': assignment['recognition'],
               'versions': {name: versions[name] for name in ('baseline', 'candidate')},
               'fixtures': {name: {field: value for field, value in item.items() if field != 'questions'}
                            for name, item in versions['script'].items()}}
    else:
        pairs, singles, key = legacy_packets()
    if locale:
        pairs = {id_: item for id_, item in pairs.items() if item['locale'] == locale}
        singles = {id_: item for id_, item in singles.items() if item['locale'] == locale}
    if not pairs or not singles:
        sys.exit(f'No anonymized items for {locale}.')
    key['check'] = secrets.token_hex(6)
    key['offline'] = offline
    key['pairs'] = {id_: key['pairs'][id_] for id_ in pairs}
    key['singles'] = {id_: {**key['singles'][id_], 'options': item['options']} for id_, item in singles.items()}
    page_singles = [{field: value for field, value in item.items() if field != 'references'} | {'id': id_}
                    for id_, item in singles.items()]
    references = {item['work']: item.get('references', {}) for item in singles.values()}
    # Keep private review notes and version metadata out of the shareable page.
    page_pairs = [{field: item[field] for field in ('character', 'locale', 'work', 'episode', 'situation', 'A', 'B')}
                  | {'id': id_} for id_, item in pairs.items()]
    locales = {item['locale'] for item in page_singles}
    language = 'en' if locales == {'en'} else 'zh-CN'
    data = {'check': key['check'], 'offline': offline, 'singles': page_singles, 'pairs': page_pairs,
            'copy': EN if language == 'en' else ZHCN, 'mask': MASK, 'references': references}
    out.mkdir(parents=True, exist_ok=not bool(run))
    write(out / 'key.json', key)
    content = json.dumps(data, ensure_ascii=False).replace('</', '<\\/')
    page = PAGE.replace('__LANG__', language).replace('__DATA__', content)
    (out / 'check.html').write_text(page, encoding='utf-8')
    print(out / 'check.html')


def cell(value):
    return str(value).replace('|', '&#124;').replace('\n', ' ').strip()


def score(answer, key_path, report):
    key = read(key_path)
    ans = json.load(sys.stdin) if answer == '-' else read(Path(answer))
    if ans.get('check') != key['check']:
        sys.exit('This ballot and unblinding key are from different checks.')
    data = ans.get('answers', {})
    lines = ['# 真人盲读', '']
    if key.get('offline'):
        lines += ['这份答卷只演练工具链，原始对白来自本地桩。', '']
    lines += [f"检查编号 `{key['check']}`。", '',
              '| 语言 | 场景 | 偏好 | 备注 |', '|---|---|---|---|']
    prefs = Counter()
    for pid, meta in key['pairs'].items():
        item = data.get('pairs', {}).get(pid, {})
        choice = item.get('choice', '')
        vote = {side: meta[side] for side in 'AB'}.get(choice, choice if choice in {'same', 'neither'} else '未答')
        prefs[vote] += 1
        lines.append(f'| {meta.get("locale", "zh-CN")} | {meta["character"]} | {vote} | {cell(item.get("note", ""))} |')
    lines += ['', '偏好合计 ' + '，'.join(f'{name} {n}' for name, n in sorted(prefs.items())), '',
              '| 语言 | 人物 | 版本 | 正确 | 错误 | 认不出 | 未答 | 想接 | 有情节线索 | 排除情节线索后正确 / 已答 |',
              '|---|---|---|---:|---:|---:|---:|---:|---:|---:|']
    counts = {}
    clues = []
    for sid, meta in key['singles'].items():
        item = data.get('singles', {}).get(sid, {})
        guess = item.get('guess', '')
        compact = (meta.get('locale', 'zh-CN'), meta['character'], meta['version'])
        tally = counts.setdefault(compact, Counter())
        bucket = 'right' if guess == meta.get('answer', meta['character']) else 'unknown' if guess == 'unknown' else 'wrong' if guess else 'none'
        tally[bucket] += 1
        if guess and item.get('topicCue') == 'no':
            tally['topic_free'] += 1
            tally['topic_free_right'] += bucket == 'right'
        tally['want'] += item.get('want') == 'yes'
        tally['topic'] += item.get('topicCue') == 'yes'
        if item.get('note'):
            clues.append(f"| {sid} | {meta['character']} | {meta['version']} | {meta['turn']} | {cell(guess)} | {cell(item['note'])} |")
    for (language, name, version), tally in sorted(counts.items()):
        numbers = ' | '.join(str(tally[label]) for label in ('right', 'wrong', 'unknown', 'none', 'want', 'topic'))
        lines.append(f'| {language} | {name} | {version} | {numbers} | {tally["topic_free_right"]} / {tally["topic_free"]} |')
    if clues:
        lines += ['', '| 条目 | 人物 | 版本 | 回合 | 猜测 | 线索 |', '|---|---|---|---:|---|---|', *clues]
    lines += ['', '同一段对话的条目共享上下文。单份答卷适合查看具体句子与判断线索。']
    report.write_text('\n'.join(lines) + '\n', encoding='utf-8')
    print(report)


PAGE = r'''<!doctype html>
<html lang="__LANG__">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title></title>
<style>
body{font:16px/1.6 system-ui,sans-serif;max-width:980px;margin:0 auto;padding:16px;background:#fafafa;color:#222}
h1{font-size:1.5em}h2{font-size:1.2em}.card{background:white;border:1px solid #ddd;border-radius:8px;padding:12px;margin:12px 0}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}@media(max-width:700px){.grid{grid-template-columns:1fr}}
.side{background:#f6f6f6;border-radius:6px;padding:10px}.reader{color:#555}
fieldset{border:0;padding:4px 0;margin:0}label{display:inline-block;margin-right:12px;cursor:pointer}
textarea,input[type=text]{width:100%;box-sizing:border-box;font:inherit;padding:6px}#bar{position:sticky;top:0;background:#fafafa;padding:6px}
</style>
</head>
<body>
<div id="bar" aria-live="polite"></div>
<h1 id="title"></h1><p id="intro"></p><p id="offline" hidden></p>
<h2 id="singles-title"></h2><p id="singles-help"></p><div id="references"></div><div id="singles"></div>
<h2 id="pairs-title"></h2><p id="pairs-help"></p><div id="pairs"></div>
<button id="export" type="button"></button><p id="copy"></p><textarea id="output" rows="4" readonly></textarea>
<script>
const data=__DATA__, copy=data.copy;
const get=id=>document.getElementById(id);
const escape=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const key='folio-voice-'+data.check;
const answers={singles:{},pairs:{}};
try{Object.assign(answers,JSON.parse(localStorage.getItem(key))||{})}catch{}
document.title=copy.title;
for(const [id,label] of Object.entries({title:'title',intro:'intro',offline:'offline','singles-title':'singles',
 'singles-help':'singlesHelp','pairs-title':'pairs','pairs-help':'pairsHelp',export:'export',copy:'copy'})){
 get(id).textContent=copy[label];
}
get('offline').hidden=!data.offline;
const attr=(section,id,field)=>`data-section="${section}" data-id="${id}" data-field="${field}"`;
function radio(section,id,field,legend,options){
 return `<fieldset><legend>${escape(legend)}</legend>${options.map(([value,name])=>
   `<label><input type="radio" name="${section}-${id}-${field}" value="${escape(value)}" ${attr(section,id,field)}> ${escape(name)}</label>`
 ).join('')}</fieldset>`;
}
const binary=[['yes',copy.yes],['no',copy.no]];
get('references').innerHTML=Object.entries(data.references).map(([work,refs])=>
 `<details class="card"><summary>${escape(copy.references)} · ${escape(work)}</summary>${Object.entries(refs).map(([name,lines])=>
   `<p><strong>${escape(name)}</strong><br>${lines.map(escape).join('<br>')}</p>`
 ).join('')}</details>`).join('');
get('singles').innerHTML=data.singles.map(item=>`<article class="card" lang="${escape(item.locale)}">
 <strong>${escape(item.work)}</strong><div class="reader">${escape(copy.reader)} · ${escape(item.reader)}</div>
 <div>${escape(data.mask)} · ${escape(item.reply)}</div>
 ${radio('singles',item.id,'guess',copy.guess,[...item.options.map(name=>[name,name]),['unknown',copy.unknown]])}
 ${radio('singles',item.id,'want',copy.want,binary)}
 ${radio('singles',item.id,'topicCue',copy.topicCue,binary)}
 <input type="text" aria-label="${escape(copy.cue)}" placeholder="${escape(copy.cue)}" ${attr('singles',item.id,'note')}>
 </article>`).join('');
const showSide=(side,turns)=>`<section class="side"><strong>${side}</strong>${turns.map(turn=>
 `<div class="reader">${escape(copy.reader)} · ${escape(turn.reader)}</div><div>${escape(turn.character)}</div>`
).join('')}</section>`;
get('pairs').innerHTML=data.pairs.map(item=>`<article class="card" lang="${escape(item.locale)}">
 <strong>${escape(item.work)} · ${escape(item.character)}</strong><p>${escape(item.situation)}</p>
 <div class="grid">${showSide('A',item.A)}${showSide('B',item.B)}</div>
 ${radio('pairs',item.id,'choice',copy.choose,[['A','A'],['B','B'],['same',copy.same],['neither',copy.neither]])}
 <textarea rows="2" aria-label="${escape(copy.note)}" placeholder="${escape(copy.note)}" ${attr('pairs',item.id,'note')}></textarea>
 </article>`).join('');
function progress(){
 const singles=data.singles.filter(item=>answers.singles[item.id]?.guess).length;
 const pairs=data.pairs.filter(item=>answers.pairs[item.id]?.choice).length;
 get('bar').textContent=`${copy.singles} ${singles}/${data.singles.length} · ${copy.pairs} ${pairs}/${data.pairs.length}`;
}
for(const input of document.querySelectorAll('[data-section]')){
 const {section,id,field}=input.dataset;
 const value=answers[section][id]?.[field];
 if(input.type==='radio')input.checked=value===input.value;else input.value=value||'';
 input.addEventListener('input',()=>{
   (answers[section][id]??={})[field]=input.value;
   try{localStorage.setItem(key,JSON.stringify(answers))}catch{}
   progress();
 });
}
get('export').onclick=()=>{
 const content=JSON.stringify({check:data.check,answers});
 get('output').value=content;
 const anchor=document.createElement('a');
 anchor.href=URL.createObjectURL(new Blob([content],{type:'application/json'}));
 anchor.download='folio-reader-ballot.json';
 anchor.click();
 setTimeout(()=>URL.revokeObjectURL(anchor.href),1000);
};
progress();
</script>
</body></html>
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    build = commands.add_parser('make')
    build.add_argument('run', type=Path, nargs='?', help='output directory from versions.py')
    build.add_argument('--out', type=Path)
    build.add_argument('--locale', choices=('zh-CN', 'en'))
    build.add_argument('--allow-offline', action='store_true')
    results = commands.add_parser('score')
    results.add_argument('answer')
    results.add_argument('--key', type=Path, default=LEGACY / 'key.json')
    results.add_argument('--report', type=Path)
    args = parser.parse_args()
    if args.command == 'make':
        out = args.out or (args.run / 'human-check' if args.run else LEGACY)
        make(args.run, out, args.locale, args.allow_offline)
    else:
        score(args.answer, args.key, args.report or args.key.with_name('report.md'))


if __name__ == '__main__':
    main()
