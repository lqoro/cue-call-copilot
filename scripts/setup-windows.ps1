<#
  setup-windows.ps1 : sets up Cue on Windows 10/11 (64-bit). Safe to run again.
  Installs: Node.js 22+, the Microsoft C++ runtime, Cue's packages (including the program for YOUR OWN
  Claude sign-in), the whisper.cpp speech engine (official release, SHA-256 checked) and the English speech
  model (SHA-256 checked). Optional: the NVIDIA GPU speech engine (-Gpu or when asked), Google Drive for desktop,
  and the local backup model Ollama (-WithOllama; NOT installed by default, it is heavy). Uses only official
  sources. Needs internet (about 2.5 GB). It never copies any account, key or sign-in from anywhere.
#>
param([switch]$WithOllama, [switch]$Gpu, [switch]$SkipDrive, [switch]$SkipSignIn, [switch]$SkipModels)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'      # much faster Invoke-WebRequest
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Say($m)  { Write-Host ""; Write-Host "==> $m" -ForegroundColor Cyan }
function Ok($m)   { Write-Host "    OK  $m" -ForegroundColor Green }
function Warn($m) { Write-Host "    !!  $m" -ForegroundColor Yellow }
function Stop-Setup($m) { Write-Host ""; Write-Host "STOPPED: $m" -ForegroundColor Red; exit 1 }
function Refresh-Path { $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') }
function Have($cmd) { return [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
function Get-Sha256($file) { return (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLower() }
function Download($url, $dest) { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $dest }
function Winget-Install($id) {
  if (-not (Have 'winget')) { return $false }
  & winget install --id $id -e --silent --accept-package-agreements --accept-source-agreements | Out-Host
  return ($LASTEXITCODE -eq 0 -or $LASTEXITCODE -eq -1978335189)   # 0 = installed, -1978335189 = already up to date
}
function Node-Ok {
  if (-not (Have 'node')) { return $false }
  $v = (& node -v).TrimStart('v')
  return ([version]$v -ge [version]'22.12.0')
}

# ---- 0. This computer ------------------------------------------------------------
Say 'Checking this computer'
if (-not [Environment]::Is64BitOperatingSystem) { Stop-Setup 'Cue needs 64-bit Windows 10 (version 2004 or newer) or Windows 11.' }
if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -and -not $env:PROCESSOR_ARCHITEW6432) { Warn 'This looks like an ARM PC. The speech engine in this package is for Intel/AMD (x64); it runs under emulation but slower.' }
if ([Environment]::OSVersion.Version.Build -lt 19041) { Stop-Setup 'Windows is too old. Update to Windows 10 version 2004 or newer.' }
Ok ("Windows build " + [Environment]::OSVersion.Version.Build)
$Cfg = Get-Content (Join-Path $Root 'build.json') -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
$AppName = if ($Cfg -and $Cfg.userDataName) { $Cfg.userDataName } else { 'Cue' }

# ---- 1. Node.js ------------------------------------------------------------------
Say 'Node.js 22 or newer'
if (Node-Ok) { Ok ("already installed: " + (& node -v)) }
else {
  $done = Winget-Install 'OpenJS.NodeJS.LTS'
  Refresh-Path
  if (-not (Node-Ok)) {
    Warn 'winget did not install Node. Downloading the official installer from nodejs.org.'
    $base = 'https://nodejs.org/dist/latest-v22.x'
    $sums = (Invoke-WebRequest -UseBasicParsing "$base/SHASUMS256.txt").Content -split "`n"
    $line = $sums | Where-Object { $_ -match 'node-v[\d\.]+-x64\.msi\s*$' } | Select-Object -First 1
    if (-not $line) { Stop-Setup 'Could not find the Node.js installer on nodejs.org.' }
    $hash, $file = ($line.Trim() -split '\s+')
    $msi = Join-Path $env:TEMP $file
    Download "$base/$file" $msi
    if ((Get-Sha256 $msi) -ne $hash.ToLower()) { Remove-Item $msi -Force; Stop-Setup 'The Node.js download did not match its official checksum. Not installing it.' }
    Start-Process msiexec.exe -ArgumentList "/i `"$msi`" /qn /norestart" -Wait
    Refresh-Path
  }
  if (-not (Node-Ok)) { Stop-Setup 'Node.js 22 is still not available. Close this window, open it again and re-run setup.' }
  Ok ("installed: " + (& node -v))
}

# ---- 2. Microsoft C++ runtime (the speech engine needs it) -----------------------
Say 'Microsoft Visual C++ runtime'
if (-not (Winget-Install 'Microsoft.VCRedist.2015+.x64')) { Warn 'Could not install it automatically. If the speech engine will not start, install "Microsoft Visual C++ Redistributable x64" from microsoft.com.' } else { Ok 'ready' }

# ---- 3. Cue's packages -----------------------------------------------------------
Say 'Installing Cue (this takes a few minutes)'
& cmd /c "npm install --no-audit --no-fund"
if ($LASTEXITCODE -ne 0) { Stop-Setup 'npm install failed. Check the internet connection and run this again.' }
if (-not (Test-Path (Join-Path $Root 'node_modules\electron\dist\electron.exe'))) { Stop-Setup 'Electron did not install. Run this again.' }
Ok 'Cue installed'
foreach ($p in @('node_modules\@openai\codex-win32-x64', 'node_modules\@anthropic-ai\claude-agent-sdk-win32-x64')) {
  if (-not (Test-Path (Join-Path $Root $p))) { Warn "Optional cloud-model program missing: $p (the local model works without it)." }
}

# ---- 4. Speech engine: whisper.cpp official Windows build ------------------------
Say 'Speech engine (whisper.cpp)'
$t = (& node -e "console.log(JSON.stringify(require('./src/whisper-runtime-manifest').getRuntimeTarget('win32','x64')))") | ConvertFrom-Json
$runDir = Join-Path $Root '.cache\whisper-runtime\win32-x64'
if (Test-Path (Join-Path $runDir $t.executable)) { Ok 'already installed' }
else {
  $zip = Join-Path $env:TEMP $t.filename
  Download $t.url $zip
  if ((Get-Sha256 $zip) -ne $t.sha256.ToLower()) { Remove-Item $zip -Force; Stop-Setup 'The speech engine download did not match its official checksum. Not installing it.' }
  $tmp = Join-Path $env:TEMP 'cue-whisper-extract'
  if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
  Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force
  New-Item -ItemType Directory -Force -Path $runDir | Out-Null
  Copy-Item (Join-Path $tmp 'Release\*') $runDir -Recurse -Force      # the program and its DLLs side by side
  Remove-Item $tmp -Recurse -Force; Remove-Item $zip -Force
  if (-not (Test-Path (Join-Path $runDir $t.executable))) { Stop-Setup 'The speech engine is missing after unpacking.' }
  Ok 'installed (checksum verified)'
}
# CPU engine: works on every PC. Windows blocks files that came from the internet; unblock the program.
Get-ChildItem $runDir -Recurse | Unblock-File -ErrorAction SilentlyContinue

# Optional NVIDIA GPU engine (official CUDA build, about 280 MB). Only offered when an NVIDIA card is found.
$nvidia = $false
try { $nvidia = [bool](Get-CimInstance Win32_VideoController -ErrorAction Stop | Where-Object { $_.Name -match 'NVIDIA' }) } catch { }
if ($nvidia -or $Gpu) {
  $g = (& node -e "console.log(JSON.stringify(require('./src/whisper-runtime-manifest').getRuntimeTarget('win32','x64-cuda')))") | ConvertFrom-Json
  $gDir = Join-Path $Root '.cache\whisper-runtime\win32-x64-cuda'
  if (-not (Test-Path (Join-Path $gDir $g.executable))) {
    $want = $Gpu
    if (-not $want) { try { $want = ((Read-Host 'An NVIDIA graphics card was found. Install the optional GPU speech engine (about 280 MB)? [y/N]').Trim() -match '^(y|yes)$') } catch { } }
    if ($want) {
      Say 'Speech engine, NVIDIA GPU build'
      $gzip = Join-Path $env:TEMP $g.filename
      Download $g.url $gzip
      if ((Get-Sha256 $gzip) -ne $g.sha256.ToLower()) { Remove-Item $gzip -Force; Warn 'The GPU engine download did not match its official checksum. Not installing it (the CPU engine is used).' }
      else {
        $gtmp = Join-Path $env:TEMP 'cue-whisper-gpu-extract'
        if (Test-Path $gtmp) { Remove-Item $gtmp -Recurse -Force }
        Expand-Archive -LiteralPath $gzip -DestinationPath $gtmp -Force
        New-Item -ItemType Directory -Force -Path $gDir | Out-Null
        Copy-Item (Join-Path $gtmp 'Release\*') $gDir -Recurse -Force
        Remove-Item $gtmp -Recurse -Force; Remove-Item $gzip -Force
        Get-ChildItem $gDir -Recurse | Unblock-File -ErrorAction SilentlyContinue
        Ok 'GPU engine installed (checksum verified). It is switched on only if the speed test says it is faster: node scripts\bench.js --gpu --apply'
      }
    }
  } else { Ok 'GPU speech engine already installed' }
}

# ---- 5. Speech model --------------------------------------------------------------
if (-not $SkipModels) {
  Say 'English speech model (about 190 MB)'
  & node scripts\prepare-models.js
  if ($LASTEXITCODE -ne 0) { Stop-Setup 'The speech model could not be downloaded. Run this again.' }
}

# ---- 6. Your own Claude account (the reply model) --------------------------------
if (-not $SkipSignIn) {
  Say 'Sign in to YOUR Claude account (Cue writes the replies with it)'
  Write-Host '    A browser window opens. Sign in with your own Claude account (Pro or Max plan). Nothing is copied from anyone else.'
  $ans = 'y'
  try { $ans = (Read-Host 'Sign in now? [Y/n]').Trim() } catch { }
  if ($ans -notmatch '^(n|no)$') {
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Root 'scripts\sign-in.ps1') -Provider claude
    if ($LASTEXITCODE -eq 0) { Ok 'Claude sign-in finished' } else { Warn 'Sign-in did not finish. Later: powershell -ExecutionPolicy Bypass -File scripts\sign-in.ps1 -Provider claude' }
  } else { Warn 'Skipped. Later: powershell -ExecutionPolicy Bypass -File scripts\sign-in.ps1 -Provider claude' }
}

# ---- 6b. Google Drive for desktop (optional: call notes can go to a shared folder) --
if (-not $SkipDrive) {
  Say 'Google Drive for desktop (optional: shares your call notes; files only, Cue never logs in to Google)'
  $driveInstalled = (Test-Path "$env:ProgramFiles\Google\Drive File Stream") -or (Test-Path "$env:LOCALAPPDATA\Google\Drive") -or (Test-Path (Join-Path $env:USERPROFILE 'Google Drive')) -or (Test-Path 'G:\My Drive')
  if ($driveInstalled) { Ok 'Google Drive for desktop is already installed' }
  elseif (Winget-Install 'Google.GoogleDrive') { Ok 'installed. Open "Google Drive" from the Start menu and sign in with your Google account; then on drive.google.com open "Shared with me", right-click the shared folder you were given, Organize, Add shortcut, My Drive (a shared folder does not sync to this PC until you do this).' }
  else { Warn 'Could not install it automatically. Install "Google Drive for desktop" from google.com/drive/download and sign in.' }
}
try { & node scripts\set-sync-folder.js } catch { }

# ---- 6c. Ollama + local backup model: ONLY when asked (-WithOllama) -------------------
if ($WithOllama) {
  Say 'Ollama (optional local backup model, runs on this PC, no account)'
  $ollamaExe = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'
  if (-not (Have 'ollama') -and -not (Test-Path $ollamaExe)) {
    $null = Winget-Install 'Ollama.Ollama'
    Refresh-Path
  }
  if (-not (Have 'ollama') -and -not (Test-Path $ollamaExe)) {
    Warn 'winget did not install Ollama. Downloading the installer from ollama.com.'
    $setup = Join-Path $env:TEMP 'OllamaSetup.exe'
    Download 'https://ollama.com/download/OllamaSetup.exe' $setup
    $sig = Get-AuthenticodeSignature $setup
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Ollama') { Remove-Item $setup -Force; Stop-Setup 'The Ollama installer is not signed by Ollama. Not installing it.' }
    Start-Process $setup -ArgumentList '/SILENT' -Wait
    Refresh-Path
  }
  if (-not (Have 'ollama') -and (Test-Path $ollamaExe)) { $env:Path += ';' + (Split-Path $ollamaExe) }
  if (-not (Have 'ollama')) { Stop-Setup 'Ollama is not available. Install it from ollama.com, then run this again with -WithOllama.' }
  $up = $false
  for ($i = 0; $i -lt 30 -and -not $up; $i++) {
    try { Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/version' -TimeoutSec 2 | Out-Null; $up = $true } catch {
      if ($i -eq 0) { Start-Process 'ollama' -ArgumentList 'serve' -WindowStyle Hidden -ErrorAction SilentlyContinue }
      Start-Sleep -Seconds 2
    }
  }
  if (-not $up) { Stop-Setup 'Ollama did not start. Open the Ollama app from the Start menu, then run this again.' }
  $model = (& node -e "console.log(require('./src/call-llm').parseSpec(require('./src/call-llm').DEFAULT_LOCAL_CALL_MODEL).model)").Trim()
  Say "Downloading the backup model $model (about 2.5 GB)"
  & ollama pull $model
  if ($LASTEXITCODE -ne 0) { Stop-Setup "Could not download $model. Check the internet connection and run this again." }
  & node scripts\enable-local.js on
  Ok "ready: $model (used only if your Claude account does not answer in time)"
}

# ---- 7. Start menu / desktop shortcut ---------------------------------------------
Say 'Shortcut'
try {
  $shell = New-Object -ComObject WScript.Shell
  $lnk = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Cue.lnk'))
  $lnk.TargetPath = Join-Path $Root 'Start Cue.bat'
  $lnk.WorkingDirectory = $Root
  $lnk.WindowStyle = 7
  $lnk.Save()
  Ok 'Desktop shortcut "Cue" created'
} catch { Warn 'Could not create the desktop shortcut. Double-click "Start Cue.bat" instead.' }

# ---- 7b. Your name (fills {{NAME}} in your profile) ------------------------
if ($Cfg -and -not $Cfg.caller.name) {
  Say 'Your first name'
  $nm = ''
  try { $nm = (Read-Host 'Type your first name (what you say on calls), then press Enter').Trim() } catch { }
  if ($nm) { & node scripts\set-name.js $nm; if ($LASTEXITCODE -eq 0) { Ok "name saved: $nm" } else { Warn 'Could not save the name. Run later: node scripts\set-name.js YourName' } }
  else { Warn 'No name given. Run later: node scripts\set-name.js YourName  (until then Cue shows [YOUR NAME])' }
}

# ---- 8. Self-check ---------------------------------------------------------------
Say 'Self-check'
& node scripts\selfcheck.js --online
$code = $LASTEXITCODE
Write-Host ""
if ($code -eq 0) { Write-Host 'Setup finished. Next: import your profile (node scripts\import-profile.js <file>, or Settings > Style > Import profile file), run the speed check once (Speed check.bat), then do the smoke test in SMOKE-TEST-WINDOWS.md. Start Cue with the "Cue" icon on the desktop.' -ForegroundColor Green }
else { Write-Host 'Setup finished, but a check above failed. Fix that line (the message says how) and run setup again.' -ForegroundColor Yellow }
Write-Host "Not installed on purpose: Ollama (a local backup model). Add it later with: Setup Cue.bat -WithOllama"
exit $code
