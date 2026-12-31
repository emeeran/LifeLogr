import os, sqlite3
import common
from common import ok
S=common.scratch(); D=S+'/data'; W=S+'/web'; os.makedirs(W); open(W+'/index.html','w').write('<p>hi')
A='/api/v1/entries'; p=common.Server(D,W); r=p.r
s,e=r('POST',A,{'entry_date':'2026-12-30','title':'முதல்','body':'hello chai'}); ok('create 201',s==201 and e['title']=='முதல்',(s,e))
s,l=r('GET',A+'?offset=0&limit=10'); ok('list',s==200 and l['total']==1,(s,l))
s,x=r('GET',A+'/search?q=chai'); ok('search',s==200 and x['total']==1,(s,x))
s,x=r('GET',A+'/search'); ok('search without q 422',s==422,(s,x))
s,x=r('GET',A+'?limit=abc'); ok('bad limit 422',s==422,(s,x))
s,x=r('PATCH',A+'/1',{'mood':'calm'}); ok('patch',s==200 and x['mood']=='calm' and x['body']=='hello chai',(s,x))
s,x=r('PATCH',A+'/1','{},"id":2'); ok('argument smuggling refused',s==422,(s,x))
s,x=r('GET',A+'/abc'); ok('bad id 422',s==422,(s,x))
s,x=r('GET',A,Host='evil.com'); ok('rebinding host 403',s==403,(s,x))
s,x=r('POST',A,{'entry_date':'2026-01-01','body':'x'},Origin='http://evil.com'); ok('cross-site post 403',s==403,(s,x))
big='a'*3_000_000; s,x=r('POST',A,{'entry_date':'2026-01-01','body':big}); ok('over 1M chars 422, not a dropped connection',s==422,(s,str(x)[:120]))
big='அ'*900_000; s,x=r('POST',A,{'entry_date':'2026-01-01','body':big},); ok('2.7MB Tamil body saved',s==201 and x['body']==big,(s,str(x)[:120]))
s,x=r('GET','/../../etc/passwd'); ok('no path traversal',s in(400,404),(s,x))
s,x=r('DELETE',A+'/1'); ok('delete 204',s==204,(s,x))
p.stop(); p.start()
s,x=r('GET',A+'/trash'); ok('trash survives kill -9',s==200 and x['total']==1,(s,x))
s,x=r('POST',A+'/1/restore'); ok('restore',s==200 and x['body']=='hello chai',(s,x))
p.stop()
c=sqlite3.connect(D+'/lifelogr.db'); ok('stock SQLite integrity',c.execute('pragma integrity_check').fetchall()==[('ok',)]); 
c.execute("insert into entries_fts(entries_fts) values('integrity-check')"); ok('stock SQLite FTS integrity',True)
common.finish()
