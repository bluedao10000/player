"""Integration exercise on a new local PostgreSQL cluster."""
import copy
import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess as sp
import tempfile
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from datetime import datetime,timedelta,timezone
from http.client import HTTPConnection
from uuid import uuid4

root=Path(__file__).resolve().parents[2]
knowledge=root/'folio-knowledge'
fixtures=knowledge/'apps/api/cmd/knowledge-content/testdata'
fixture=fixtures/'bebop-episode-1.json'
work,chapter='cowboy-bebop-tv','asteroid-blues'
def run(args,env=None,stdin=None):
    result=sp.run(args,capture_output=True,text=True,input=stdin,env=env,cwd=root)
    if result.returncode: raise RuntimeError(f'{args[0]} failed: {result.stderr[-2500:]}')
    return result.stdout
def build(project,cmd,dest):
    run(['go','-C',project,'build','-o',dest,'./cmd/'+cmd])
def port():
    with socket.socket() as s:
        s.bind(('127.0.0.1',0))
        return s.getsockname()[1]
def http(p,path,body=None,headers=None):
    conn=HTTPConnection('127.0.0.1',p,timeout=15)
    try:
        conn.request('POST' if body is not None else 'GET',path,None if body is None else json.dumps(body),{'Content-Type':'application/json',**(headers or {})})
        r=conn.getresponse(); data=r.read()
        try: data=json.loads(data)
        except ValueError: data=data.decode()
        return r.status,data
    finally: conn.close()
def expect(p,path,status=200,body=None,headers=None):
    code,data=http(p,path,body,headers)
    assert code==status,(path,code,status,data)
    return data
def serve(stack,cmd,env,log,p):
    stream=stack.enter_context(log.open('w'))
    proc=sp.Popen(cmd if isinstance(cmd,list) else [cmd],env=env,cwd=root,stdout=stream,stderr=stream)
    def stop():
        proc.terminate(); proc.wait(timeout=20)
    stack.callback(stop)
    for _ in range(350):
        if proc.poll() is not None: raise RuntimeError(log.read_text()[-2500:])
        try:
            if http(p,'/healthz')[0]==200:return
        except OSError: pass
        time.sleep(.1)
    raise RuntimeError(str(log)+' did not become ready')
