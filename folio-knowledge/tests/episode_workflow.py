"""Integration exercise on a new, local Unix-socket-only PostgreSQL cluster."""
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
from contextlib import ExitStack
from datetime import datetime,timezone
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from uuid import uuid4

root=Path(__file__).resolve().parents[2]
knowledge=root/'folio-knowledge'
fixture=knowledge/'apps/api/cmd/knowledge-content/testdata/bebop-episode-1.json'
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
        run(['pg_ctl','-D',d/'pg','-l',d/'pg.log','-o',f"-h '' -k {d}",'-w','start'],env)
        stack.callback(run,['pg_ctl','-D',d/'pg','-m','fast','-w','stop'],env)
        def dsn(n,user='postgres'): return f'postgresql://{user}@/{n}?host={d}&sslmode=disable'
        def sql(n,cmd): return run(['psql','-XAt','-v','ON_ERROR_STOP=1',dsn(n),'-c',cmd],env)
        for name in ('knowledge','cn','global'):run(['createdb','-h',d,'-U','postgres',name],env)
        for name,proj,cmd in [('admin',knowledge/'apps/sync','knowledge'),('sync',knowledge/'apps/sync','sync'),
                              ('editor',knowledge/'apps/api','knowledge-content'),('cn',root/'folio-player/apps/api','api'),
                              ('global',root/'folio-global-reader/apps/api','api')]:build(proj,cmd,d/name)
        write={**env,'DATABASE_URL':dsn('knowledge'),'CONTENT_PUBLISH_DATABASE_URL':dsn('knowledge'),'KNOWLEDGE_ARCHIVE_DIR':str(d/'archive'),'OPS_NODE_NAME':'isolated'}
        run([d/'admin','migrate'],write)
        sql('knowledge',"UPDATE knowledge_sources SET type='world-original' WHERE name='bebop-tv-guide'")
        run([d/'sync','-legacy','-once','-source','bebop-tv-guide'],write)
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
        paths={}; auths={}; sessions={}; services={}; web={}
        for market in ('cn','global'):
            p=port(); services[market]=p
            serve(stack,d/market,{**env,'API_PORT':str(p),'API_HOST':'127.0.0.1','DATABASE_URL':dsn(market),'KNOWLEDGE_ARCHIVE_DIR':str(d/('archive-'+market)),
                  'CONTENT_API_URL':f'http://127.0.0.1:{content}','CONTENT_ROLEPLAY_TOKEN':token,'FOLIO_GLOBAL_READER':str(market=='global').lower()},d/(market+'.log'),p)
            ident=uuid4(); cred=secrets.token_hex(32); h=hashlib.sha256(cred.encode()).hexdigest()
            sql(market,f"INSERT INTO reader_identities(id,email) VALUES('{ident}','demo@example.invalid'); INSERT INTO reader_sessions(digest,reader_id,expires_at) VALUES(decode('{h}','hex'),'{ident}',now()+interval '1 hour')")
            weekly=expect(content,'/api/v1/knowledge/weekly-updates?region='+market)['items']
            assert len(weekly)==1 and set(weekly[0])=={'work','chapter','workName','episode','href','airedAt','status'}
            assert weekly[0]['href']==first['href'] and weekly[0]['status']=='aired'
            path='/api/v1/'+('global-reader' if market=='global' else 'reader')+f'/roleplay/{work}/{chapter}'
            paths[market]=path;headers=auths[market]={'Authorization':'Bearer '+cred,'X-Reader-ID':str(ident)}
            status=expect(p,path+'/status'); assert {'episode','status'} <= set(status) <= {'episode','status','title'}
            unseen=expect(p,path,headers=headers); assert not unseen.get('entries') and not unseen.get('editorial')
            watched=expect(p,path+'/confirm',body={'watched':True},headers=headers)
            assert watched['editorial']['predictions']
            scene=first['publication']['scenes'][0]; sid=str(uuid4()); sessions[market]=sid
            expect(p,path+'/sessions',body={'id':sid,'scene':scene['id'],'readerIdentity':scene.get('readerIdentity','')},headers=headers)
            turn={'id':str(uuid4()),'action':'verify','locale':'zh-CN'}
            answer=expect(p,path+'/sessions/'+sid,body=turn,headers=headers)
            assert answer.get('evidence') and expect(p,path+'/sessions/'+sid,body=turn,headers=headers)==answer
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
        changed=manuscript; changed['editorial']['commentary'][0]['text']+='（本地更正）'
        edit('draft-save',work,chapter,'1','-',stdin=json.dumps(changed))
        fix=edit('episode-correct',work,chapter,'1','2')
        assert fix['revision']==2 and fix['href']==first['href']
        for market,p in services.items():
            status=expect(p,paths[market],headers=auths[market]);assert '本地更正' in str(status)
            expect(p,paths[market]+'/sessions/'+sessions[market],409,{'id':str(uuid4()),'action':'verify','locale':'zh-CN'},auths[market])
        withdrawn=edit('episode-withdraw',work,chapter,'2')
        assert withdrawn['revision']==3 and withdrawn['href']==first['href']
        for market,p in services.items():
            expect(p,paths[market]+'/status',404)
            assert expect(content,'/api/v1/knowledge/weekly-updates?region='+market)['items']==[]
        expect(content,f'/api/v1/knowledge/worlds/{work}/chapters/{chapter}')
        expect(content,material,404,headers={'Authorization':'Bearer '+token})
        assert edit('release-show',work,chapter,'1')['href']==first['href']
        # A new season entry must reach public pages without legacy catalogue ingestion.
        class Source(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def do_GET(self):
                today=datetime.now(timezone.utc).date().isoformat()
                if self.path=='/calendar':
                    payload=[{'weekday':{'id':4},'items':[{'id':123,'type':2,'name':'Local season fixture','air_date':today,'collection':{'doing':4}}]}]
                elif self.path.startswith('/v0/episodes?'):
                    payload={'total':2,'data':[{'id':n,'subject_id':123,'type':0,'ep':n,'sort':n,'airdate':today,'name':'upstream hidden title'} for n in (1,2)]}
                else:
                    self.send_error(404);return
                raw=json.dumps(payload).encode()
                self.send_response(200);self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
        source=ThreadingHTTPServer(('127.0.0.1',0),Source);Thread(target=source.serve_forever,daemon=True).start()
        try:
            fetch={**write,'FOLIO_FOLLOW_BANGUMI_URL':f'http://127.0.0.1:{source.server_port}'}
            cmd=[d/'sync','-once','-source','bangumi','-subject','123']
            run(cmd,fetch); changes=edit('changes','--external-work-id','123');assert changes['items']
            run(cmd,fetch); assert edit('changes','--after',str(changes['nextAfter']))['items']==[]
        finally:source.shutdown();source.server_close()
        new='season-fixture'
        edit('work-bind',new,'bangumi','123')
        for n in (1,2):
            ch=f'episode-{n}'; body=copy.deepcopy(manuscript);body['episode']=n
            body['reading']={'introduction':'Isolated reading guide','paragraphs':[f'Local chapter {n} copy']}
            for obj in [*body['scenes'],*body['editorial']['facts'],*body['editorial']['commentary']]:
                for e in obj['evidence']:e.update(chapter=ch,url=f'https://bgm.tv/ep/{n}')
            edit('draft-save',new,ch,'0','-',stdin=json.dumps(body));pub=edit('episode-publish',new,ch,'1')
            for market in services:
                lst=expect(content,'/api/v1/knowledge/weekly-updates?region='+market)['items']
                assert any(x['work']==new and x['episode']==n and x['href']==pub['href'] for x in lst)
                if market in web:
                    path=pub['href'] if market=='cn' else pub['href'].replace('/work/','/en/anime/')
                    html=expect(web[market],path); assert f'Local chapter {n} copy' in html and 'upstream hidden title' not in html
        edit('episode-withdraw',new,'episode-1','1')
        expect(content,f'/api/v1/knowledge/worlds/{new}/chapters/episode-1',404)
        expect(content,f'/api/v1/knowledge/worlds/{new}/chapters/episode-2')
        print('PASS: collected a new series from fixture HTTP, deduplicated, published two new chapters to both markets, withdrew one')
        print('PASS: draft recovery, preview, both sites, watch gate, repeat turn, site isolation, correction, stable href, withdrawal, historical revision')
if __name__=='__main__':main()
