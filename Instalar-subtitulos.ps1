param([switch]$NoPause)
$ErrorActionPreference = 'Stop'
$appDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path
$dataDirectory = Join-Path $appDirectory '.data'
$venvDirectory = Join-Path $dataDirectory 'ai-venv'
$pythonExecutable = Join-Path $venvDirectory 'Scripts\python.exe'
[void](New-Item -ItemType Directory -Path $dataDirectory -Force)
$setupMutex = New-Object System.Threading.Mutex($false, 'Local\CineLocalSubtitleSetup')
$ownsSetup = $setupMutex.WaitOne(0)
if (-not $ownsSetup) { Write-Host 'El motor de subtitulos ya se esta preparando.'; $setupMutex.Dispose(); exit 0 }
function Write-SetupState([string]$status, [string]$message, [string]$errorText = '') {
    $state = @{status=$status; message=$message; error=$errorText; pid=$PID; updatedAt=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()}
    [IO.File]::WriteAllText((Join-Path $dataDirectory 'subtitle-install-state.json'), ($state | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
}
try {
Write-SetupState 'installing' 'Preparando los modelos locales de voz y traduccion...'
$env:PIP_CACHE_DIR = Join-Path $dataDirectory 'pip-cache'
$env:PIP_DISABLE_PIP_VERSION_CHECK = '1'
$env:PYTHONUTF8 = '1'
# Trust the same Windows roots as the browser, including an installed local CA.
# Certificate verification stays enabled for all package/model downloads.
$certificateFile = Join-Path $dataDirectory 'tls-roots.pem'
$rootCertificates = @()
foreach ($storeLocation in @([Security.Cryptography.X509Certificates.StoreLocation]::LocalMachine, [Security.Cryptography.X509Certificates.StoreLocation]::CurrentUser)) {
    $rootStore = New-Object Security.Cryptography.X509Certificates.X509Store('Root', $storeLocation)
    try {
        $rootStore.Open([Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly)
        $rootCertificates += @($rootStore.Certificates)
    } finally { $rootStore.Close() }
}
$certificateText = ($rootCertificates | ForEach-Object {
    '-----BEGIN CERTIFICATE-----' + "`n" + [Convert]::ToBase64String($_.RawData, [Base64FormattingOptions]::InsertLineBreaks) + "`n" + '-----END CERTIFICATE-----'
}) -join "`n"
[IO.File]::WriteAllText($certificateFile, $certificateText, [Text.Encoding]::ASCII)
$env:PIP_CERT = $certificateFile
$env:SSL_CERT_FILE = $certificateFile
$env:REQUESTS_CA_BUNDLE = $certificateFile

    Write-Host 'Instalando subtitulos automaticos en esta laptop.'
    Write-Host 'Se descargan los modelos de voz y traduccion (varios GB). El audio no se envia a Internet.'
    if (-not (Test-Path -LiteralPath $pythonExecutable -PathType Leaf)) {
        $launcher = Get-Command py.exe -ErrorAction SilentlyContinue
        if ($null -eq $launcher) { throw 'Instala Python 3.11 de 64 bits desde python.org y vuelve a ejecutar este archivo.' }
        & $launcher.Source -3.11 -m venv $venvDirectory
        if ($LASTEXITCODE -ne 0) { throw 'No se pudo crear el motor. Instala Python 3.11 de 64 bits y vuelve a intentarlo.' }
    }
    & $pythonExecutable -m ensurepip --upgrade
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo preparar pip dentro del motor local.' }
    & $pythonExecutable -m pip install --only-binary=:all: --requirement (Join-Path $appDirectory 'requirements-subtitles.txt')
    if ($LASTEXITCODE -ne 0) { throw 'La descarga de dependencias fallo. Comprueba Internet y vuelve a ejecutar este archivo.' }
    # Reanuda descargas cortadas en fragmentos HTTPS y exige el SHA-256 oficial.
    & $pythonExecutable -u (Join-Path $appDirectory 'download_torch.py')
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo completar la descarga verificada de PyTorch CPU. Vuelve a ejecutar para reanudar.' }
    $torchWheel = Join-Path $dataDirectory 'pip-cache\verified-wheels\torch-2.8.0+cpu-cp311-cp311-win_amd64.whl'
    & $pythonExecutable -m pip install --only-binary=:all: $torchWheel
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo instalar PyTorch CPU para preparar la traduccion local.' }
    & $pythonExecutable -u (Join-Path $appDirectory 'subtitles_worker.py') --prepare
    if ($LASTEXITCODE -ne 0) { throw 'El modelo no se pudo descargar o cargar. Consulta .data\ai-setup.json y vuelve a ejecutar este archivo.' }
    & $pythonExecutable -u (Join-Path $appDirectory 'subtitle_translate.py') --prepare
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo preparar la traduccion local al espanol. Vuelve a ejecutar este archivo.' }
    $readyStatus = @{ready=$true; asrModel='large-v3-turbo'; translation=$true; targetLanguage='es'; installedAt=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()}
    [IO.File]::WriteAllText((Join-Path $dataDirectory 'subtitles-engine-ready.json'), ($readyStatus | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
    Write-SetupState 'ready' 'Motor local listo. Subtitulos en espanol.'
    Write-Host ''
    Write-Host 'Listo. Abre Cine Local y pulsa Generar subtitulos en un video.' -ForegroundColor Green
    Write-Host 'A partir de ahora el reconocimiento y la traduccion al espanol funcionan sin Internet.'
} catch {
    Write-SetupState 'error' 'La preparacion del motor no termino.' $_.Exception.Message
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
} finally {
    if ($ownsSetup) { [void]$setupMutex.ReleaseMutex() }
    $setupMutex.Dispose()
}
