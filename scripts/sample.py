import sqlite3,time,sys
from pathlib import Path
if len(sys.argv)!=3:
 raise SystemExit('Usage: python scripts/sample.py OUTPUT_FOLDER ROW_COUNT')
folder=Path(sys.argv[1])
folder.mkdir(parents=True,exist_ok=True)
n=int(sys.argv[2])
if n<1:raise SystemExit('Use a positive row count')
p=folder/('family%d.db'%n)
p.touch(exist_ok=False)
t=time.monotonic()
with sqlite3.connect(p) as c:
 c.executescript('PRAGMA synchronous=OFF; PRAGMA journal_mode=OFF; PRAGMA cache_size=-32768; PRAGMA page_size=8192; CREATE TABLE data(record_id TEXT,first_name TEXT, last_name TEXT, city TEXT,street TEXT,house_number TEXT,parent1_id TEXT,parent2_id TEXT,spouse_id TEXT,children TEXT,notes TEXT);')
 for st in range(0,n,1000000):
  c.execute("""WITH RECURSIVE seq(j) AS (SELECT ? UNION ALL SELECT j+1 FROM seq WHERE j<?),
 raw(i) AS (SELECT (j*91987+12345)%? FROM seq)
 INSERT INTO data SELECT 'R'||(i+10000000),'דוגמה'||char(1488+i%26,1488+(i/26)%26,1488+(i/676)%26),'משפחה'||(i/5%10789),'יישוב'||(i/50000%71),'רחוב'||(i/500%97),1+(i/20%25),
 CASE WHEN (i%5)>1 THEN 'R'||(i-i%5+10000000) END,CASE WHEN (i%5)>1 THEN 'R'||(i-i%5+10000001) END,
 CASE WHEN i%5<2 THEN 'R'||(i+10000001-2*(i%5)) END,
 CASE WHEN i%5<2 THEN 'R'||(i-i%5+10000002)||','||'R'||(i-i%5+10000003)||','||'R'||(i-i%5+10000004) END,
 CASE WHEN i=3217 THEN 'תוצאה מיוחדת' ELSE 'רשומת בדיקה מלאכותית' END FROM raw""",(st,min(n,st+1000000)-1,n))
  c.commit()
  print(st+1000000,p.stat().st_size,round(time.monotonic()-t,2),flush=True)
print(p)
