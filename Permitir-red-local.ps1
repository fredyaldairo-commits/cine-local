$ErrorActionPreference = 'Stop'
$currentIdentity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object System.Security.Principal.WindowsPrincipal($currentIdentity)
if (-not $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host 'Haz clic derecho en Permitir-red-local.cmd y elige Ejecutar como administrador.' -ForegroundColor Yellow
    Write-Host 'Este archivo no solicita elevacion ni cambia permisos por su cuenta.'
    exit 1
}

try {
    $ruleName = 'LG-Cine-Local-8787-8797'
    $ruleOptions = @{
        Direction = 'Inbound'
        Action = 'Allow'
        Enabled = 'True'
        Profile = 'Private'
        Protocol = 'TCP'
        LocalPort = '8787-8797'
        RemoteAddress = 'LocalSubnet'
        EdgeTraversalPolicy = 'Block'
    }
    $existingRule = Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue
    if ($null -eq $existingRule) {
        [void](New-NetFirewallRule -Name $ruleName -DisplayName 'LG Cine - videos en red local' @ruleOptions)
    } else {
        [void](Set-NetFirewallRule -Name $ruleName @ruleOptions)
    }
    Write-Host 'Listo: LG Cine puede recibir conexiones de tu subred local en redes Privadas.' -ForegroundColor Green
    Write-Host 'Solo TCP 8787-8797. No se habilita acceso en redes Publicas.'
    Write-Host 'Para retirar esta regla: Remove-NetFirewallRule -Name LG-Cine-Local-8787-8797'
} catch {
    Write-Host ('No se pudo crear la regla: ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
