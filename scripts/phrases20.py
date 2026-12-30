"""Generate a separate 20M-row control for two-word free searches.

Each 100-row cycle contains exactly two matches for בת שבע, two for
שמואל מאיר, and three for שמו 32. Include terms in different fields,
a substring, and a reversed pair. No real records or existing files are read.
"""
import sqlite3
from pathlib import Path
import sys


def generate(path):
    path.touch(exist_ok=False)
    db = sqlite3.connect(path)
    try:
        db.executescript("""
            PRAGMA page_size=8192;
            PRAGMA journal_mode=OFF;
            PRAGMA synchronous=OFF;
            CREATE TABLE entries(first_name TEXT, last_name TEXT, city TEXT,
                                 house_number TEXT, notes TEXT, phone TEXT);
            WITH RECURSIVE seq(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM seq WHERE n<19999999)
            INSERT INTO entries
            SELECT CASE n%100 WHEN 0 THEN 'בת שבע' WHEN 1 THEN 'בת' WHEN 2 THEN 'שמואל מאיר'
                       WHEN 3 THEN 'מאיר' WHEN 4 THEN 'שמואל' WHEN 5 THEN 'שמו'
                       ELSE 'דוגמה' END,
                   CASE n%100 WHEN 1 THEN 'שבע' WHEN 3 THEN 'שמואל' ELSE 'בדיקה' END,
                   'יישוב ' || char(1488+(n/100)%20),
                   CASE n%100 WHEN 2 THEN '32' ELSE '7' END,
                   CASE n%100 WHEN 4 THEN 'מספר 132' ELSE '' END,
                   CASE n%100 WHEN 5 THEN '0500000032' ELSE '0500000000' END
            FROM seq;
        """)
    finally:
        db.close()


if __name__ == '__main__':
    generate(Path(sys.argv[1]))
