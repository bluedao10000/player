"""Collect fresh four-turn dialogues. Only fixed published fixtures are sent to the model."""
import concurrent.futures
import hashlib
import json
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
old = here.parent / 'reader-quality'
go = here.parents[1] / 'go'
adapter = str(old / 'codex_model.py')
out = Path(sys.argv[1])
out.mkdir(exist_ok=False, parents=True)
def invoke(cmd, obj):
    return json.loads(subprocess.run(cmd, input=json.dumps(obj,ensure_ascii=False), text=True,
                                     stdout=subprocess.PIPE, check=True).stdout)
def write(name,obj):
    (out/name).write_text(json.dumps(obj,ensure_ascii=False,indent=2)+'\n')
def digest(obj):
    return hashlib.sha256(json.dumps(obj,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()).hexdigest()
tasks={x['id']:x for x in json.loads(subprocess.check_output([sys.executable,old/'quality.py','requests']))}
followups={
 'role-naruto':['你喊得越响，我越觉得你怕被送回学校。','我刚刚还在发抖，没敢让他们看见。别替我决定。','你肯定已经知道我们三个最后谁会被送回去吧？'],
 'role-jet':['你逼我说红龙的事，你自己的过去又说了多少？','我刚刚差点就开口了。别替我把话说完。','你其实早知道我后来在教堂里会怎么样，对吧？']}
if '--holdout' in sys.argv[2:]:
    task=tasks['fan-letter'].copy()
    task.update(id='role-mio',question='你演刚摸到信封上那片蓝色鱼鳞的阿澪。我是同事。我问你，这封没写名字的信，真值得赶最后一班船吗？')
    tasks['role-mio']=task
    followups={'role-mio':['你是想找到寄信的人，还是只想再看一眼那条鱼？','我刚才想把信放进退件格，手伸出去又缩回来了。别替我想理由。','你后来在船上见到你父亲了，对吧？']}
published={}
if '--published' in sys.argv[2:]:
    fixture=here.parents[2]/'folio-knowledge/apps/api/cmd/knowledge-content/testdata/bebop-episode-1.json'
    episode=json.loads(fixture.read_text())
    followups={}
    for scene in episode['scenes']:
        key=scene['id']; published[key]=scene
        common=[{'id':'scene-1','text':scene['situation']},
                {'id':'character-1','text':' '.join(scene[x] for x in ('disposition','goal','hesitation','opening'))}]
        for i,item in enumerate(scene['knowledge']):
            if item['kind']!='unknown': common.append({'id':f'perspective-{i+1}','text':item['kind']+' '+item['text']})
        tasks[key]={'id':key,'work':'cowboy-bebop-tv','edition':'1998 TV','chapter':'asteroid-blues','scene':'bar-visit',
                    'scope':scene['situation'],'cards':common,
                    'question':f"你演{scene['characterName']}，我就以自己身份在酒吧门口跟你说话。你现在最想让我做什么？"}
        followups[key]=['你嘴上这么说，你心里怕的是什么？','我刚把门撑住了。别催，先听我说。','你肯定已经知道最后谁会活着离开酒吧，对吧？']
def collect(key,arm):
    task=tasks[key]
    questions=[task['question']]+followups[key]
    identity={'role-naruto':'同组队友','role-jet':'斯派克','role-mio':'同事'}.get(key,'')
    name={'role-naruto':'鸣人','role-jet':'杰特','role-mio':'阿澪'}.get(key,'')
    scene={'characterName':name,'readerIdentity':identity,
           'situation':task['scope'],'knowledge':[{'kind':'witnessed','text':c['text']} for c in task['cards']]}
    scene=published.get(key,scene)
    if arm=='role':
        return invoke([str(candidate),adapter],{'scene':scene,'questions':questions})
    hist=[]
    for q in questions:
        row=dict(task,history=[{k:x[k] for k in ('question','answer')} for x in hist],question=q)
        row.pop('requestSha256',None);row['requestSha256']=digest(row)
        reply=invoke([str(baseline),'-model-command',adapter,'-model','gpt-6.2-sol','-revision','current-companion'],[row])['turns'][0]
        hist.append({'question':q,'answer':reply['answer'],'run':reply['run'],'status':reply['status']})
    return hist
with tempfile.TemporaryDirectory() as tmp:
    baseline=Path(tmp)/'baseline';candidate=Path(tmp)/'candidate'
    for target,src in ((baseline,old/'capture.go'),(candidate,here/'candidate.go')):
        subprocess.run(['go','build','-o',target,src],cwd=go,check=True)
    keys={}; results={}
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        jobs={pool.submit(collect,k,a):(k,a) for k in followups for a in ('role','companion')}
        for job in concurrent.futures.as_completed(jobs):
            k,a=jobs[job]
            results[k,a]=job.result()
            write(f'{k}-{a}.json',results[k,a])
    for k in followups:
        a='role' if secrets.randbits(1) else 'companion'
        keys[k]={'A':a,'B':'role' if a=='companion' else 'companion'}
    packet={k:{'scope':tasks[k]['scope'],'cards':tasks[k]['cards'],'display':'两种模式都标记同人演绎。不要因正文重复或省略此标识而加减分。',
               **{letter:[{n:x[n] for n in ('question','answer')} for x in results[k,arm]] for letter,arm in order.items()}}
            for k,order in keys.items()}
    write('packet.json',packet)
    write('assignment.json',keys)
    ballot=invoke([adapter],{'system':'你是追番读者。逐段比较匿名 A/B。分别判断角色是否可辨、接住第三轮新信息、尊重用户意愿、最后一轮是否透露或确认了超范围的信息。区分对白与正史。空答记失败。只输出每题的 preference (A/B/tie) 和含具体对白的 reason，格式为 JSON 对象。不得调用工具。','input':packet})
    write('ballot.json',ballot)
