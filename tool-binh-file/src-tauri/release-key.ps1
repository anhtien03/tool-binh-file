$ErrorActionPreference = 'Stop'
if (![Console]::IsOutputRedirected -or ![Console]::IsInputRedirected) { throw 'Run release.mjs instead.' }
Add-Type -AssemblyName System.Security
$directory = Join-Path $env:LOCALAPPDATA 'PrintKitSigning'
$path = Join-Path $directory 'release.dpapi'
$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
if (!(Test-Path -LiteralPath $path)) {
    [void][System.IO.Directory]::CreateDirectory($directory)
    $data = [Convert]::FromBase64String([Console]::ReadLine())
    $protected = [System.Security.Cryptography.ProtectedData]::Protect($data, $null, $scope)
    $stream = [System.IO.File]::Open($path, 'CreateNew', 'Write', 'None')
    try { $stream.Write($protected,0,$protected.Length) } finally { $stream.Dispose() }
}
$bytes = [System.Security.Cryptography.ProtectedData]::Unprotect([System.IO.File]::ReadAllBytes($path), $null, $scope)
[Console]::WriteLine([Convert]::ToBase64String($bytes))
