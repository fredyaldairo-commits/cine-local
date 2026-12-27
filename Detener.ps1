$ErrorActionPreference = 'Stop'
$appDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path
$runtimePath = Join-Path $appDirectory '.data\runtime.json'

try {
    if (-not (Test-Path -LiteralPath $runtimePath -PathType Leaf)) { exit 0 }
    $runtime = Get-Content -LiteralPath $runtimePath -Raw -Encoding UTF8 | ConvertFrom-Json
    $serverPort = 0
    if ($runtime.app -ne 'cine-local' -or -not [int]::TryParse([string]$runtime.port, [ref]$serverPort) -or $serverPort -lt 8787 -or $serverPort -gt 8797) {
        throw 'No se pudo validar el servidor guardado de LG Cine.'
    }
    $serverUrl = 'http://127.0.0.1:{0}' -f $serverPort
    try {
        $health = Invoke-RestMethod -Method Get -Uri ($serverUrl + '/api/health') -TimeoutSec 2
    } catch {
        # An already stopped server does not need a forced process termination.
        exit 0
    }
    if ($health.app -ne 'cine-local' -or [int]$health.port -ne $serverPort) {
        throw 'El puerto guardado pertenece a otra aplicacion. No se ha detenido ningun proceso.'
    }
    [void](Invoke-RestMethod -Method Post -Uri ($serverUrl + '/api/shutdown') -ContentType 'application/json' -Body '{}' -TimeoutSec 3)
} catch {
    try {
        Add-Type -AssemblyName System.Windows.Forms
        [void][System.Windows.Forms.MessageBox]::Show($_.Exception.Message, 'LG Cine', 'OK', 'Error')
    } catch {
        Write-Error 'No se pudo detener LG Cine.' -ErrorAction Continue
    }
    exit 1
}
