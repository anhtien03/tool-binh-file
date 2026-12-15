$ErrorActionPreference = 'Stop'
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    if ($env:PRINTKIT_LICENSE_DIR -or $env:PORT) { throw 'Use a clean PowerShell session for local demo.' }
    if (!(Test-Path storage/printkit-dev/signing.pem)) { throw 'Initialize the development signing key and rebuild the desktop first.' }
    Write-Host 'Local test key (7 days, 1 device):'
    node licensing/server.mjs create 7 1
    if ($LASTEXITCODE -ne 0) { throw 'Could not create test key' }
    Write-Host 'Open release/PrintKit-License-Test.exe. Press Ctrl+C to stop the license server.'
    node licensing/server.mjs serve
} finally {
    Pop-Location
}
