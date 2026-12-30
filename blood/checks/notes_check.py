import atexit,sys,tempfile,json,subprocess,time,urllib.request,urllib.error,shutil,os
d=tempfile.mkdtemp(prefix='lifelogr-check-'); atexit.register(shutil.rmtree,d,ignore_errors=True)
B=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','build','')
p=subprocess.Popen([B+'lifelogr-server',d,B+'web','8796'],stderr=subprocess.DEVNULL); atexit.register(p.kill)
def r(m,u,b=None,raw=None):
    q=urllib.request.Request('http://127.0.0.1:8796/api/v1'+u,method=m,data=raw if raw is not None else (json.dumps(b).encode() if b is not None else None))
    try:
        x=urllib.request.urlopen(q,timeout=5); t=x.read(); return x.status,json.loads(t) if t else None
    except urllib.error.HTTPError as e: 
        t=e.read(); return e.code,(json.loads(t) if t[:1] in b'{[' else None)
bad=0
def ok(n,c,*i):
    global bad; print('PASS' if c else 'FAIL',n,*([] if c else i)); bad+=not c
try:
    for _ in range(50):
        try: r('GET','/tags'); break
        except OSError: time.sleep(.1)
    s,f=r('POST','/notes/folders',{'name':'Work'}); ok('folder 201',s==201,s,f)
    s,n=r('POST','/notes',{'title':'Plan','body':'#தமிழ் #tea','folder_id':f['id']}); ok('note 201 with Tamil tag',s==201 and [t['name'] for t in n['tags']]==['தமிழ்','tea'],s,n)
    ok('filter by folder',r('GET',f"/notes?folder_id={f['id']}")[1]['total']==1)
    ok('unfiled filter',r('GET','/notes?folder_id=-1')[1]['total']==0)
    ok('bad folder 422',r('GET','/notes?folder_id=x')[0]==422)
    s,g=r('POST',f"/notes/{n['id']}/pages",{'title':'P1','body':'page'}); ok('page 201',s==201,s,g)
    ok('page patch',r('PATCH',f"/notes/{n['id']}/pages/{g['id']}",{'body':'new'})[1]['body']=='new')
    ok('page of another note 404',r('PATCH',f"/notes/999/pages/{g['id']}",{'body':'x'})[0]==404)
    ok('pin',r('PATCH',f"/notes/{n['id']}/pin",{'is_pinned':True})[1]['is_pinned'] is True)
    ok('pinned filter',r('GET','/notes?is_pinned=true')[1]['total']==1 and r('GET','/notes?is_pinned=false')[1]['total']==0)
    r('POST','/notes',{'title':'Ref','body':'see [[Plan]]'}); ok('backlinks',[x['title'] for x in r('GET',f"/notes/{n['id']}/backlinks")[1]]==['Ref'])
    ok('search',r('GET','/notes/search?q=tea')[1]['total']==1)
    ok('smuggling refused',r('PATCH',f"/notes/{n['id']}",raw=b'{"body":"x"},"id":2')[0]==422)
    ok('delete 204',r('DELETE',f"/notes/{n['id']}")[0]==204); ok('gone 404',r('GET',f"/notes/{n['id']}")[0]==404)
    ok('restore keeps pages',len(r('POST',f"/notes/{n['id']}/restore")[1]['pages'])==1)
    ok('folder delete keeps note',r('DELETE',f"/notes/folders/{f['id']}")[0]==204 and r('GET',f"/notes/{n['id']}")[1]['folder_id'] is None)
    ok('tags list',{t['name'] for t in r('GET','/tags')[1]}=={'தமிழ்','tea'})
    ok('template',r('POST','/templates',{'name':'Day','body':'# Day'})[0]==201 and len(r('GET','/templates')[1])>=1)
    ok('unknown route 404',r('GET','/nope')[0]==404) 
finally: p.kill(); p.wait()
print('failures',bad)
sys.exit(bool(bad))
