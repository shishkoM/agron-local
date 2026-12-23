"""Run the 46-case sample30 exercise with Linux PSS and CPU sampling.

Use psutil and Playwright. Use the same Chromium executable for both builds.
Only the launcher and browser tree are counted. The app's data files are
hard-linked into a disposable directory so view preferences do not persist.
"""

import argparse
import json
from pathlib import Path
import statistics
import subprocess
import tempfile
import threading
import time

import psutil
from playwright.sync_api import sync_playwright

from windows30 import exercise


def watch(pid, samples, done):
    current = psutil.Process()
    while not done.is_set():
        pss = cpu = 0
        for child in current.children(recursive=True):
            try:
                if child.pid != pid and child.name() not in ('chrome', 'chromium', 'headless_shell'):
                    continue
                pss += child.memory_full_info().pss
                t = child.cpu_times()
                cpu += t.user + t.system
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue
        samples.append((time.monotonic(), pss, cpu))
        done.wait(0.18)


def profile(app, chromium, idle_ms):
    with tempfile.TemporaryDirectory(dir=app.parent) as temp, sync_playwright() as pw:
        folder = Path(temp)
        (folder / 'Indexes').mkdir()
        for name in (app.name, 'm0.db', 'm1.db', 'Indexes/Agron.agpack'):
            (folder / name).hardlink_to(app.parent / name)
        for path in (app.parent / 'Indexes').glob('*.agfast'):
            (folder / 'Indexes' / path.name).hardlink_to(path)
        with subprocess.Popen([str(folder / app.name)], stdout=subprocess.PIPE, text=True) as launcher:
            done = threading.Event()
            samples = []
            observer = threading.Thread(target=watch, args=(launcher.pid, samples, done), daemon=True)
            try:
                address = launcher.stdout.readline().strip()
                if not address.startswith('http://127.0.0.1:'):
                    raise RuntimeError('Expected the Linux benchmark launcher')
                browser = pw.chromium.launch(executable_path=chromium)
                page = browser.new_page(viewport={'width': 1360, 'height': 800})
                observer.start()
                page.goto(address)
                page.wait_for_function('''() => sheet && !pending && !demo && !peopleJob?.worker &&
                    !autoJob && peopleJob?.fromSaved && count===15000000 &&
                    dbs.every(t=>t.accelerated?.persistent)''')
                page.wait_for_timeout(idle_ms)
                first = len(samples)
                times = exercise(page, 0)
                series = samples[first:]
                if len(series) < 2 or len(times) != 46:
                    raise RuntimeError('Incomplete benchmark')
                elapsed = series[-1][0] - series[0][0]
                cpu = series[-1][2] - series[0][2]
                print(json.dumps(dict(queries=len(times), idle_ms=idle_ms,
                    ready_pss_mb=round(series[0][1]/1e6),
                    peak_pss_mb=round(max(row[1] for row in series)/1e6),
                    cpu_s=round(cpu, 2), logical_cpus=psutil.cpu_count(),
                    cpu_percent=round(100 * cpu / elapsed / psutil.cpu_count(), 1),
                    sampled_s=round(elapsed, 2), total_ms=round(sum(times)),
                    median_ms=round(statistics.median(times), 1), max_ms=round(max(times), 1))))
            finally:
                done.set()
                if observer.is_alive():
                    observer.join(1)
                launcher.terminate()
                if 'browser' in locals():
                    browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('app', type=Path)
    parser.add_argument('--chromium', required=True)
    parser.add_argument('--idle-ms', type=int, default=12000)
    args = parser.parse_args()
    profile(args.app.resolve(), args.chromium, args.idle_ms)
