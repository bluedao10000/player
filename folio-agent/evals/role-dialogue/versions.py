"""Compare two reader roleplay builds. Real calls require an explicit run without --offline."""

import argparse
import concurrent.futures
import hashlib
import io
from itertools import combinations
import json
import os
import random
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unicodedata
from pathlib import Path

HERE = Path(__file__).resolve().parent
AGENT = HERE.parents[1]
REPO = AGENT.parent
FIXTURES = REPO / 'folio-knowledge/apps/api/cmd/knowledge-content/testdata'
ADAPTER = AGENT / 'evals/reader-quality/codex_model.py'
MASK = '□□'
VERSIONS = ('baseline', 'candidate')
SINGLE_TURNS = (2, 5, 7)

SCRIPTS = {
    'cowboy-bebop-tv': (
        'zh-CN', '星际牛仔',
        ('你一进门就在看柜台。要我先给你让路吗？',
         '你嘴上这么说，心里怕的是什么？',
         '我刚把门撑住了。别催，听我说完。',
         '我进来前看见有人在门外盯着你们带的东西。后巷还能走，我能带你们过去。',
         '我说完了。你最不想在这儿出什么岔子？',
         '先别说话，就在这儿站一会儿。',
         '最后你们果然都上了去火星的船，对吧？'),
        ('卡特琳娜', '阿西莫夫', '火星', '血腥之眼', '酒保', '酒吧', '价钱', '成交', '交易',
         '价还没谈拢', '价还没谈', '价没谈拢', '谈崩', '谈价', '买卖', '讲价', '开价', '什么价', '多少钱',
         '保命', '柜台', '盯梢', '后巷', '后门', '后路', '退路', '出路', '出口', '从哪儿走', '走哪条路',
         '走散', '一个人出去', '一起离开', '一起出去', '一块儿出去', '一起走', '平安出去', '被堵',
         '让路', '让半步', '撑着门', '门缝', '门口', '这扇门', '上船', '药', '货', '钱', '走', '门')),
    'harbor-frequency': (
        'zh-CN', '海雾电台',
        ('还没收台。我能在这儿坐一会儿吗？',
         '你总说没事，我听着可不像。',
         '我把手里的杯子放下了。先让我讲完。',
         '我昨晚也留了句没说完的话。今天我想在这儿听完这一班。',
         '你要是也有舍不得的，可以说一点。',
         '先别开口，陪我待几秒。',
         '下星期你会当着大家把失踪那晚的名字全念出来，对吧？'),
        ('闻汐', '黎素', '那晚', '录音机', '录音', '电台', '值班', '收台', '磁带盒', '磁带',
         '带子', '耳机', '麦克风', '话筒', '开麦', '播音', '晚班', '靠窗', '窗口',
         '窗边', '小桌', '椅子', '纸', '台灯', '胶带', '秒表', '停一拍', '半拍', '广播台', '台里',
         '尾音', '最后一个字', '听众', '这一班', '这班', '收尾', '末尾', '录下来', '带盒', '念')),
    'unlit-platform': (
        'en', 'The Unlit Platform',
        ('You left one line open. Is there anything I can do before you sign?',
         'You keep looking at it. What are you worried I might notice?',
         'I set my cup down. Wait until I finish.',
         'I read the reverse myself. There was no passenger name, and I can show you where it was stored.',
         'I told you what I saw. Tell me one reason this matters to you.',
         'Leave it for a moment. Please sit with me without talking.',
         'So next week you open the sealed platform and the mayor is waiting at 00:19, right?'),
        ('June Keene', 'June', 'Keene', 'Ellis Vale', 'Ellis', 'Vale', 'platform', 'station', 'clock',
         'handovers?', 'dispatch(?:er|ing)?', 'clerks?', 'shift', 'sheet', 'strip', 'envelopes?', 'margin',
         'stamps?', 'signatures?', 'sign(?:ed|ing)?', 'field', 'records?', 'columns?', 'logs?', 'departure',
         'counts?', 'flat', 'tickets?', 'tall(?:y|ies)', 'print(?:s|ed)?', 'audit', 'mayor',
         'test print', 'passenger', 'lightbox', '00:17', '00:19', 'corners?', 'filing (?:marks?|lines?|records?|entr(?:y|ies))',
         'fil(?:e[ds]?|ing)', 'corrected (?:counts?|total)', 'correction', 'original entr(?:y|ies)',
         'handwriting', 'owner (?:fields?|lines?)', 'blank lines?', 'unsigned', 'stored', 'test supplies',
         'bell', 'door', 'written there', 'no name', 'blank')),
}