def main():
    with tempfile.TemporaryDirectory(prefix='folio-episode-',dir='/tmp') as tmp, ExitStack() as stack:
        d=Path(tmp); env={k:v for k,v in os.environ.items() if k in ('HOME','PATH','TMPDIR','LANG','GOCACHE','GOPATH')}
        run(['initdb','-U','postgres','-A','trust','--no-locale','-E','UTF8','-D',d/'pg'],env)
        tcp='--tcp' in sys.argv
        pg_port=port() if tcp else 5432
        pg_host='127.0.0.1' if tcp else str(d)
        pg_opts=f"-h {pg_host} -p {pg_port} -k ''" if tcp else f"-h '' -k {d}"
        run(['pg_ctl','-D',d/'pg','-l',d/'pg.log','-o',pg_opts,'-w','start'],env)
        stack.callback(run,['pg_ctl','-D',d/'pg','-m','fast','-w','stop'],env)
        def dsn(n,user='postgres'): return f'postgresql://{user}@/{n}?host={pg_host}&port={pg_port}&sslmode=disable'
        def sql(n,cmd): return run(['psql','-XAt','-v','ON_ERROR_STOP=1',dsn(n),'-c',cmd],env)
        for name in ('knowledge','cn','global'):run(['createdb','-h',pg_host,'-p',str(pg_port),'-U','postgres',name],env)
        for name,proj,cmd in [('admin',knowledge/'apps/admin','knowledge'),('ops',knowledge/'apps/api','knowledge-ops'),
                              ('editor',knowledge/'apps/api','knowledge-content'),('cn',root/'folio-player/apps/api','api'),
                              ('global',root/'folio-global-reader/apps/api','api')]:build(proj,cmd,d/name)
        write={**env,'DATABASE_URL':dsn('knowledge'),'CONTENT_PUBLISH_DATABASE_URL':dsn('knowledge'),'KNOWLEDGE_ARCHIVE_DIR':str(d/'archive')}
        run([d/'admin','migrate'],write)
        sql('knowledge',"UPDATE knowledge_sources SET type='world-original' WHERE name='bebop-tv-guide'")
        run([d/'admin','source-import','bebop-tv-guide'],write)
        def edit(*args,stdin=None):return json.loads(run([d/'editor',*args],write,stdin))
        manuscript=json.loads(fixture.read_text()); manuscript['regions']={region:datetime.now(timezone.utc).isoformat() for region in ('cn','global')}
        assert edit('draft-save',work,chapter,'0','-',stdin=json.dumps(manuscript))==edit('draft-show',work,chapter)
        edit('changes','--limit','1')
        edit('preview',work,chapter,'ask-katerina',stdin='[{"action":"verify"}]')
        first=edit('episode-publish',work,chapter,'1'); assert first['revision']==1
        sql('knowledge','CREATE ROLE content_reader LOGIN; GRANT SELECT ON knowledge_content_pages,knowledge_content_publications TO content_reader')
        token=secrets.token_hex(32); content=port()
        serve(stack,d/'editor',{**env,'CONTENT_DATABASE_URL':dsn('knowledge','content_reader'),'CONTENT_LISTEN':f'127.0.0.1:{content}','CONTENT_ROLEPLAY_TOKEN':token},d/'content.log',content)
        material=f'/api/v1/knowledge/worlds/{work}/episodes/{chapter}/roleplay'
        expect(content,material,404)
        def create_reader(market, email):
            ident=uuid4(); cred=secrets.token_hex(32); digest=hashlib.sha256(cred.encode()).hexdigest()
            sql(market,f"INSERT INTO reader_identities(id,email) VALUES('{ident}','{email}'); INSERT INTO reader_sessions(digest,reader_id,expires_at) VALUES(decode('{digest}','hex'),'{ident}',now()+interval '1 hour')")
            return {'Authorization':'Bearer '+cred,'X-Reader-ID':str(ident)}

        paths={}; auths={}; other_auths={}; sessions={}; services={}; web={}
        activity='/api/v1/reader/activity'
        for market in ('cn','global'):
            p=port(); services[market]=p
            origin=f'http://127.0.0.1:{content}'
            serve(stack,d/market,{**env,'API_PORT':str(p),'API_HOST':'127.0.0.1','DATABASE_URL':dsn(market),'KNOWLEDGE_ARCHIVE_DIR':str(d/('archive-'+market)),
                  'CONTENT_API_URL':origin,'WEEKLY_CONTENT_API_URL':origin,'ROLEPLAY_CONTENT_API_URL':origin,'CONTENT_ROLEPLAY_TOKEN':token,
                  'FOLIO_GLOBAL_READER':str(market=='global').lower()},d/(market+'.log'),p)
            headers=auths[market]=create_reader(market,'demo@example.invalid')
            other=other_auths[market]=create_reader(market,'other@example.invalid')
            weekly=expect(p,'/api/v1/knowledge/weekly-updates?region='+market)['items']
            assert weekly==expect(content,'/api/v1/knowledge/weekly-updates?region='+market)['items']
            assert len(weekly)==1 and set(weekly[0])=={'work','chapter','workName','episode','href','airedAt','status'}
            assert weekly[0]['href']==first['href'] and weekly[0]['status']=='aired'
            prefix='/api/v1/'+('global-reader' if market=='global' else 'reader')
            path=paths[market]=prefix+f'/roleplay/{work}/{chapter}'
            follows=prefix+'/weekly-follows'
            expect(p,follows,401)
            assert expect(p,follows,headers=headers)=={'works':[]}
            assert expect(p,follows,body={'work':work,'following':True},headers=headers)=={'works':[work]}
            assert expect(p,follows,headers=other)=={'works':[]}
            assert expect(p,follows,body={'work':work,'following':False},headers=headers)=={'works':[]}
            expect(p,follows,404,{'work':'unpublished','following':True},headers)
            mismatch={**headers,'X-Reader-ID':other['X-Reader-ID']}
            expect(p,follows,409,headers=mismatch)
            expect(p,path+'/guess',401)
            expect(p,path+'/guess',403,headers=headers)
            status=expect(p,path+'/status')
            status_keys={'episode','status','title'}
            if market=='cn':
                status_keys.add('revision')
                assert status['revision']==1
            assert {'episode','status'} <= set(status) <= status_keys,status
            unseen=expect(p,path,headers=headers); assert not unseen.get('entries') and not unseen.get('editorial')
            watched=expect(p,path+'/confirm',body={'watched':True},headers=headers)
            assert watched['editorial']['predictions'] and watched['revision']==1
            assert expect(p,path+'/guess',headers=headers)=={'guess':None,'closed':False}
            for bad_guess in ({'revision':1},{'revision':1,'predictionIndex':999},{'revision':1,'predictionIndex':0,'note':'猜'*301}):
                expect(p,path+'/guess',400,bad_guess,headers)
            guess={'revision':1,'predictionIndex':0,'note':market+' 原集旧猜想'}
            assert expect(p,path+'/guess',body=guess,headers=headers)=={'guess':guess}
            assert expect(p,path+'/guess',headers=headers)=={'guess':guess,'closed':False}
            expect(p,path+'/guess',409,headers=mismatch)
            scene=first['publication']['scenes'][0]; sid=str(uuid4()); sessions[market]=sid
            expect(p,path+'/sessions',body={'id':sid,'scene':scene['id'],'readerIdentity':scene.get('readerIdentity','')},headers=headers)
            turn={'id':str(uuid4()),'action':'verify','locale':'zh-CN'}
            answer=expect(p,path+'/sessions/'+sid,body=turn,headers=headers)
            assert answer.get('evidence') and expect(p,path+'/sessions/'+sid,body=turn,headers=headers)==answer
            watch_path=prefix+f'/weekly-watches?episode={work}%2F{chapter}'
            assert expect(p,watch_path,headers=headers)=={'watched':[f'{work}/{chapter}']}
            turn_fixture={'answer':'fixture-private-turn'}
            if market=='cn':
                turn_fixture.update(id=str(uuid4()),action='speak',text='fixture-private-question',mode='acting')
            sql(market,f"UPDATE reader_roleplay_sessions SET state=jsonb_set(state,'{{turns}}', (state->'turns')||'{json.dumps(turn_fixture)}'::jsonb) WHERE id='{sid}'")
            assert expect(p,watch_path,headers=headers)=={'watched':[f'{work}/{chapter}'],'chatted':[f'{work}/{chapter}']}
            assert expect(p,watch_path,headers=other)=={'watched':[]}
            if market=='cn':
                listed=expect(p,activity,headers=headers)['conversations']
                assert len(listed)==1 and listed[0].pop('updatedAt')>0,listed
                assert listed==[{'kind':'roleplay','work':work,'chapter':chapter,'scene':scene['id'],
                                'sessionId':sid,'revision':1,'episode':1,'characterName':scene['characterName']}],listed
            times=[]
            for _ in range(100):
                start=time.perf_counter();expect(p,path,headers=headers);times.append((time.perf_counter()-start)*1000)
            print(market,'episode API -> shared content + reader DB, local sequential 100 requests, p95 %.2f ms'%sorted(times)[94],flush=True)
            if '--web' in sys.argv:
                site=root/('folio-player' if market=='cn' else 'folio-global-reader')
                bundle=site/'apps/web/dist/reader-api/reader-api.js'; assert bundle.is_file(),f'build {site.name} web first'
                webport=port(); web[market]=webport
                serve(stack,['node',bundle],{**env,'READER_API_PORT':str(webport),'KNOWLEDGE_API_URL':f'http://127.0.0.1:{p}',
                      'SITE_URL':'https://reader.example','FOLIO_GLOBAL_PUBLIC_ONLY':'true','FOLIO_GLOBAL_READER':str(market=='global').lower(),'NODE_ENV':'development','GLOBAL_CONTENT_API_URL':f'http://127.0.0.1:{content}'},d/(market+'-web.log'),webport)
                home='/' if market=='cn' else '/en/'
                page=first['href'] if market=='cn' else first['href'].replace('/work/','/en/anime/')
                homepage=expect(webport,home); assert 'roleplay=1' in homepage,(market,'weekly link absent')
                times=[]
                for _ in range(100):
                    start=time.perf_counter(); html=expect(webport,page+'?roleplay=1')
                    times.append((time.perf_counter()-start)*1000)
                    assert scene['opening'] not in html and manuscript['editorial']['predictions'][0]['title'] not in html
                    assert 'episode-roleplay' in html,(market,'missing safe role entry')
                print(market,'public safe HTML -> upstream, localhost sequential 100 requests, p95 %.2f ms'%sorted(times)[94],flush=True)
        expect(services['global'],paths['global'],401,headers=auths['cn'])
        expect(services['global'],paths['global']+'/guess',401,headers=auths['cn'])
        expect(services['cn'],paths['cn']+'/reveal',401,headers=auths['global'])
        changed=manuscript; changed['editorial']['commentary'][0]['text']+='（本地更正）'
        edit('draft-save',work,chapter,'1','-',stdin=json.dumps(changed))
        fix=edit('episode-correct',work,chapter,'1','2')
        assert fix['revision']==2 and fix['href']==first['href']
        for market,p in services.items():
            status=expect(p,paths[market],headers=auths[market]);assert '本地更正' in str(status) and status['revision']==2
            assert expect(p,paths[market]+'/guess',headers=auths[market])=={'guess':None,'closed':False}
            expect(p,paths[market]+'/guess',409,{'revision':1,'predictionIndex':0},auths[market])
            expect(p,paths[market]+'/guess',200,{'revision':2,'predictionIndex':0},auths[market])
            count=sql(market,f"SELECT count(*) FROM reader_episode_guesses WHERE work='{work}'")
            assert count.strip()=='2',count
            expect(p,paths[market]+'/sessions/'+sessions[market],409,{'id':str(uuid4()),'action':'verify','locale':'zh-CN'},auths[market])
        withdrawn=edit('episode-withdraw',work,chapter,'2')
        assert withdrawn['revision']==3 and withdrawn['href']==first['href']
        for market,p in services.items():
            expect(p,paths[market]+'/status',404)
            assert expect(content,'/api/v1/knowledge/weekly-updates?region='+market)['items']==[]
        expect(content,f'/api/v1/knowledge/worlds/{work}/chapters/{chapter}')
        expect(content,material,404,headers={'Authorization':'Bearer '+token})
        assert edit('release-show',work,chapter,'1')['href']==first['href']
        # A season entry reaches the shared content via normalized private ingress and explicit publication.
        service_port=port()
        discovery_token, editor_token=secrets.token_hex(32),secrets.token_hex(32)
        ops_env={**write,'KNOWLEDGE_OPS_LISTEN':f'127.0.0.1:{service_port}',
                 'KNOWLEDGE_DISCOVERY_TOKEN':discovery_token,'KNOWLEDGE_EDITOR_TOKEN':editor_token}
        serve(stack,d/'ops',ops_env,d/'ops.log',service_port)
        discovery_headers={'Authorization':'Bearer '+discovery_token}
        stamp=(datetime.now(timezone.utc)-timedelta(minutes=1)).isoformat()
        collected_work={'record_key':'123','external_work_id':'123','region':'JP','kind':'work',
                        'source_url':'https://bgm.tv/subject/123','payload':{'title':'Local season fixture'}}
        records=[]
        for number in (1,2):
            external=str(12300+number)
            base={'external_work_id':'123','episode':number,'source_url':f'https://bgm.tv/ep/{external}'}
            records.extend([
                {**base,'record_key':external,'region':'JP','kind':'episode',
                 'payload':{'title':'upstream hidden title','external_episode_id':external}},
                {**base,'record_key':external+':CN','region':'CN','kind':'schedule',
                 'payload':{'aired_at':stamp,'status':'aired','external_episode_id':external}},
            ])
        batches=[{'source':'bangumi','scope':'calendar','records':[collected_work]},
                 {'source':'bangumi','scope':'episodes:123','records':records}]
        ingress='/internal/ops/ingest'
        for batch in batches:
            assert expect(service_port,ingress,body=batch,headers=discovery_headers)=={'ok':True}
        changes=edit('changes','--external-work-id','123')
        assert changes['items']
        for batch in batches:
            assert expect(service_port,ingress,body=batch,headers=discovery_headers)=={'ok':True}
        assert edit('changes','--after',str(changes['nextAfter']))['items']==[]
        new='harbor-frequency'
        def editor_operation(operation, body, key=None, status=200):
            headers={'Authorization':'Bearer '+editor_token}
            if key:
                headers.update({'X-Folio-Ops-Email':'editor@example.invalid','Idempotency-Key':key})
            return expect(service_port,'/internal/ops/'+operation,status,body,headers)
        assert editor_operation('bind',{'work':new,'externalWorkId':'123','title':'Local season fixture'},'fixture-bind')=={'work':new}
        def series_draft(n):
            body=json.loads((fixtures/'weekly'/new/f'episode-{n}.json').read_text())
            body['regions']={region:datetime.now(timezone.utc).isoformat() for region in services}
            body['regions']['cn']=stamp
            return body
        def publish_series(n, body):
            ch=f'episode-{n}'
            episode={'work':new,'chapter':ch}
            saved=editor_operation('save',{**episode,'draftRevision':0,'body':body},f'fixture-save-{n}')
            assert saved['draftRevision']==1 and not saved['live']
            scene=body['scenes'][0]
            preview=editor_operation('preview',{**episode,'draftRevision':1,'sceneId':scene['id']})
            assert preview=={'opening':scene['opening'],'introduction':body['reading']['introduction']}
            expect(content,f'/api/v1/knowledge/worlds/{new}/chapters/{ch}',404)
            request={**episode,'draftRevision':1,'releaseRevision':0}
            published=editor_operation('publish',request,f'fixture-publish-{n}')
            assert published['releaseRevision']==1 and published['live']
            assert editor_operation('publish',request,f'fixture-publish-{n}')==published
            assert editor_operation('publish',request,f'stale-publish-{n}',status=409)['error']
            return edit('release-show',new,ch,'1')
        def series_path(market,n):
            return paths[market].split('/roleplay/')[0]+f'/roleplay/{new}/episode-{n}'
        def verify_publication(n, pub, body):
            for market,p in services.items():
                lst=expect(p,'/api/v1/knowledge/weekly-updates?region='+market)['items']
                assert any(x['work']==new and x['episode']==n and x['href']==pub['href'] for x in lst),lst
                if market in web:
                    path=pub['href'] if market=='cn' else pub['href'].replace('/work/','/en/anime/')
                    html=expect(web[market],path)
                    assert body['reading']['paragraphs'][0] in html and 'upstream hidden title' not in html

        opening=series_draft(1)
        alternate=copy.deepcopy(opening['editorial']['predictions'][0])
        alternate['title']='另一种走向'
        opening['editorial']['predictions'].append(alternate)
        first_series=publish_series(1,opening)
        verify_publication(1,first_series,opening)
        run([sys.executable,knowledge/'apps/admin/ops/verify-handoff.py','--approved-change','integration-fixture',
             '--work',new,'--chapter','episode-1','--revision','1','--ops-port',str(service_port),'--content-port',str(content)],ops_env)
        no_guess={market:create_reader(market,'no-guess@example.invalid') for market in services}
        stale={market:create_reader(market,'stale@example.invalid') for market in services}
        for market,p in services.items():
            series=series_path(market,1)
            expect(p,series+'/confirm',body={'watched':True},headers=stale[market])
            expect(p,series+'/guess',body={'revision':1,'predictionIndex':0,'note':market+'旧版猜想'},headers=stale[market])
        opening['editorial']['predictions'][0]['title']+='（更正后）'
        edit('draft-save',new,'episode-1','1','-',stdin=json.dumps(opening))
        edit('episode-correct',new,'episode-1','1','2')
        for market,p in services.items():
            series=series_path(market,1)
            for account in (auths[market],other_auths[market]):
                expect(p,series+'/confirm',body={'watched':True},headers=account)
            guess={'revision':2,'predictionIndex':0}
            if market=='cn':
                guess['note']='自己的私密观察'
            assert expect(p,series+'/guess',body=guess,headers=auths[market])=={'guess':guess}
            expect(p,series+'/guess',body={'revision':2,'predictionIndex':1},headers=other_auths[market])

        next_body=series_draft(2)
        next_body['editorial']['followups'][0]['revision']=2
        next_body['regions']['global']=(datetime.now(timezone.utc)+timedelta(minutes=2)).isoformat()
        second_series=publish_series(2,next_body)
        expect(services['global'],series_path('global',2)+'/confirm',404,{'watched':True},auths['global'])
        assert expect(services['global'],series_path('global',1)+'/guess',headers=auths['global'])['closed'] is False
        assert expect(services['cn'],series_path('cn',1)+'/guess',headers=auths['cn'])['closed'] is True
        expect(services['cn'],series_path('cn',1)+'/guess',409,{'revision':2,'predictionIndex':0},auths['cn'])
        next_body['regions']['global']=datetime.now(timezone.utc).isoformat()
        edit('draft-save',new,'episode-2','1','-',stdin=json.dumps(next_body))
        second_series=edit('episode-correct',new,'episode-2','1','2')
        verify_publication(2,second_series,next_body)
        for market,p in services.items():
            earlier, later=series_path(market,1),series_path(market,2)
            account, other=auths[market],other_auths[market]
            expected_status={'episode':2,'title':second_series['publication']['title'],'status':'aired'}
            if market=='cn':expected_status['revision']=2
            assert expect(p,later+'/status')==expected_status
            expect(p,later+'/reveal',403,headers=account)
            if market=='cn':
                pending=expect(p,activity,headers=account)
                assert set(pending)=={'conversations','guesses'} and pending['conversations']==[],pending
                assert len(pending['guesses'])==1,pending
                guess=pending['guesses'][0]
                assert type(guess['updatedAt']) is int and guess['updatedAt']>0,guess
                assert guess=={'work':new,'chapter':'episode-1','revision':2,'predictionIndex':0,
                               'episode':1,'revealChapter':'episode-2','revealEpisode':2,'watched':False,
                               'updatedAt':guess['updatedAt']},guess
                alternate=expect(p,activity,headers=other)['guesses']
                assert len(alternate)==1 and alternate[0]['predictionIndex']==1 and 'revealChapter' not in alternate[0],alternate
            for signed_in in (account,other,no_guess[market],stale[market]):
                expect(p,later+'/confirm',body={'watched':True},headers=signed_in)
            if market=='cn':
                assert expect(p,activity,headers=account)=={'conversations':[],'guesses':[{**guess,'watched':True}]}
            with ThreadPoolExecutor(max_workers=3) as requests:
                revealing=requests.submit(expect,p,later+'/reveal',headers=account)
                other_reveal=requests.submit(expect,p,later+'/reveal',headers=other)
                late_guess=requests.submit(expect,p,earlier+'/guess',409,{'revision':2,'predictionIndex':0},account)
                reveal=revealing.result()['items']
                assert other_reveal.result()=={'items':[]}
                assert late_guess.result()['code']=='guess_closed'
            assert len(reveal)==1,reveal
            row=reveal[0]
            assert row['sourceChapter']=='episode-1' and row['sourceRevision']==2 and row['predictionIndex']==0
            assert row['title']==opening['editorial']['predictions'][0]['title']
            assert row['outcome']=='confirmed' and row['reason'] and row['evidence']
            assert row.get('myNote')==('自己的私密观察' if market=='cn' else None)
            for signed_in in (no_guess[market],stale[market]):
                assert expect(p,later+'/reveal',headers=signed_in)=={'items':[]}
        withdrawn_series=editor_operation('withdraw',{'work':new,'chapter':'episode-2','releaseRevision':2},'fixture-withdraw')
        assert withdrawn_series['releaseRevision']==3 and not withdrawn_series['live']
        for market,p in services.items():
            expect(p,series_path(market,2)+'/reveal',404,headers=auths[market])
            assert expect(p,series_path(market,1)+'/guess',headers=auths[market])['closed'] is True
        edit('episode-correct',new,'episode-2','3','2')
        edit('episode-withdraw',new,'episode-1','2')
        expect(content,f'/api/v1/knowledge/worlds/{new}/chapters/episode-1',404)
        expect(content,f'/api/v1/knowledge/worlds/{new}/chapters/episode-2')
        for market,p in services.items():
            later=series_path(market,2)
            assert expect(p,later+'/reveal',headers=auths[market])=={'items':[]}
            episode=expect(p,later,headers=auths[market])
            assert not episode['editorial'].get('followups'),episode['editorial']
        edit('episode-correct',new,'episode-1','3','2')
        for market,p in services.items():
            assert expect(p,series_path(market,2)+'/reveal',headers=auths[market])=={'items':[]}
            prefix=paths[market].split('/roleplay/')[0]
            expect(p,prefix+'/weekly-follows',body={'work':new,'following':True},headers=auths[market])
            reader=auths[market]['X-Reader-ID']
            if market=='cn':
                expect(p,prefix+'/native/account/delete',204,{'confirm':True},auths[market])
            else:
                sql(market,f"DELETE FROM reader_identities WHERE id='{reader}'")
            for table in ('reader_work_follows','reader_episode_guesses','reader_episode_guess_locks'):
                assert sql(market,f"SELECT count(*) FROM {table} WHERE reader_id='{reader}'").strip()=='0',table
            expect(p,prefix+'/weekly-follows',401,headers=auths[market])
        print('PASS: local catalogue import, private source ingress and handoff, both public APIs, regional air time, watch confirmation, roleplay revision, withdrawal')
        print('PASS: private follows and guesses, pinned revisions, matched reveals, account/site isolation, deletion')
if __name__=='__main__':main()
