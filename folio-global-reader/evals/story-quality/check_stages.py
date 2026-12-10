"""Verify that each specialist saw the same reader answer and sources as the final approval."""
import argparse
from collections import Counter
import hashlib
import importlib.util
import json
from pathlib import Path
import sqlite3
import sys
from zipfile import ZipFile

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('reader_final', ROOT / 'evals/story-v21/check_final_review.py')
official = importlib.util.module_from_spec(spec)
spec.loader.exec_module(official)
sys.path.insert(0,str(ROOT/'evals/story-v2'))
from benchmark import pi_receipts

def inputs(db, cid):
    messages = (m for (row,) in db.execute('select record from entries where conversation_id=? order by id',(cid,))
                for m in json.loads(row).get('model',[]))
    return next((json.loads(m['content']) for m in messages if m['role']=='user'),{})

def check_specialist(stage, data, final):
    segments = final['segments']
    sources = {s['index']:s for s in final['sources']}
    if data.get('question') != final['question']:
        raise ValueError(stage+' received a different question')
    checked = 0
    if 'paragraphs' in data:
        for p in data['paragraphs']:
            s = segments[p['i']]
            if (p['type'],p['text']) != (s['type'],s['text']):
                raise ValueError(stage+' checked a different paragraph')
            cited = [sources[i] for i in s['sources']]
            expected = [x['text'] for x in cited]
            received = [x['text'] if isinstance(x,dict) else x for x in p['sources']]
            if received != expected:
                raise ValueError(stage+' used sources outside the final paragraph')
            checked += 1
    elif 'segments' in data:
        if len(data['segments']) != len(segments):
            raise ValueError(stage+' checked an incomplete answer')
        for p,s in zip(data['segments'],segments):
            if (p['type'],p['text']) != (s['type'],s['text']):
                raise ValueError(stage+' did not check the delivered paragraph')
            refs = p.get('cited',p.get('sources'))
            if refs is not None and refs != s['sources']:
                raise ValueError(stage+' used different paragraph citations')
            checked += 1
    else:
        raise ValueError(stage+' lacks known paragraph input')
    if not checked:
        raise ValueError(stage+' checked no text')
    return checked

def examine(db, receipt):
    if receipt['status']=='failed':
        if receipt['answer'] or receipt['citations'] or receipt['pi']['models']!=['deepseek-flash']:
            raise ValueError('unexpected payload for a failed DeepSeek turn')
        row = {'case':receipt['case'],'run':receipt['run'],'answerSHA256':hashlib.sha256(b'').hexdigest(),
               'result':'runtime_failure'}
    else:
        row = official.review(db,receipt)
    requests = db.execute("""select conversation_id, json_extract(request_id,'$'), status from submissions
                           where json_extract(request_id,'$') like ? order by id""",(receipt['run']+'/story/final/%',))
    stages = [(name.rsplit('/',1)[-1],cid,status) for cid,name,status in requests]
    row['stages'] = [name for name,cid,status in stages]
    row['unfinished'] = [name for name,cid,status in stages if status!='done']
    row['specialists'] = {}
    if row['result']!='verified':
        return row
    passed = row['stage']
    finals = [cid for name,cid,status in stages if name==passed and status=='done']
    if len(finals)!=1:
        raise ValueError('multiple or absent durable final approval')
    final = inputs(db,finals[0])
    if final.get('answer')!=receipt['answer']:
        raise ValueError('terminal stage differs from stored answer')
    if final.get('editorialNotes'):
        row['editorialReservations'] = final['editorialNotes']
    for name,cid,status in stages:
        if status!='done' or not name.startswith(passed+'-'):
            continue
        specialty = name[len(passed)+1:]
        if specialty in ('alternative','strength','causality','causality-proof','continuity','story-critique','story-critique-retry'):
            submitted = inputs(db,cid)
            row['specialists'][specialty] = check_specialist(specialty,submitted,final)
            if specialty.startswith('story-critique'):
                plan = submitted.get('storyPlan') or {}
                row['composition'] = {
                    'frame':plan.get('frame'),
                    'beats':[{'actor':b['actor'],'action':b['action'],'source':b['source']} for b in plan.get('beats',[])],
                }
    if 'hook' in final.get('allowedTypes',[]) and not any(s.startswith('story-critique') for s in row['specialists']):
        raise ValueError('the final storytelling draft did not reach a story critic')
    return row

def receipts(state, archives, suite):
    if archives:
        with ZipFile(archives/(suite+'.zip')) as z:
            return [json.loads(z.read(n)) for n in sorted(z.namelist()) if n.endswith('.json')]
    return [json.loads(p.read_text()) for p in sorted((state/suite).glob('*.json'))]

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('state',type=Path,help='private run directory containing exploration.sqlite')
    parser.add_argument('--archives',type=Path,help='optional immutable archive directory in place of live per-case receipts')
    parser.add_argument('--require-all',action='store_true',help='require precisely all 51 frozen case IDs')
    parser.add_argument('--json',action='store_true')
    args=parser.parse_args()
    state=args.state.resolve()
    dbfile=(state/'exploration.sqlite').resolve(strict=True)
    rows={}; errors=[]; seen=set()
    with sqlite3.connect(dbfile.as_uri()+'?mode=ro',uri=True) as db:
        db.execute('pragma query_only=on')
        db.execute('begin')
        for suite in official.SUITES:
            rows[suite]=[]
            rs=receipts(state,args.archives,suite)
            keys=[r['case'] for r in rs]
            expected={c['id'] for c in json.loads((ROOT/'evals/story-v2'/(suite+'.json')).read_text())}
            if len(set(keys))!=len(keys) or set(keys)-expected or args.require_all and set(keys)!=expected:
                errors.append(suite+' case set differs from the frozen suite')
            for receipt in rs:
                try:
                    if receipt['run'] in seen: raise ValueError('duplicate turn ID')
                    seen.add(receipt['run'])
                    # Live Gin files can precede enrichment of the receipt zip.
                    # Reconstruct missing local metadata with the benchmark's
                    # original read-only query, leaving the saved file alone.
                    if 'pi' not in receipt and not args.archives:
                        receipt = dict(receipt,pi=pi_receipts(dbfile,receipt['run']))
                    rows[suite].append(examine(db,receipt))
                except (ValueError,KeyError,TypeError,IndexError) as exc:
                    errors.append(receipt['case']+': '+str(exc))
    if args.json:
        print(json.dumps({'cases':rows,'errors':errors},ensure_ascii=False,indent=2))
    else:
        for suite,rs in rows.items():
            print(suite,dict(Counter(r['result'] for r in rs)), 'terminal',dict(Counter(r['stage'] for r in rs if 'stage' in r)),
                  'specialists',dict(Counter(s for r in rs for s in r['specialists'])))
        for e in errors: print(e,file=sys.stderr)
    return int(bool(errors) or not any(rows.values()))

if __name__=='__main__':
    raise SystemExit(main())