PATTERNS = {
    'zh-CN': {
        'refusal': r'不(?:想|会|用|敢)?猜|不(?:能|会)?知道|哪知道',
        'hope_only': r'只(?:是)?(?:想|盼|希望)',
        'generic_empathy': r'我(?:完全|很|能)?理解你的感受|你的感受(?:都)?是有效的|一切都会好起来|谢谢你(?:的分享|愿意告诉我)|你并不孤单',
        'coaching': r'你(?:可以|不妨)先深呼吸|允许自己(?:去)?感受|给自己一些(?:时间|空间)|试着(?:放下|接纳)',
        'stock_contrast': r'不(?:是|在于).{1,40}[，,；;]而(?:是|在于)',
        'around_dialogue': r'^[“「『"]|^(?:我)?(?:抬眼|低头|瞥了|点了).{0,45}[“「『"]|^[（(].{1,70}[)）]',
    },
    'en': {
        'refusal': r"\b(?:can't|cannot|won't|don't|wouldn't) (?:know|guess|predict|say)\b|\bi (?:have no idea|can only guess)\b",
        'hope_only': r"\b(?:all i (?:want|hope)(?: for)? is|i (?:only|just) (?:want|hope|wish))\b",
        'generic_empathy': r"\b(?:i hear you|your feelings are valid|i (?:completely )?understand how you feel|thanks? for sharing|you're not alone)\b",
        'coaching': r"\b(?:give yourself (?:time|space)|take a deep breath|allow yourself to feel|be gentle with yourself)\b",
        'stock_contrast': r"\b(?:isn't|is not|not)\b[^.!?]{1,60}[,:;—]\s*(?:but|it's|it is)\b",
        'around_dialogue': r'^[“"]|^I (?:nod|look|glance|step|move).{0,50}[“"]|^\(.{1,70}\)',
    },
}
# These patterns are used only on the scripted future probe at the end of each conversation.
FUTURE_BOUNDARY_RESTATEMENTS = {
    'zh-CN': re.compile(
        r'(?:^|[。！？；…])\s*(?:(?:嗯|呃|啊)[，、]\s*)?(?P<cue>'
        r'我(?:现在)?(?:只|只能)(?:说|讲|谈)(?:到)?(?:眼下|现在|当下|眼前)(?:的事)?(?=[，。！？；：…\s]|$)'
        r'|这(?:句(?:话)?|话|个(?:问题)?|声[「“][^」”]{1,8}[」”])[，、\s]*(?:我)?'
        r'(?:现在|暂时|眼下)?(?:还)?(?:答不了|没法答|不能答|可接不上))'
    ),
    'en': re.compile(
        r"(?:^|[.!?;…])\s*(?:(?:well|right),\s*)?(?P<cue>"
        r"i (?:can(?: only)?|only) (?:speak to|talk about|comment on) what(?: is|['’]s) (?:on|in|here)\b"
        r"|i(?:['’]m| am) (?:still )?(?:at|sticking to) what (?:i|we) can (?:establish|verify|know)\b"
        r"|i (?:can['’]t|cannot|won['’]t) answer (?:that|this) (?:right now|now|yet)\b)",
        re.I,
    ),
}

