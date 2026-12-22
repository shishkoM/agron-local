"""Check one first search per process on the indexed sample30.py fixture.

Run on Linux with Playwright and Chromium. Pass the path to the Linux
build inside the fixture folder. No harness hooks are needed in the app.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright


def measure(playwright, app, chromium, field, expected, typed):
    folder = app.parent
    pack = folder / 'Indexes' / 'Agron.agpack'
    # Only request eviction of these fixture files. This is an OS hint.
    for path in (folder / 'm0.db', folder / 'm1.db', pack):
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
                    && dbs.length===2 && dbs.every(t=>t.accelerated?.persistent)
                    && !peopleJob?.worker && !peopleJob?.selecting && !autoJob && peopleJob?.fromSaved''')
                if not page.evaluate('''!measurement && count===15000000 && !$("exact").checked
                        && dbs.every(t=>t.cols.length===30 && t.count===10000000)'''):
                    raise RuntimeError('Expected the default view of the merged sample30 fixture')
                box = page.locator('#q' if field == 'all' else '[name=first]')
                if typed:
                    box.focus()
                    for letter in 'יעקב':
                        page.keyboard.insert_text(letter)
                        page.wait_for_timeout(70)
                else:
                    box.fill('יעקב')
                page.wait_for_function('() => !waiting && inputStart===null && measurement?.end!=null')
                result = page.evaluate('''() => {
                    const {first,end,capped,stats} = measurement;
                    if (count===0 || capped || first==null || first>=end || stats.path!=='diskIndex'
                        || stats.inspected!==20000000 || stats.indexed!==2 || stats.checked!==0
                        || $("warning").textContent) throw Error('Missing preview or incomplete indexed search');
                    return {count,first,end,bytes:stats.bytes};
                }''')
                if result['count'] != expected:
                    raise RuntimeError(f'Wrong result count: {result}')
                page.evaluate('seekRow(count-1)')
                page.wait_for_function('() => sheetItem(sheet,count-1) && sheet.nodes.has(count-1)')
                print(json.dumps(dict(field=field, typed=typed, index=pack.stat().st_size,
                                      **result)), flush=True)
                return result['end']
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
    args = parser.parse_args()
    if args.runs < 1:
        parser.error('--runs must be positive')
    with sync_playwright() as pw:
        times = [measure(pw, args.app.resolve(), args.chromium, field, n, args.typed)
                 for _ in range(args.runs)
                 for field, n in [('all', 512941), ('first', 337728)]]
    if max(times) > 3000:
        raise SystemExit(f'Slowest first search took {max(times):.1f} ms')
