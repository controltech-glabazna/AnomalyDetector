# Spuštění celé ukázky jedním příkazem (PowerShell 5.1):
#
#   .\start.ps1               spustí simulátor, službu sítě, backend a web, každý ve vlastním okně,
#                             počká, až budou připravené, a otevře stránky Stroj a Anomálie
#   .\start.ps1 -NoBrowser    totéž, ale prohlížeč neotevře
#
# Když je některý port obsazený, skript to napíše a nic nespustí. Cizí programy nikdy neukončuje.
# Jednotlivé části se zastaví zavřením jejich okna (nebo Ctrl+C v něm).

param(
    [switch]$NoBrowser,
    [int]$TimeoutSeconds = 120
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

# Části ukázky v pořadí spouštění. Ready = jak poznat, že je část připravená.
$parts = @(
    @{ Name = 'Simulátor'; Folder = 'simulator'; Port = 4860; Command = 'npm start'; Ready = 'tcp' },
    @{ Name = 'Neuronová síť'; Folder = 'ml'; Port = 8100; Command = 'uv run python -m anomaly.service'; Ready = 'http://127.0.0.1:8100/status' },
    @{ Name = 'Backend'; Folder = 'backend'; Port = 3100; Command = 'npm start'; Ready = 'http://127.0.0.1:3100/api/health' },
    @{ Name = 'Web'; Folder = 'web'; Port = 5180; Command = 'npm run dev'; Ready = 'http://127.0.0.1:5180/' }
)

function Write-Step($text) { Write-Host $text -ForegroundColor Cyan }
function Write-Ok($text) { Write-Host "  OK  $text" -ForegroundColor Green }
function Write-Problem($text) { Write-Host "  !!  $text" -ForegroundColor Red }

# --- 1) kontrola portů: obsazený port = nic nespouštět ---
Write-Step 'Kontroluji porty...'
$busy = @()
foreach ($part in $parts) {
    $listeners = @(Get-NetTCPConnection -LocalPort $part.Port -State Listen -ErrorAction SilentlyContinue)
    if ($listeners.Count -gt 0) {
        $owners = @()
        foreach ($l in $listeners) {
            $process = Get-Process -Id $l.OwningProcess -ErrorAction SilentlyContinue
            if ($process) { $owners += "$($process.ProcessName) (PID $($l.OwningProcess))" } else { $owners += "PID $($l.OwningProcess)" }
        }
        $busy += "port $($part.Port) pro $($part.Name) drží: $(($owners | Select-Object -Unique) -join ', ')"
    }
}
if ($busy.Count -gt 0) {
    Write-Problem 'Některé porty jsou obsazené, nic jsem nespustil:'
    foreach ($b in $busy) { Write-Host "      $b" -ForegroundColor Yellow }
    Write-Host ''
    Write-Host '  Když je to předchozí spuštění ukázky, zavři jeho okna a spusť skript znovu.'
    Write-Host '  Když port používá jiný program, nech ho běžet a změň port ukázky proměnnou prostředí PORT (viz README).'
    exit 1
}
Write-Ok 'porty 4860, 8100, 3100 a 5180 jsou volné'

# --- 2) kontrola instalace ---
Write-Step 'Kontroluji instalaci...'
$missing = @()
foreach ($folder in @('simulator', 'backend', 'web')) {
    if (-not (Test-Path (Join-Path $root "$folder\node_modules"))) { $missing += "cd $folder; npm install" }
}
if (-not (Test-Path (Join-Path $root 'ml\.venv'))) { $missing += 'cd ml; uv sync' }
if ($missing.Count -gt 0) {
    Write-Problem 'Chybí instalace závislostí. Spusť jednou (každý řádek zvlášť, z kořene projektu):'
    foreach ($m in $missing) { Write-Host "      $m" -ForegroundColor Yellow }
    exit 1
}
Write-Ok 'závislosti jsou nainstalované'

# --- 3) spuštění, každá část ve vlastním okně ---
Write-Step 'Spouštím části ukázky...'
foreach ($part in $parts) {
    $folder = Join-Path $root $part.Folder
    # titulek okna a příkaz; okno zůstane otevřené i po chybě, aby šla přečíst
    $inner = "`$Host.UI.RawUI.WindowTitle = 'AnomalyDetector: $($part.Name)'; $($part.Command)"
    $process = Start-Process -FilePath 'powershell.exe' -WorkingDirectory $folder -ArgumentList @('-NoExit', '-Command', $inner) -PassThru
    $part.Process = $process
    Write-Ok "$($part.Name): okno spuštěno (PID $($process.Id))"
}

# --- 4) čekání, až budou části připravené ---
function Test-Ready($part) {
    if ($part.Ready -eq 'tcp') {
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $async = $client.BeginConnect('127.0.0.1', $part.Port, $null, $null)
            if ($async.AsyncWaitHandle.WaitOne(500) -and $client.Connected) { return $true }
            return $false
        } catch { return $false } finally { $client.Close() }
    }
    try {
        $response = Invoke-WebRequest -Uri $part.Ready -UseBasicParsing -TimeoutSec 2
        return ($response.StatusCode -eq 200)
    } catch { return $false }
}

Write-Step "Čekám, až budou části připravené (nejvýš $TimeoutSeconds s)..."
$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
foreach ($part in $parts) {
    $ready = $false
    while ((Get-Date) -lt $deadline) {
        if ($part.Process.HasExited) { break }
        if (Test-Ready $part) { $ready = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if ($ready) {
        Write-Ok "$($part.Name) běží na portu $($part.Port)"
    } else {
        Write-Problem "$($part.Name) se nespustila včas. Podívej se do jejího okna (titulek 'AnomalyDetector: $($part.Name)')."
        Write-Host '      Ostatní okna nechávám běžet, zavři je, až chybu opravíš.'
        exit 1
    }
}

# --- 5) stav detektoru a prohlížeč ---
try {
    $health = Invoke-RestMethod -Uri 'http://127.0.0.1:3100/api/health' -TimeoutSec 2
    $labels = @{ untrained = 'Nenaučeno (na stránce Stroj klikni na Naučit)'; collecting = 'Sbírám data'; monitoring = 'Hlídání'; training = 'Učení'; error = 'Chyba' }
    $state = $health.detector.state
    if ($labels.ContainsKey($state)) { $state = $labels[$state] }
    Write-Ok "detektor: $state"
} catch { }

if (-not $NoBrowser) {
    Write-Step 'Otevírám stránky v prohlížeči...'
    Start-Process 'http://localhost:5180/#/stroj'
    Start-Sleep -Milliseconds 800
    Start-Process 'http://localhost:5180/#/anomalie'
    Write-Ok 'Stroj a Anomálie jsou otevřené (každou kartu jde přetáhnout do vlastního okna)'
}

Write-Host ''
Write-Host 'Ukázka běží.' -ForegroundColor Green
Write-Host '  Stroj:     http://localhost:5180/#/stroj'
Write-Host '  Anomálie:  http://localhost:5180/#/anomalie'
Write-Host '  Zastavení: zavři čtyři okna s titulkem AnomalyDetector.'