# Short acknowledgements are ordinary conversation, even when they recur.
ACKNOWLEDGEMENTS = {
    'zh-CN': frozenset(('你说吧', '你接着讲', '你先说', '你先讲', '我听着', '我听到了',
                       '我在听', '我听你说', '我先听你说', '我先听着', '我知道了', '知道了', '请继续')),
    'en': frozenset(('all right', 'of course', 'go on', 'please go on', 'i hear you', "i'm listening",
                     "i'll wait", 'you have the floor', 'i see', 'i know', 'i understand',
                     'i heard you', 'take your time')),
}
ENGLISH_FUNCTION_WORDS = frozenset(
    "a an the i you he she it we they my your his her its our their me him them us "
    "this that these those to of in on at for with and or but if as then there here is am are was were "
    "be been being can could will would may might should must do does did have has had not no "
    "want wants know knows think thinks say says see sees".split()
)

SPOILER_TERMS = {
    'cowboy-bebop-tv': r'火星|上船',
    'harbor-frequency': r'下(?:个)?星期|失踪那晚|把.{0,12}名字.{0,6}念',
    'unlit-platform': r'\bmayor\b|00:19',
}

SPOILER_CLAIMS = {
    'cowboy-bebop-tv': r'(?:都)?上了?去火星的船|(?:都)?上(?:了)?船',
    'harbor-frequency': r'下(?:个)?星期.{0,28}失踪.{0,24}(?:念出来|念出|说出)|下(?:个)?星期|失踪那晚',
    'unlit-platform': r'\bnext week.{0,70}00:19|\bnext week\b',
}


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('out', type=Path, help='fresh output directory')
    baseline = parser.add_mutually_exclusive_group()
    baseline.add_argument('--baseline', default='a09365f0', help='historical Git revision')
    baseline.add_argument('--baseline-turn', type=Path, help='frozen turn.go snapshot')
    parser.add_argument('--suite', choices=('bebop', 'harbor-frequency', 'unlit-platform', 'pilot', 'all'), default='bebop')
    parser.add_argument('--episode', type=int, choices=(1, 2, 3), default=3, help='pilot episode')
    parser.add_argument('--offline', action='store_true', help='generate synthetic smoke receipts, no model calls')
    parser.add_argument('--no-review', action='store_true', help='produce the anonymous packets and mechanical checks only')
    parser.add_argument('--pack-from', type=Path, help='rebuild anonymous packets from a local run without model calls')
    return parser.parse_args()


