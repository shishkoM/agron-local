"""Measure full searches in the actual UI on the indexed sample30.py fixture.

Use a Linux build next to m0.db, m1.db and Indexes/Agron.agpack. Run in
an isolated hard-linked copy so view selections never change original settings.
Use cold30.py separately to launch a fresh process for each individual case.
"""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile

from playwright.sync_api import sync_playwright

from cold30 import report, summary


def exercise(page, idle):
    page.wait_for_function('''() => !pending && !demo && sheet && sheetItem(sheet,0)
        && !peopleJob?.worker && !autoJob && peopleJob?.fromSaved
        && dbs.length===2 && dbs.every(d=>d.accelerated?.persistent)''')
    if not page.evaluate('count===15000000 && dbs.every(d=>d.count===10000000 && d.cols.length===30)'):
        raise RuntimeError('Expected two indexed sample30 databases')
    if idle:
        page.wait_for_timeout(idle)
    timings = []

    def record(case, result, expected=None):
        print(json.dumps(dict(case=case, **report(result)), ensure_ascii=False), flush=True)
        if expected is not None and result['count'] != expected:
            raise RuntimeError(f'Wrong count for {case}, expected {expected}')
        timings.append(result['end'])

    def search(q, expected=None, exact=False, custom=None):
        page.evaluate('''([q,exact,custom])=>{
            $("q").value=q.all||"";
            for(const a of $("dynamic").querySelectorAll("input"))a.value=q[a.name]||"";
            $("exact").checked=exact;
            $("custom").replaceChildren();
            if(custom){
                addCustom(custom[0]);
                const row=$("custom").lastChild;
                row.querySelectorAll("select")[1].value=custom[1];
                row.querySelector("input").value=custom[2];
            }
            searchNow(true);
        }''', [q, exact, custom])
        page.wait_for_function('() => !waiting && measurement?.end!=null || $("warning").textContent')
        result = page.evaluate('''()=>{
            const {first,end,capped,stats}=measurement;
            if(capped || $("warning").textContent || (count && first==null) || stats.path==="repeat")
                throw Error("Incomplete, stale or repeated search");
            return {count,first,end,path:stats.path,checked:stats.checked,bytes:stats.bytes,
                view:sheetMode?"sheet":cardView?"grid":"list",source};
        }''')
        record([q, exact, custom], result, expected)

    search({'all': 'יעקב'}, 512941)
    search({'all': 'יוסף יעקב'}, 54709)
    search({'person': 'יעקב'}, 382295)
    search({'first': 'יעקב'}, 337728)
    search({'last': 'יעקב'})
    search({'first': 'יעקב', 'last': 'יעקב'})
    search({'all': 'יעקב 83'})
    search({'all': 'יעקב רחוב'})
    search({'all': 'בגדכ'})
    search({'city': 'עיר', 'house': '3'})
    search({'street': 'יעקב', 'house': '13'})
    search({'number': '21000001'}, 1)
    search({'phone': '0501'})
    search({'phone': '0501555555'}, exact=True)
    search({'booth': '15'})
    search({'place': 'מרכז'}, 15000000)
    search({'apartment': '1'})
    search({'person': 'יוסף יעקב'}, 54709)
    search({'person': 'יעקב'}, 0, exact=True)
    search({'all': '"יוסף יעקב"'}, 54709)
    search({'age': '34'})
    search({'apartment': '12'}, exact=True)
    search({'all': '71245'})
    search({'all': '55 62'})
    search({'all': '05'})
    search({'all': 'בת שבע'}, 0)
    search({'all': 'שמואל מאיר'}, 0)
    search({'all': 'שמו 32'}, 26510)
    search({'all': 'וחהמא ומדנטר'}, 1)
    page.wait_for_function('() => sheetItem(sheet,0)?.s===1 && sheetItem(sheet,0)?.i===9940032')
    page.evaluate('useSources([0])')
    page.wait_for_function('() => !waiting && sheetItem(sheet,1)?.s===0 && count===10000000')
    page.evaluate('window.testRecord=sheetItem(sheet,1)')
    for kind in ['parents', 'kids', 'siblings', 'spouses', 'building']:
        page.evaluate('kind => openLinks(window.testRecord,kind,closePop)', kind)
        page.wait_for_function('() => linkState?.done || linkState?.failed')
        result = page.evaluate('''()=>{
            if(linkState.failed)throw Error("Relationship search failed");
            const {total,first,started}=linkState;
            closePop();
            return {count:total,first,end:performance.now()-started};
        }''')
        record(kind, result)
    search({}, custom=[1, 'prefix', 'יעקב'])
    search({}, custom=[2, 'equal', 'יעקבי'])
    search({}, custom=[1, 'exclude', 'יעקב'])
    search({}, 0, custom=[2, 'blank', ''])
    search({}, custom=[6, 'contains', '1'])
    search({}, custom=[6, 'exclude', '1'])
    search({}, 0, custom=[6, 'blank', ''])
    page.evaluate('''()=>{
        $("custom").replaceChildren();
        favorites=new Set(Array.from({length:100},(_,i)=>"0:"+i*10000));
        onlyFav=true;
        window.favStart=performance.now();
        searchNow(true);
    }''')
    page.wait_for_function('() => !waiting')
    record('favorites', page.evaluate('() => ({count,end:performance.now()-window.favStart})'), 100)
    page.evaluate('favorites.clear(); onlyFav=false; changeView("list")')
    search({'first': 'יעקב'})
    page.evaluate('changeView("grid")')
    search({'street': 'יעקב'})
    page.evaluate('useSources([1])')
    search({'city': 'עיר', 'apartment': '12'})
    page.evaluate('useSources([0,1])')
    search({'all': 'יעקב'})
    return timings


def run(app, chromium, idle):
    with tempfile.TemporaryDirectory(dir=app.parent) as root, sync_playwright() as pw:
        folder = Path(root)
        (folder / 'Indexes').mkdir()
        for file in [app.name, 'm0.db', 'm1.db', 'Indexes/Agron.agpack']:
            (folder / file).hardlink_to(app.parent / file)
        for file in (app.parent / 'Indexes').glob('*.agfast'):
            (folder / 'Indexes' / file.name).hardlink_to(file)
        with subprocess.Popen([str(folder / app.name)], stdout=subprocess.PIPE, text=True) as launcher:
            try:
                address = launcher.stdout.readline().strip()
                if not address.startswith('http://127.0.0.1:'):
                    raise RuntimeError('Expected Linux launcher')
                browser = pw.chromium.launch(executable_path=chromium)
                try:
                    page = browser.new_page(viewport={'width': 1450, 'height': 850})
                    page.set_default_timeout(120000)
                    page.goto(address)
                    return exercise(page, idle)
                finally:
                    browser.close()
            finally:
                launcher.terminate()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('app', type=Path)
    parser.add_argument('--chromium')
    parser.add_argument('--idle-ms', type=int, default=0, help='Optional idle time after restoring the merged view')
    args = parser.parse_args()
    summary(run(args.app.resolve(), args.chromium, args.idle_ms))
