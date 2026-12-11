# Legacy - starts the panel, tunnel and keeps the site pointed at the live tunnel.
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$log = Join-Path $root 'startup.log'

function Write-Log($message) {
  try { Add-Content -Path $log -Value ((Get-Date).ToString('s') + ' ' + $message) } catch {}
}

Set-Location $root

$server = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object { $_.CommandLine -like '*server.js*' }

if (-not $server) {
  Start-Process -FilePath 'node' -ArgumentList 'server.js' -WorkingDirectory $root -WindowStyle Hidden
  Write-Log 'started panel'
} else {
  Write-Log 'panel already running'
}

$cloudflared = Join-Path $env:LOCALAPPDATA 'anonimal\cloudflared.exe'
if ((Test-Path $cloudflared) -and -not (Get-Process cloudflared -ErrorAction SilentlyContinue)) {
  Start-Process -FilePath $cloudflared -ArgumentList 'tunnel','--url','http://127.0.0.1:3000','--no-autoupdate' -RedirectStandardOutput (Join-Path $env:TEMP 'opencode\tunnel.out') -RedirectStandardError (Join-Path $env:TEMP 'opencode\tunnel.err') -WindowStyle Hidden
  Write-Log 'started tunnel'
} else {
  Write-Log 'tunnel already running or missing'
}

function Publish-Tunnel {
  node tools/tunnel-url.js | Out-Null
  node tools/build-static.js | Out-Null

  $current = (Get-Content (Join-Path $root 'panel-url.txt') -Raw).Trim()

  git diff --quiet -- docs panel-url.txt 2>$null
  if ($LASTEXITCODE -ne 0) {
    git add docs panel-url.txt 2>$null
    git -c core.autocrlf=false commit -m "Publish tunnel URL" -q 2>$null
  }

  git pull --rebase --quiet 2>$null | Out-Null
  git push --quiet 2>$null | Out-Null
  Write-Log ('site republished -> ' + $current)
}

Start-Sleep -Seconds 15
try { Publish-Tunnel } catch { Write-Log 'publish step failed' }

# The quick tunnel gets a new hostname every time cloudflared restarts, and the
# site can only reach the panel through that hostname. Re-check every 3 minutes
# so a restart never leaves the site pointing at a dead origin.
while ($true) {
  Start-Sleep -Seconds 180
  try {
    node tools/tunnel-url.js | Out-Null
    $live = (Get-Content (Join-Path $root 'panel-url.txt') -Raw).Trim()
    $index = Get-Content (Join-Path $root 'docs\api.js') -Raw
    if ($index -notmatch [regex]::Escape($live)) {
      Publish-Tunnel
    }
  } catch {
    Write-Log 'watchdog failed'
  }
}