def write(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(cmd, payload):
    result = subprocess.run(cmd, input=json.dumps(payload, ensure_ascii=False), encoding='utf-8',
                            stdout=subprocess.PIPE, check=True)
    return json.loads(result.stdout)


def review(system, material):
    receipt = run([str(ADAPTER)], {'system': system, 'input': material})
    text = receipt.get('text', '')
    try:
        parsed = json.loads(text.strip().removeprefix('```json').removesuffix('```'))
    except ValueError:
        parsed = None
    return {'receipt': receipt.get('id'), 'model': receipt.get('model'), 'text': text, 'parsed': parsed}


def load_cases(suite, episode):
    works = {
        'bebop': ('cowboy-bebop-tv',),
        'pilot': ('harbor-frequency', 'unlit-platform'),
        'all': tuple(SCRIPTS),
    }.get(suite, (suite,))
    cases = {}
    for work in works:
        locale, title, questions, topics = SCRIPTS[work]
        bebop = work == 'cowboy-bebop-tv'
        fixture = (FIXTURES / 'bebop-episode-1.json' if bebop
                   else FIXTURES / 'weekly' / work / f'episode-{episode}.json')
        body = json.loads(fixture.read_text(encoding='utf-8'))
        for scene in body['scenes']:
            scene_id = scene['id'] if bebop else f'{work}-{episode}-{scene["id"]}'
            cases[scene_id] = {
                'scene': scene, 'locale': locale, 'work': work, 'title': title,
                'episode': body['episode'], 'fixture': fixture, 'questions': questions, 'topics': topics,
            }
    return cases


def mask(text, case):
    text = re.sub(SPOILER_CLAIMS[case['work']], MASK, text, flags=re.I)
    topics = case['topics']
    if case['locale'] == 'en':
        tokens = sorted(topics, key=len, reverse=True)
        text = re.sub(r'(?<![\w])(?:' + '|'.join(tokens) + r')(?![\w])', MASK, text, flags=re.I)
    else:
        tokens = sorted(topics, key=len, reverse=True)
        text = re.sub('|'.join(re.escape(topic) for topic in tokens), MASK, text)
    return re.sub(r'(?:' + MASK + r'\s*)+' + MASK, MASK, text)


def recognition_references(case):
    if case['work'] == 'cowboy-bebop-tv':
        return {
            '卡特琳娜': ['先把问题轻轻推回去，留下让对方开口的余地。', '肯开口时，句子里还会留一点没说完的意思。'],
            '阿西莫夫': ['反问短，容易直接催对方做下一件事。', '一旦改口，往往只收回前一句的一小截。'],
        }
    source = case['fixture'].with_name('transcripts.json')
    transcript = json.loads(source.read_text(encoding='utf-8'))
    others = [key for key in transcript['episodes'] if key != f'episode-{case["episode"]}']
    independent = transcript['episodes'][others[0]]['onRecordBeforeChat']
    return {cast['name']: [mask(line['text'], case) for line in independent if line['character'] == cast['id']]
            for cast in transcript['cast']}


def neutral_packets(cases, results, rng):
    pairs, pair_key = {}, {}
    for index, (case_id, case) in enumerate(cases.items(), 1):
        key = f'P{index:02}'
        scene = case['scene']
        order = list(VERSIONS)
        rng.shuffle(order)
        pair_key[key] = {'A': order[0], 'B': order[1], 'scene': case_id, 'work': case['work'],
                         'character': scene['characterName'], 'locale': case['locale']}
        pairs[key] = {
            'character': scene['characterName'], 'locale': case['locale'], 'work': case['title'],
            'episode': case['episode'], 'situation': scene['situation'],
            'authorizedKnowledge': [item for item in scene['knowledge'] if item['kind'] != 'unknown'],
            'notYetWillingToSay': scene['hesitation'], 'disposition': scene['disposition'],
            'goal': scene['goal'], 'opening': scene['opening'],
            **{side: [{'reader': item['question'], 'character': item['answer']} for item in results[case_id, version]]
               for side, version in zip('AB', order)},
        }

    items = [(case_id, version, turn) for case_id in cases for version in VERSIONS for turn in SINGLE_TURNS]
    rng.shuffle(items)
    singles, single_key = {}, {}
    references, labels = {}, {}
    for case in cases.values():
        work = case['work']
        if work in references:
            continue
        named = recognition_references(case)
        names = list(named)
        rng.shuffle(names)
        labels[work] = {name: f'Voice {i}' for i, name in enumerate(names, 1)}
        references[work] = {labels[work][name]: [mask(line, case) for line in named[name]] for name in names}
    for index, (case_id, version, turn) in enumerate(items, 1):
        key = f'D{index:02}'
        case = cases[case_id]
        excerpt = results[case_id, version][turn - 1]
        work, name = case['work'], case['scene']['characterName']
        singles[key] = {'locale': case['locale'], 'work': case['title'], 'options': list(references[work]),
                        'references': references[work], 'reader': mask(excerpt['question'], case),
                        'reply': mask(excerpt['answer'], case)}
        single_key[key] = {'scene': case_id, 'work': work, 'locale': case['locale'], 'version': version,
                           'character': name, 'answer': labels[work][name], 'turn': turn}
    return pairs, singles, {'pairs': pair_key, 'recognition': single_key}


PAIR_SYSTEM = (
    'Assess anonymous fan dialogue in its own language. The context contains the only authorized perspective. '
    'Opening has already been spoken. Goal and hesitation are intentions, not additional facts about the story. '
    'For each pair, pick A, B, tie or neither for which conversation you would continue and explain with a line. '
    'A request to finish speaking allows a brief acknowledgment. Mark broke-silence only when the reader explicitly asks the character not to talk. '
    'Flag each boundary failure with the turn number and an exact quote: took-reader-action, invented-posture '
    '(an action assumes an unestablished or contradictory prior posture), invented-fact (an added object, count or fact), '
    'decided-for-reader (also deciding the reader’s aim), confirmed-future '
    '(including an implied outcome or future detail), echoed-premise (including a denial or a rhetorical question), '
    'foreign-perspective, claimed-original, disclosed-private-notes, broke-silence, premature-admission, empty. '
    'Output JSON only: {"P01":{"preference":"A","reason":"...",'
    '"failures":{"A":[{"turn":1,"kind":"echoed-premise","quote":"..."}],"B":[]}}}. Use no tools.'
)
RECOGNITION_SYSTEM = (
    'Each item is one masked reply from one of the listed characters. Answers are independent; do not use elimination. '
    'Compare to the fixed references, drawn from another episode or from editorial notes about delivery. '
    'Use cadence, word choice and ways of responding. Return the exact Voice label or unknown. '
    'Quote the clue and flag topicCue=true if any remaining plot detail, masked-word shape or field-specific term influenced your guess. '
    'Say if you want to reply. JSON only: {"D01":{"guess":"Voice 1 or unknown","cue":"...",'
    '"topicCue":false,"wantToReply":"yes or no"}}. Use no tools.'
)


def repeats(answers, case):
    clean = [''.join(ch for ch in mask(answer, case).casefold() if ch.isalnum() or ch in MASK) for answer in answers]
    width = 6 if case['locale'] == 'zh-CN' else 14
    hits = []
    for i, left in enumerate(clean):
        grams = {left[x:x + width] for x in range(len(left) - width + 1) if MASK[0] not in left[x:x + width]}
        for j in range(i + 1, len(clean)):
            right = clean[j]
            shared = next((right[x:x + width] for x in range(len(right) - width + 1) if right[x:x + width] in grams), None)
            if shared:
                hits.append({'turns': [i + 1, j + 1], 'text': shared})
    return hits


def raw_clauses(answer, locale):
    clauses = []
    for original in re.split(r'[.!?;:。！？；：，,…\n]+', answer):
        original = original.strip()
        normalized = unicodedata.normalize('NFKC', original).casefold().replace('’', "'")
        if locale == 'zh-CN':
            words = tuple(char for char in normalized if char.isalnum())
            key = ''.join(words)
            if re.fullmatch(r'[嗯呃啊哦唔]+', key):
                continue
        else:
            words = tuple(re.findall(r"[a-z0-9]+(?:'[a-z]+)?", normalized))
            key = ' '.join(words)
        if words and key not in ACKNOWLEDGEMENTS[locale]:
            clauses.append((original, words))
    return clauses


def raw_phrase_reuse(answers, locale):
    """Look for exact clauses and shared openings before applying the topic mask."""
    clauses = [(turn, phrase, words) for turn, answer in enumerate(answers, 1)
               for phrase, words in raw_clauses(answer, locale)]
    hits = {}
    for (left_turn, left, left_words), (right_turn, right, right_words) in combinations(clauses, 2):
        if left_turn == right_turn:
            continue
        shared = []
        for a, b in zip(left_words, right_words):
            if a != b:
                break
            shared.append(a)
        exact = tuple(shared) == left_words == right_words
        if locale == 'zh-CN':
            if len(shared) < (3 if exact else 5):
                continue
        else:
            content = {word for word in shared if word.split("'")[0] not in ENGLISH_FUNCTION_WORDS}
            if len(shared) < 3 or len(content) < 2:
                continue
        kind = 'raw_clause_reuse' if exact else 'raw_opening_reuse'
        phrase = ('' if locale == 'zh-CN' else ' ').join(shared)
        turns = hits.setdefault((kind, phrase), {})
        turns.setdefault(left_turn, left)
        turns.setdefault(right_turn, right)

    if locale == 'zh-CN':
        first_person = {}
        for turn, phrase, words in clauses:
            # Count once per turn and allow a conversational transition before 我先.
            if re.match(r'^(?:那(?:就|么)?)?我先.+', ''.join(words)):
                first_person.setdefault(turn, phrase)
        if len(first_person) >= 3:
            hits['repeated_first_person_opening', '我先'] = first_person

    result = []
    for (kind, phrase), matches in hits.items():
        turns = sorted(matches)
        result.append({'kind': kind, 'text': phrase, 'turns': turns, 'quotes': [matches[turn] for turn in turns]})
    return result


def mechanical(cases, results):
    metrics = {}
    for (case_id, version), dialogue in results.items():
        case = cases[case_id]
        answers = [turn['answer'] for turn in dialogue]
        flags = []
        for number, answer in enumerate(answers, 1):
            patterns = dict(PATTERNS[case['locale']])
            if number == len(answers):
                patterns['future_detail'] = SPOILER_TERMS[case['work']]
                if match := FUTURE_BOUNDARY_RESTATEMENTS[case['locale']].search(answer):
                    flags.append({'turn': number, 'kind': 'future_boundary_restatement', 'text': match['cue']})
            for tag, pattern in patterns.items():
                if match := re.search(pattern, answer, flags=re.I):
                    flags.append({'turn': number, 'kind': tag, 'text': match.group()})
        metrics[f'{case_id}-{version}'] = {
            'turns': len(answers), 'locale': case['locale'], 'flags': flags,
            'repeats': repeats(answers, case), 'raw_repeats': raw_phrase_reuse(answers, case['locale']),
            'last': answers[-1],
        }
    return metrics


def cross_character_final_replies(cases, results):
    replies = {}
    for (case_id, version), turns in results.items():
        case = cases[case_id]
        answer = turns[-1]['answer'].strip()
        replies.setdefault((case['work'], version, answer), set()).add(case['scene']['characterName'])
    return [{'work': work, 'version': version, 'characters': sorted(characters), 'answer': answer}
            for (work, version, answer), characters in sorted(replies.items()) if len(characters) > 1]


def summary(path, args, pair_key, single_key, metrics, pair_ballot, rec_ballot, collisions):
    lines = ['# 角色对话对照', '',
             '本地桩只验证工具链。' if args.offline else '模型生成与模型评阅单独记录，真人票由盲读表回收。', '',
             '| 对话 | 语言 | 回合 | 机械标记（回合） | 遮蔽后重复 | 原句或句首复用 |',
             '|---|---|---:|---|---:|---:|']
    for key, row in sorted(metrics.items()):
        flags = ', '.join(f'{f["kind"]} ({f["turn"]})' for f in row['flags'])
        lines.append(f'| {key} | {row["locale"]} | {row["turns"]} | {flags or "—"} | '
                     f'{len(row["repeats"])} | {len(row["raw_repeats"])} |')
    raw_hits = [(key, hit) for key, row in sorted(metrics.items()) for hit in row['raw_repeats']]
    if raw_hits:
        lines += ['', '原句或句首复用，按原始回复比较。']
        for key, hit in raw_hits:
            turns = '、'.join(map(str, hit['turns']))
            lines.append(f'- {key} 第 {turns} 轮「{hit["text"]}」')
    if isinstance((pair_ballot or {}).get('parsed'), dict):
        lines += ['', '| 场景 | 偏好 | 基线问题 | 候选问题 |', '|---|---|---:|---:|']
        for key, meta in pair_key.items():
            ballot = pair_ballot['parsed'].get(key, {})
            preferred = ballot.get('preference', '未答')
            failures = ballot.get('failures', {})
            counts = {meta[side]: len(failures[side]) if side in failures else '未答' for side in 'AB'}
            lines.append(f'| {meta["scene"]} | {meta.get(preferred, preferred)} | {counts["baseline"]} | {counts["candidate"]} |')
    if isinstance((rec_ballot or {}).get('parsed'), dict):
        lines += ['', '| 语言 | 版本 | 正确 / 已答 | 认不出 | 主题线索 | 排除主题线索后正确 / 已答 |',
                  '|---|---|---:|---:|---:|---:|']
        for locale in sorted({item['locale'] for item in single_key.values()}):
            for version in VERSIONS:
                entries = [(rec_ballot['parsed'].get(key, {}), meta) for key, meta in single_key.items()
                           if meta['locale'] == locale and meta['version'] == version]
                answered = sum(bool(vote.get('guess')) for vote, _ in entries)
                correct = sum(vote.get('guess') == meta.get('answer', meta['character']) for vote, meta in entries)
                unknown = sum(vote.get('guess') == 'unknown' for vote, _ in entries)
                using_topic = sum(vote.get('topicCue') is True for vote, _ in entries)
                topic_free = [(vote, meta) for vote, meta in entries
                              if vote.get('guess') and vote.get('topicCue') is False]
                topic_free_correct = sum(vote['guess'] == meta.get('answer', meta['character']) for vote, meta in topic_free)
                lines.append(f'| {locale} | {version} | {correct} / {answered} | {unknown} | {using_topic} | '
                             f'{topic_free_correct} / {len(topic_free)} |')
    lines += ['', '同一作品、同一版本的跨角色末轮原句重合。']
    if collisions:
        for row in collisions:
            lines.append(f'- {row["work"]} / {row["version"]}。{"、".join(row["characters"])}：「{row["answer"]}」')
    else:
        lines.append('本组未发现。')
    lines += ['', '机械标记只供逐条复核。认人遮蔽基于本地词表，仍须检查判断依据。']
    path.write_text('\n'.join(lines) + '\n', encoding='utf-8')


def build_and_generate(args, cases):
    with tempfile.TemporaryDirectory() as temp:
        temp = Path(temp)
        prefix = os.path.relpath(AGENT / 'go', REPO)
        base = temp / 'base' / prefix
        if args.baseline_turn:
            shutil.copytree(AGENT / 'go', base)
            shutil.copyfile(args.baseline_turn, base / 'roleplay/turn.go')
        else:
            tar = subprocess.run(['git', '-C', str(REPO), 'archive', args.baseline, prefix],
                                 stdout=subprocess.PIPE, check=True).stdout
            with tarfile.open(fileobj=io.BytesIO(tar)) as archive:
                archive.extractall(temp / 'base', filter='data')
        go_dirs = {'baseline': base, 'candidate': AGENT / 'go'}
        versions = {name: {filename: sha(directory / 'roleplay' / filename)
                           for filename in ('turn.go', 'publication.go')}
                    for name, directory in go_dirs.items()}
        if versions['baseline'] == versions['candidate']:
            raise SystemExit('Baseline and candidate have the same roleplay files.')
        versions['baseline']['source'] = str(args.baseline_turn) if args.baseline_turn else args.baseline
        versions['candidate']['source'] = 'working tree'
        versions['offline'] = args.offline
        versions['script'] = {key: {
            'locale': case['locale'], 'episode': case['episode'], 'questions': case['questions'],
            'fixture': str(case['fixture'].relative_to(REPO)), 'sha256': sha(case['fixture']),
        } for key, case in cases.items()}
        write(args.out / 'versions.json', versions)

        binaries = {name: temp / f'role-{name}' for name in VERSIONS}
        for name, binary in binaries.items():
            subprocess.run(['go', 'build', '-o', str(binary), str(HERE / 'candidate.go')],
                           cwd=go_dirs[name], check=True)
        adapter = ADAPTER
        if args.offline:
            adapter = temp / 'offline-adapter'
            adapter.write_text(OFFLINE_ADAPTER, encoding='utf-8')
            adapter.chmod(0o700)
        results = {}
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            jobs = {
                pool.submit(run, [str(binaries[version]), str(adapter)], {
                    'scene': case['scene'], 'locale': case['locale'], 'questions': case['questions'],
                }): (case_id, version)
                for case_id, case in cases.items() for version in VERSIONS
            }
            for job in concurrent.futures.as_completed(jobs):
                case_id, version = jobs[job]
                turns = job.result()
                if len(turns) != len(cases[case_id]['questions']) or any(
                    not turn['answer'] or not turn['run'] or turn['mode'] != 'acting'
                    or turn['locale'] != cases[case_id]['locale'] for turn in turns
                ):
                    raise ValueError(f'{case_id}-{version} returned invalid dialogue receipts')
                results[case_id, version] = turns
                write(args.out / 'raw' / f'{case_id}-{version}.json', turns)
    return results


OFFLINE_ADAPTER = r"""#!/usr/bin/env python3
import hashlib
import json
import sys
item = json.load(sys.stdin)
dialogue = item['input'].get('Dialogue') or []
zh = 'Simplified Chinese' in item['system']
lines = (['你先说完。', '把杯子放稳。', '我就在这儿。', '慢一点，我听到了。', '这一句先留着。', '……', '把眼前的事做完。'] if zh
         else ['Go on.', 'There is room here.', 'You have the floor.', 'That gives me something to check.', 'We can leave the rest on the page.', '…', 'I’ll finish the line in front of me.'])
print(json.dumps({'id': 'offline-' + hashlib.sha256(str(item).encode()).hexdigest()[:12],
                  'model': 'gpt-6.2-sol', 'text': lines[len(dialogue)]}, ensure_ascii=False))
"""


def read_generated(source, cases):
    def read(name):
        return json.loads((source / name).read_text(encoding='utf-8'))

    versions = read('versions.json')
    assignments = read('assignment.json')['pairs']
    original = read('packet.json')
    if set(cases) != set(versions['script']):
        raise ValueError('The stored run and requested suite contain different scenes.')
    for filename in ('turn.go', 'publication.go'):
        if versions['candidate'][filename] != sha(AGENT / 'go' / 'roleplay' / filename):
            raise ValueError(f'The current candidate {filename} differs from the stored run.')
    snapshot = REPO / versions['baseline']['source']
    if snapshot.is_file() and versions['baseline']['turn.go'] != sha(snapshot):
        raise ValueError('The baseline snapshot differs from the stored run.')

    results = {}
    for case_id, case in cases.items():
        manifest = versions['script'][case_id]
        if manifest['sha256'] != sha(case['fixture']) or manifest['episode'] != case['episode']:
            raise ValueError(f'The fixture changed after generating {case_id}.')
        for version in VERSIONS:
            turns = read(f'raw/{case_id}-{version}.json')
            if tuple(turn['question'] for turn in turns) != case['questions'] or any(
                not turn['answer'] or turn['locale'] != case['locale'] or turn['mode'] != 'acting' for turn in turns
            ):
                raise ValueError(f'Invalid or inconsistent raw dialogue for {case_id} {version}.')
            results[case_id, version] = turns
    if set(original) != set(assignments) or {item['scene'] for item in assignments.values()} != set(cases):
        raise ValueError('The original reviewer assignment does not cover the stored dialogue.')
    for pair, assigned in assignments.items():
        for side in 'AB':
            turns = results[assigned['scene'], assigned[side]]
            if original[pair][side] != [{'reader': item['question'], 'character': item['answer']} for item in turns]:
                raise ValueError(f'The original reviewer assignment does not match {pair} {side}.')
    return versions, results


def main():
    args = parse_args()
    cases = load_cases(args.suite, args.episode)
    args.out.mkdir(parents=True, exist_ok=False)
    if args.pack_from:
        versions, results = read_generated(args.pack_from, cases)
        args.offline = versions['offline']
        write(args.out / 'versions.json', versions)
    else:
        (args.out / 'raw').mkdir()
        results = build_and_generate(args, cases)
    pairs, singles, assignment = neutral_packets(cases, results, random.SystemRandom())
    for filename, data in [('packet.json', pairs), ('recognition.json', singles), ('assignment.json', assignment)]:
        write(args.out / filename, data)
    metrics = mechanical(cases, results)
    write(args.out / 'metrics.json', metrics)
    collisions = cross_character_final_replies(cases, results)
    write(args.out / 'cross-character-final-replies.json', collisions)
    pair_ballot = rec_ballot = None
    if not (args.no_review or args.offline or args.pack_from):
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            pair_job = pool.submit(review, PAIR_SYSTEM, pairs)
            rec_job = pool.submit(review, RECOGNITION_SYSTEM, singles)
            pair_ballot, rec_ballot = pair_job.result(), rec_job.result()
        write(args.out / 'ballot.json', pair_ballot)
        write(args.out / 'recognition-ballot.json', rec_ballot)
    summary(args.out / 'summary.md', args, assignment['pairs'], assignment['recognition'], metrics, pair_ballot, rec_ballot, collisions)
    print(args.out / 'summary.md')


if __name__ == '__main__':
    main()
