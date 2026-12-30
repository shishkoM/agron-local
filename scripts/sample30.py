"""Generate the two synthetic SQLite sources for the 30-column search test.

Usage: python scripts/sample30.py NEW_OUTPUT_FOLDER
Requires roughly 8 GB plus working space for the app's index builder.
No data is read from any existing database.
"""
from pathlib import Path
import sqlite3
import sys

ROWS = 10_000_000
LETTERS = 'אבגדהוזחטיכלמנספצקרשת'
COLUMNS = 'tz first_name last_name {} entrance postal_code phone phone2 birth_date ' \
          'father_name mother_name former_name status birth_country aliyah_date ' \
          'father_tz mother_tz spouse_tz ballot voting_place polling_address region ' \
          'date_registered notes last_update work source'


def mix(x):
    x = ((x ^ (x >> 16)) * 0x7feb352d) & 0xffffffff
    x = ((x ^ (x >> 15)) * 0x846ca68b) & 0xffffffff
    return x ^ (x >> 16)


def word(x, length):
    return ''.join(LETTERS[(x // (21 ** k)) % 21] for k in range(length))


def records(full, positions):
    first = [word(mix(j), 5) for j in range(40_000)]
    last = [word(mix(j+555), 6) for j in range(160_000)]
    streets = [word(mix(j+88), 6) for j in range(34_000)]
    cities = [word(mix(j+3000), 5) for j in range(1450)]
    dates = [f'{1920+j//336:04}-{1+j//28%12:02}-{1+j%28:02}' for j in range(33_600)]
    for pos in positions:
        # Half the IDs overlap. A coprime stride changes the second table's order.
        i = 21_000_000 + (5_000_000 + (pos * 56239) % ROWS if full else pos)
        a, b, c, d, e = (mix(i+k) for k in (0, 9191274, 62489, 2321230, 86544200))
        group = (i if full else pos) // 4
        city = group // 673 % 1450
        street = group // 18 % 34000
        booth = group // 110 % 16231
        filled = a % 100 < 86
        if i % 53 == 0:
            name = 'יעקב'
        elif i % 269 == 0:
            name = 'יוסף יעקב'
        elif i % 7 == 0:
            name = first[a % 11073] + ' ' + first[b % 1009]
        else:
            name = first[a % (1400 if i % 4 else 40000)]
        road = 'רחוב ' + (streets[street] if group % 518 else 'יעקב')
        town = 'עיר ' + cities[city]
        house, flat = str(1+group % 107), str(1+group % 17)
        if full:
            address = f'{road} {house}/{flat} {town} 0' if i % 11 else ''
            home = (address, f'מחוז {city%6}', str(street//50), cities[city])
        else:
            home = (town, road, house, flat)
        note = 'בית יעקב' if i % 411 == 0 else ('שיוך לקבוצה ' + streets[c % 34000] if i % 5 == 0 else '')
        yield (
            f'{i:09}', name, last[(group*827+627) % 159997] if i % 329 else 'יעקבי',
            *home, 'א' if group % 3 == 0 else '', str(1000000 + mix(group//8) % 8900000),
            f'05{e%100000000:08}', f'02{mix(e)%10000000:07}' if filled else '', dates[b % 33600],
            first[i//4 % 5913] if i % 307 else 'יעקב', first[(i//4*13) % 3625],
            last[c % 160000] if i % 8 == 0 else '', 'פעיל' if i % 13 else 'ארכיון',
            'ישראל' if i % 19 else 'חו״ל', '' if i % 19 else dates[19200 + d % 12000],
            f'{10000000 + mix(i//4)%8000000:09}' if filled else '',
            f'{10000000 + mix(i//4+90457)%8000000:09}' if filled else '',
            f'{i+1:09}' if i % 3 == 1 else (f'{i-1:09}' if i % 3 == 2 else ''),
            str(1+booth % 237), 'מרכז קהילתי ' + (streets[booth] if booth % 1001 else 'יעקב'),
            f'שדרות {streets[booth*7%34000]} {booth%69+1}', f'אזור {city%12}', dates[30300+d%3300],
            note, dates[33448+mix(d)%152], 'מוסד ' + streets[i//18 % 4200], 'עדכון שני' if full else 'עדכון ראשון'
        )


def generate(folder, full):
    path = folder / f'm{int(full)}.db'
    path.touch(exist_ok=False)
    home = 'address district zone municipality' if full else 'city street house_number apartment'
    columns = COLUMNS.format(home).split()
    assert len(columns) == 30
    with sqlite3.connect(path) as db:
        db.executescript('PRAGMA page_size=8192; PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;')
        db.execute('CREATE TABLE entries(' + ','.join(c+' text' for c in columns) + ')')
        db.executemany('INSERT INTO entries VALUES(' + ','.join('?' for _ in columns) + ')',
                       records(full, range(ROWS)))
    db.close()
    print(path, ROWS, flush=True)


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    output = Path(sys.argv[1])
    output.mkdir(parents=True, exist_ok=False)
    generate(output, False)
    generate(output, True)
