"""Check one first search per process on the indexed sample30.py fixture.

Run on Linux with Playwright and Chromium. Pass the path to the Linux
build inside the fixture folder. Pass --names for two-word free searches
and a single word in the combined full-name field. No harness hooks are
needed in the app.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright


TARGET_MS = 1500


def report(result):
    return dict(result, over_ms=round(max(0, result['end'] - TARGET_MS), 2))


def summary(times):
    over = sum(ms > TARGET_MS for ms in times)
    print(f'Full searches within {TARGET_MS} ms: {len(times)-over}/{len(times)}, '
          f'slowest: {max(times):.1f} ms, over target: {over}')


def measure(playwright, app, chromium, field, text, expected, typed, control=False, idle=0):
    folder = app.parent
    pack = folder / 'Indexes' / 'Agron.agpack'
    # Only request eviction of these fixture files. This is an OS hint.
    files = ['demo.db'] if control else ['m0.db', 'm1.db']
    shortcuts = list((folder / 'Indexes').glob('*.agfast'))
    for path in [folder / name for name in files] + [pack] + shortcuts:
        with path.open('rb') as f:
            os.fsync(f.fileno())
            os.posix_fadvise(f.fileno(), 0, 0, os.POSIX_FADV_DONTNEED)
    with subprocess.Popen([str(app)], stdout=subprocess.PIPE, text=True) as server:
        try:
            address = server.stdout.readline().strip()
            if not address.startswith('http://127.0.0.1:'):
                raise RuntimeError('Expected the Linux launcher')
            browser = playwright.chromium.launch(executable_path=chromium)
            try:
                page = browser.new_page(viewport={'width': 1320, 'height': 800})
                page.set_default_timeout(120000)
                page.goto(address)
                page.wait_for_function('''() => !pending && !demo && sheet && sheetItem(sheet,0)
                    && dbs.every(t=>t.accelerated?.persistent)
                    && !peopleJob?.worker && !peopleJob?.selecting && !autoJob
                    && (dbs.length===1 || peopleJob?.fromSaved)''')
                layout = page.evaluate('''() => [count, dbs.map(t=>[t.count,t.cols.length]),
                    !!measurement || $("exact").checked]''')
                expected_layout = ([20000000, [[20000000, 6]], False] if control else
                                   [15000000, [[10000000, 30]] * 2, False])
                if layout != expected_layout:
                    raise RuntimeError(f'Unexpected initial view: {layout}')
                if idle:
                    page.wait_for_timeout(idle)
                if isinstance(field, tuple):
                    # Set the other inputs without dispatching a partial search.
                    # Fill the final field normally to include the real debounce.
                    page.evaluate("""values => {
                        for (const [name,value] of values)
                            document.querySelector('#dynamic [name='+name+']').value=value;
                    }""", list(zip(field[:-1], text[:-1])))
                    last, value = field[-1], text[-1]
                else:
                    last, value = field, text
                box = page.locator('#q' if last == 'all' else f'#dynamic [name={last}]')
                if typed:
                    box.focus()
                    for letter in value:
                        page.keyboard.insert_text(letter)
                        page.wait_for_timeout(70)
                else:
                    box.fill(value)
                page.wait_for_function('() => !waiting && inputStart===null && measurement?.end!=null')
                result = page.evaluate('''() => {
                    const {first,end,capped,stats,ordered,sample} = measurement;
                    if (capped || count>0 && first==null || stats.path!=='diskIndex'
                        || stats.inspected!==20000000 || stats.indexed!==dbs.length || stats.checked!==0
                        || $("warning").textContent) throw Error('Incomplete indexed search');
                    return {count,first,ordered,sample,end,bytes:stats.bytes,lanes:stats.lanes};
                }''')
                if result['count'] != expected:
                    raise RuntimeError(f'Wrong result count: {result}')
                if expected == 1 and not page.evaluate('''() => {
                    const item=sheetItem(sheet,0);
                    return item.s===1 && item.i===9940032 && !sheet.sample;
                }'''):
                    raise RuntimeError('Wrong position for the late full-name match')
                if result['count']:
                    page.evaluate('seekRow(count-1)')
                    page.wait_for_function('() => sheetItem(sheet,count-1) && sheet.nodes.has(count-1)')
                print(json.dumps(dict(field=field, text=text, typed=typed, idle_ms=idle, index=pack.stat().st_size,
                                      auxiliary=sum(path.stat().st_size for path in shortcuts),
                                      **report(result)), ensure_ascii=False), flush=True)
                return result
            finally:
                browser.close()
        finally:
            server.terminate()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('app', type=Path)
    parser.add_argument('--chromium', help='Optional path to a local Chromium executable')
    parser.add_argument('--runs', type=int, default=1)
    parser.add_argument('--typed', action='store_true', help='Enter one letter every 70 ms')
    parser.add_argument('--idle-ms', type=int, default=0, help='Optional time for background preparation')
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--examples', action='store_true', help='Three free searches on sample30')
    modes.add_argument('--combined', action='store_true', help='First search with two active fields')
    modes.add_argument('--matrix', action='store_true', help='Eight first searches including mixed and numeric terms')
    modes.add_argument('--broad', action='store_true', help='Broad matches and three simultaneous filters')
    modes.add_argument('--mixed', action='store_true', help='Partial Hebrew terms with and without digits')
    modes.add_argument('--control', action='store_true', help='Same searches on phrases20.py')
    modes.add_argument('--names', action='store_true', help='Two Hebrew words and one full-name fragment')
    args = parser.parse_args()
    if args.runs < 1:
        parser.error('--runs must be positive')
    # Independent SQLite counts over m0 and the non-overlapping part of m1.
    # Only the explicit two-word first name has a final pe in the generator.
    # The synthetic first and last names on row 9,940,033 of m1 have
    # exactly one joint match anywhere in either source.
    cases = [('all', 'יוסף יעקב', 54709), ('person', 'יעקב', 382295),
             ('all', 'וחהמא ומדנטר', 1)] if args.names else [
        ('all', 'יעקב', 512941), ('first', 'יעקב', 337728)]
    if args.matrix:
        cases += [('all', 'שמו 32', 26510), ('person', 'יעקב', 382295), ('all', '71245', 2743),
                  ('all', '55 62', 1969447), ('phone', '0501', 157826), ('all', 'יוסף יעקב', 54709)]
    if args.combined:
        cases = [(('city', 'house'), ('עיר', '3'), 135944),
                 (('street', 'house'), ('יעקב', '13'), 259),
                 (('first', 'last'), ('יעקב', 'יעקב'), 1026)]
    if args.broad:
        # Regression counts from the shared local reader on sample30.
        cases = [('all', 'י', 15000000),
                 ('all', '1', 15000000),
                 ('all', '12', 11194732),
                 ('last', 'א', 4742541),
                 ('first', 'י', 3871062),
                 ('all', 'אב', 1425334),
                 ('all', 'יעקב 32 1', 203415),
                 ('all', 'א 1', 15000000),
                 (('first', 'city', 'house'), ('י', 'עיר', '3'), 35367),
                 ('all', '10000123', 0)]
    if args.mixed:
        cases = [('all', 'שמו 32', 26510), ('all', 'אבר 35', 38181), ('all', 'שמו', 72172)]
    if args.examples or args.control:
        counts = [400000, 400000, 600000] if args.control else [0, 0, 26510]
        cases = [('all', q, n) for q, n in zip(['בת שבע', 'שמואל מאיר', 'שמו 32'], counts)]
    with sync_playwright() as pw:
        runs = [measure(pw, args.app.resolve(), args.chromium, field, text, n, args.typed, args.control, args.idle_ms)
                for _ in range(args.runs) for field, text, n in cases]
    first = max(r['first'] or 0 for r in runs)
    print(f'Slowest first result took {first:.1f} ms')
    summary([r['end'] for r in runs])
