# Starts the whole demo with one command (PowerShell 5.1):
#
#   .\start.ps1               starts the simulator, detection service, backend and web, each in its own window,
#                             waits until they are ready and opens the Machine and Anomalies pages
#   .\start.ps1 -NoBrowser    the same, but does not open the browser
#
# If a port is taken, the script says so and starts nothing. It never ends programs it did not start.
# Each part is stopped by closing its window (or with Ctrl+C in it).

param(
    [switch]$NoBrowser,
    [int]$TimeoutSeconds = 120
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

# Parts of the demo in starting order. Ready = how to tell that the part is ready.
$parts = @(
    @{ Name = 'Simulator'; Folder = 'simulator'; Port = 4860; Command = 'npm start'; Ready = 'tcp' },
    @{ Name = 'Detection service'; Folder = 'ml'; Port = 8100; Command = 'uv run python -m anomaly.service'; Ready = 'http://127.0.0.1:8100/status' },
    @{ Name = 'Backend'; Folder = 'backend'; Port = 3100; Command = 'npm start'; Ready = 'http://127.0.0.1:3100/api/health' },
    @{ Name = 'Web'; Folder = 'web'; Port = 5180; Command = 'npm run dev'; Ready = 'http://127.0.0.1:5180/' }
)

function Write-Step($text) { Write-Host $text -ForegroundColor Cyan }
function Write-Ok($text) { Write-Host "  OK  $text" -ForegroundColor Green }
function Write-Problem($text) { Write-Host "  !!  $text" -ForegroundColor Red }

# --- 1) port check: a taken port = start nothing ---
Write-Step 'Checking ports...'
$busy = @()
foreach ($part in $parts) {
    $listeners = @(Get-NetTCPConnection -LocalPort $part.Port -State Listen -ErrorAction SilentlyContinue)
    if ($listeners.Count -gt 0) {
        $owners = @()
        foreach ($l in $listeners) {
            $process = Get-Process -Id $l.OwningProcess -ErrorAction SilentlyContinue
            if ($process) { $owners += "$($process.ProcessName) (PID $($l.OwningProcess))" } else { $owners += "PID $($l.OwningProcess)" }
        }
        $busy += "port $($part.Port) for $($part.Name) is held by: $(($owners | Select-Object -Unique) -join ', ')"
    }
}
if ($busy.Count -gt 0) {
    Write-Problem 'Some ports are taken, nothing was started:'
    foreach ($b in $busy) { Write-Host "      $b" -ForegroundColor Yellow }
    Write-Host ''
    Write-Host '  If it is a previous run of the demo, close its windows and run the script again.'
    Write-Host '  If another program uses the port, leave it running and change the demo port with the environment variable PORT (see README).'
    exit 1
}
Write-Ok 'ports 4860, 8100, 3100 and 5180 are free'

# --- 2) installation check ---
Write-Step 'Checking installation...'
$missing = @()
foreach ($folder in @('simulator', 'backend', 'web')) {
    if (-not (Test-Path (Join-Path $root "$folder\node_modules"))) { $missing += "cd $folder; npm install" }
}
if (-not (Test-Path (Join-Path $root 'ml\.venv'))) { $missing += 'cd ml; uv sync' }
if ($missing.Count -gt 0) {
    Write-Problem 'Dependencies are not installed. Run once (each line separately, from the project root):'
    foreach ($m in $missing) { Write-Host "      $m" -ForegroundColor Yellow }
    exit 1
}
Write-Ok 'dependencies are installed'

# --- 3) start, each part in its own window ---
Write-Step 'Starting the parts of the demo...'
foreach ($part in $parts) {
    $folder = Join-Path $root $part.Folder
    # window title and command; the window stays open even after an error, so that it can be read
    $inner = "`$Host.UI.RawUI.WindowTitle = 'AnomalyDetector: $($part.Name)'; $($part.Command)"
    $process = Start-Process -FilePath 'powershell.exe' -WorkingDirectory $folder -ArgumentList @('-NoExit', '-Command', $inner) -PassThru
    $part.Process = $process
    Write-Ok "$($part.Name): window started (PID $($process.Id))"
}

# --- 4) waiting until the parts are ready ---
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

Write-Step "Waiting until the parts are ready (at most $TimeoutSeconds s)..."
$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
foreach ($part in $parts) {
    $ready = $false
    while ((Get-Date) -lt $deadline) {
        if ($part.Process.HasExited) { break }
        if (Test-Ready $part) { $ready = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if ($ready) {
        Write-Ok "$($part.Name) is running on port $($part.Port)"
    } else {
        Write-Problem "$($part.Name) did not start in time. See its window (title 'AnomalyDetector: $($part.Name)')."
        Write-Host '      The other windows are left running, close them once you have fixed the error.'
        exit 1
    }
}

# --- 5) detector state and browser ---
try {
    # The backend starts before the detection service is ready, so its first check may find no service (or has
    # not run yet: no error code). The service already responds by now, so wait briefly for the next check.
    $stateDeadline = (Get-Date).AddSeconds(10)
    do {
        $health = Invoke-RestMethod -Uri 'http://127.0.0.1:3100/api/health' -TimeoutSec 2
        $pending = ($health.detector.state -eq 'error') -and ($health.detector.errorCode -in @($null, 'SERVICE_UNREACHABLE'))
        if ($pending) { Start-Sleep -Milliseconds 300 }
    } while ($pending -and (Get-Date) -lt $stateDeadline)
    $labels = @{ untrained = 'Not trained (click Learn on the Machine page)'; collecting = 'Collecting data'; monitoring = 'Monitoring'; training = 'Training'; error = 'Error' }
    $state = $health.detector.state
    if ($labels.ContainsKey($state)) { $state = $labels[$state] }
    Write-Ok "detector: $state"
} catch { }

if (-not $NoBrowser) {
    Write-Step 'Opening the pages in the browser...'
    Start-Process 'http://localhost:5180/#/machine'
    Start-Sleep -Milliseconds 800
    Start-Process 'http://localhost:5180/#/anomalies'
    Write-Ok 'Machine and Anomalies are open (each tab can be dragged into its own window)'
}

Write-Host ''
Write-Host 'The demo is running.' -ForegroundColor Green
Write-Host '  Machine:    http://localhost:5180/#/machine'
Write-Host '  Anomalies:  http://localhost:5180/#/anomalies'
Write-Host '  To stop:    close the four windows titled AnomalyDetector.'
