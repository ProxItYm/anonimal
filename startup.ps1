# Legacy — starts the panel, tunnel and Discord bot at logon.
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

Start-Sleep -Seconds 12

# Keep the public site pointing at whatever tunnel URL we just got.
try {
  node tools/tunnel-url.js | Out-Null
  node tools/build-static.js | Out-Null
  git add docs panel-url.txt 2>$null
  git commit -m "Publish tunnel URL" 2>$null | Out-Null
  git push 2>$null | Out-Null
  Write-Log 'site republished'
} catch {
  Write-Log 'publish step failed'
}

# The Discord bot runs on Bothosting now. Start it locally only if that host
# is gone: uncomment the block below.
# $bot = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
#   Where-Object { $_.CommandLine -like '*bot.js*' }
# if (-not $bot) {
#   Start-Process -FilePath 'node' -ArgumentList 'bot.js' -WorkingDirectory (Join-Path $root 'discord-bot') -WindowStyle Hidden
#   Write-Log 'started bot (local fallback)'
# }
Write-Log 'bot is hosted — local panel + tunnel only'
