# Instala Python y FFmpeg con winget (incluido en Windows 10 y 11). Solo hace falta una vez.
$ErrorActionPreference = 'Stop'
try {
    if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) {
        throw 'Falta winget. Instala "Instalador de aplicacion" desde Microsoft Store y vuelve a abrir este archivo.'
    }
    foreach ($package in @(@('Python.Python.3.11', 'Python 3.11'), @('Gyan.FFmpeg', 'FFmpeg'))) {
        winget list --id $package[0] --exact --accept-source-agreements | Out-Null
        if ($LASTEXITCODE -eq 0) { Write-Host ($package[1] + ': ya esta instalado.'); continue }
        Write-Host ('Instalando ' + $package[1] + '...')
        winget install --id $package[0] --exact --source winget
        if ($LASTEXITCODE -ne 0) { throw ('No se pudo instalar ' + $package[1] + '. Revisa tu conexion y vuelve a intentarlo.') }
    }
    Write-Host ''
    Write-Host 'Listo. Cierra esta ventana y abre Iniciar.cmd' -ForegroundColor Green
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
