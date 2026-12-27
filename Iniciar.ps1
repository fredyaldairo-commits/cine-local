$ErrorActionPreference = 'Stop'
$appDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path
$dataDirectory = Join-Path $appDirectory '.data'
$runtimePath = Join-Path $dataDirectory 'runtime.json'
$serverScript = Join-Path $appDirectory 'server.py'
$serverLog = Join-Path $dataDirectory 'server.log'
$errorLog = Join-Path $dataDirectory 'error.log'

function Test-CineServer([int]$Port, [int]$ProcessId) {
    try {
        $process = Get-Process -Id $ProcessId -ErrorAction Stop
        if ($process.HasExited -or $Port -lt 8787 -or $Port -gt 8797) { return $false }
        $pattern = "^\s*TCP\s+\S+:$Port\s+\S+\s+LISTENING\s+$ProcessId\s*$"
        $listeners = & "$env:SystemRoot\System32\netstat.exe" -ano -p tcp 2>$null
        return [bool]($listeners | Select-String -Pattern $pattern)
    } catch { return $false }
}

try {
    [void](New-Item -ItemType Directory -Path $dataDirectory -Force)

    if (Test-Path -LiteralPath $runtimePath -PathType Leaf) {
        try {
            $runtime = Get-Content -LiteralPath $runtimePath -Raw -Encoding UTF8 | ConvertFrom-Json
            $port = 0
            $serverPid = 0
            if ($runtime.app -eq 'cine-local' -and [int]::TryParse([string]$runtime.port, [ref]$port) -and [int]::TryParse([string]$runtime.pid, [ref]$serverPid) -and $port -ge 8787 -and $port -le 8797 -and (Test-CineServer $port $serverPid)) {
                Start-Process ([string]$runtime.localUrl)
                exit 0
            }
        } catch {}
    }
    Remove-Item -LiteralPath $runtimePath -Force -ErrorAction SilentlyContinue

    $pythonExe = $null
    $pythonArgs = @()
    $probe = 'import sys, http.server; print(sys.version_info[0], sys.version_info[1])'

    $launcher = Get-Command py.exe -ErrorAction SilentlyContinue
    if ($launcher) {
        try {
            $result = & $launcher.Source -3 -c $probe 2>$null
            if ($LASTEXITCODE -eq 0 -and $result) {
                $parts = $result.Trim() -split '\s+'
                if ([int]$parts[0] -ge 3 -and [int]$parts[1] -ge 10) {
                    $pythonExe = $launcher.Source
                    $pythonArgs = @('-3')
                }
            }
        } catch {}
    }

    if (-not $pythonExe) {
        $command = Get-Command python.exe -ErrorAction SilentlyContinue
        if ($command) {
            try {
                $result = & $command.Source -c $probe 2>$null
                if ($LASTEXITCODE -eq 0 -and $result) {
                    $parts = $result.Trim() -split '\s+'
                    if ([int]$parts[0] -ge 3 -and [int]$parts[1] -ge 10) { $pythonExe = $command.Source }
                }
            } catch {}
        }
    }

    if (-not $pythonExe) {
        $candidates = @(
            (Join-Path (Split-Path -Parent $appDirectory) 'python-3.11.9-embed-amd64\python.exe'),
            "$env:LOCALAPPDATA\Programs\Python\Python314\python.exe",
            "$env:LOCALAPPDATA\Programs\Python\Python313\python.exe",
            "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe",
            "$env:LOCALAPPDATA\Programs\Python\Python311\python.exe",
            "$env:LOCALAPPDATA\Programs\Python\Python310\python.exe",
            'C:\Python314\python.exe', 'C:\Python313\python.exe',
            'C:\Python312\python.exe', 'C:\Python311\python.exe', 'C:\Python310\python.exe'
        )
        foreach ($candidate in $candidates) {
            if (Test-Path -LiteralPath $candidate -PathType Leaf) {
                try {
                    $result = & $candidate -c $probe 2>$null
                    if ($LASTEXITCODE -eq 0 -and $result) {
                        $parts = $result.Trim() -split '\s+'
                        if ([int]$parts[0] -ge 3 -and [int]$parts[1] -ge 10) {
                            $pythonExe = $candidate
                            break
                        }
                    }
                } catch {}
            }
        }
    }

    if (-not $pythonExe) { throw 'No se encontro Python 3.10 o superior. Abre primero Instalar-requisitos.cmd.' }

    Remove-Item -LiteralPath $serverLog,$errorLog -Force -ErrorAction SilentlyContinue
    $arguments = $pythonArgs + @('"' + $serverScript + '"')
    $process = Start-Process -FilePath $pythonExe -ArgumentList $arguments -WorkingDirectory $appDirectory -WindowStyle Hidden -PassThru -RedirectStandardOutput $serverLog -RedirectStandardError $errorLog

    $ready = $false
    $localUrl = 'http://127.0.0.1:8787'
    for ($i = 0; $i -lt 60; $i++) {
        Start-Sleep -Milliseconds 250
        if ($process.HasExited) { break }
        if (Test-Path -LiteralPath $runtimePath -PathType Leaf) {
            try {
                $runtime = Get-Content -LiteralPath $runtimePath -Raw -Encoding UTF8 | ConvertFrom-Json
                $port = [int]$runtime.port
                if ($runtime.app -eq 'cine-local' -and (Test-CineServer $port ([int]$runtime.pid))) {
                    $ready = $true
                    if ($runtime.localUrl) { $localUrl = [string]$runtime.localUrl }
                    break
                }
            } catch {}
        }
    }

    if (-not $ready) {
        $detail = ''
        if (Test-Path -LiteralPath $errorLog) { $detail = Get-Content -LiteralPath $errorLog -Raw -ErrorAction SilentlyContinue }
        if (-not $detail) { $detail = 'El servidor no respondio en el puerto local. Revisa .data\error.log.' }
        throw ('No se pudo iniciar Cine Local: ' + $detail.Trim())
    }

    Start-Process $localUrl
} catch {
    $message = $_.Exception.Message
    try {
        Add-Type -AssemblyName System.Windows.Forms
        [void][System.Windows.Forms.MessageBox]::Show($message, 'Cine Local', 'OK', 'Error')
    } catch { Write-Host $message -ForegroundColor Red; Read-Host 'Presiona Enter para cerrar' }
    exit 1
}
