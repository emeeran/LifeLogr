import atexit, tempfile, subprocess, http.client, json, time, os, shutil, sqlite3, sys
S=tempfile.mkdtemp(prefix='lifelogr-check-'); B=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','build','lifelogr-server'); P=8795
D=S+'/data'; W=S+'/web'; shutil.rmtree(D,ignore_errors=True); os.makedirs(W,exist_ok=True); open(W+'/index.html','w').write('<p>hi')
atexit.register(shutil.rmtree,S,ignore_errors=True)
def start():
    p=subprocess.Popen([B,D,W,str(P)],stderr=subprocess.PIPE,text=True)
    for _ in range(100):
        try: c=http.client.HTTPConnection('127.0.0.1',P,timeout=1); c.request('GET','/'); c.getresponse().read(); return p
        except OSError: time.sleep(.05)
    p.kill(); print(p.stderr.read()); sys.exit('server never came up')
def r(m,path,body=None,**h):
    c=http.client.HTTPConnection('127.0.0.1',P,timeout=10)
    if isinstance(body,(dict,list)): body=json.dumps(body)
    c.request(m,path,body,{k.replace('_','-'):v for k,v in h.items()}); x=c.getresponse(); t=x.read()
    try: return x.status,json.loads(t)
    except ValueError: return x.status,t
bad=0
def ok(n,c,got=None):
    global bad; print('PASS' if c else 'FAIL',n,'' if c else got); bad+=not c
A='/api/v1/entries'; p=start()
r('POST','/api/v1/tags',{'name':'சென்னை'})
s,x=r('POST',A,{'entry_date':'2025-12-30','body':'one chai','tag_ids':[1]}); ok('create with tag',s==201 and x['tags'][0]['name']=='சென்னை',(s,x))
r('POST',A,{'entry_date':'2025-12-30','body':'two chai'}); r('POST',A,{'entry_date':'2026-12-29','body':'x'})
s,x=r('GET',A+'?tag_ids=1&year=2025&month=12'); ok('filter',s==200 and x['total']==1,(s,x))
s,x=r('GET',A+'?month=13'); ok('bad month 422',s==422,(s,x))
s,x=r('GET',A+'/calendar/2025/12'); ok('calendar',s==200 and len(x)==2,(s,x))
s,x=r('GET',A+'/on-this-day?today=2026-12-30'); ok('on this day',s==200 and len(x)==2,(s,x))
s,x=r('GET',A+'/stats?weeks=4&today=2026-12-30'); ok('stats',s==200 and x['current_streak']==1 and len(x['weekly'])==4,(s,x))
s,x=r('GET',A+'/stats'); ok('stats without weeks 422',s==422,(s,x))
s,x=r('GET','/api/v1/search?q=chai&mode=hybrid'); ok('search all',s==200 and x['total']==2,(s,x))
s,x=r('POST',A+'/merge',{'entry_ids':[1,2]}); ok('merge',s==200 and x['body']=='one chai\n\n---\n\ntwo chai',(s,x))
s,x=r('POST',A+'/merge','not json'); ok('merge with bad json 422',s==422,(s,x))
s,x=r('GET',A+'/trash'); ok('merged entry is in trash',x['total']==1,(s,x))
s,x=r('GET','/api/v1/drafts'); ok('no draft is null',s==200 and x is None,(s,x))
s,x=r('PUT','/api/v1/drafts',{'body':'half'}); ok('save draft',s==200,(s,x))
s,x=r('GET','/api/v1/drafts'); ok('draft back',x['body']=='half',(s,x))
s,x=r('GET','/api/v1/system/integrity'); ok('health',s==200 and x['summary']['ok']==3,(s,x))
p.kill(); p.wait(); c=sqlite3.connect(D+'/lifelogr.db'); ok('stock SQLite integrity',c.execute('pragma integrity_check').fetchall()==[('ok',)])
print('failures:',bad)
sys.exit(bool(bad))
