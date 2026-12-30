$ErrorActionPreference = 'Stop'
$dir = Join-Path ([IO.Path]::GetTempPath()) ("Agron-Test-" + [guid]::NewGuid())
New-Item $dir -ItemType Directory | Out-Null
$exe = Join-Path $dir 'Agron-Portable.exe'
try {
    Copy-Item (Join-Path $PSScriptRoot '../dist/Agron-Portable.exe') $exe
    $csv = Join-Path $dir 'example.csv'
    $lines = @('first_name,last_name,city') + (1..600 | ForEach-Object { "Test$_,Demo,Sample" })
    [IO.File]::WriteAllLines($csv, [string[]]$lines, [Text.Encoding]::UTF8)
    $before = (Get-FileHash $csv).Hash
    foreach ($pass in 1,2) {
        $app = Start-Process -FilePath $exe -WorkingDirectory $dir -PassThru
        try {
            $deadline = (Get-Date).AddSeconds(60)
            do {
                Start-Sleep -Milliseconds 300
                $app.Refresh()
                if ($app.HasExited) { throw "App exited before startup, code $($app.ExitCode)" }
                $indexes = @(Get-ChildItem (Join-Path $dir 'Indexes') -Filter 'Agron.agpack' -ErrorAction SilentlyContinue)
                if ((Get-Date) -gt $deadline) { throw 'Window or automatic index unavailable. Check WebView2 Runtime.' }
            } until ($app.MainWindowHandle -ne 0 -and $indexes.Count -eq 1)
            if (!$app.MainWindowTitle) { throw 'Window has no title' }
            # Background index compaction can finish after the window appears.
            $stable = 0
            $time = (Get-Item $indexes[0].FullName).LastWriteTimeUtc
            while ($stable -lt 3) {
                if ((Get-Date) -gt $deadline) { throw 'Index did not settle' }
                Start-Sleep -Seconds 1
                $now = (Get-Item $indexes[0].FullName).LastWriteTimeUtc
                if ($now -eq $time) { $stable++ } else { $time = $now; $stable = 0 }
            }
            if (!$app.CloseMainWindow() -or !$app.WaitForExit(10000)) { throw 'Window did not close' }
        } finally {
            if (!$app.HasExited) { Stop-Process -Id $app.Id -Force }
            $app.Dispose()
        }
    }
    if ((Get-FileHash $csv).Hash -ne $before) { throw 'Source changed' }
    Write-Host 'Window, input discovery, indexing, reopening and shutdown passed.'
} finally {
    for ($attempt=0; $attempt -lt 15; $attempt++) {
        try { Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction Stop; break }
        catch { if ($attempt -eq 14) { throw }; Start-Sleep -Seconds 2 }
    }
}
