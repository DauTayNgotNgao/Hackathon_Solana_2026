# Tao thu muc local\ va file local\secrets\.env tren may nay. Khong dong vao GitHub.
$ErrorActionPreference = 'Stop'
$root  = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)  # scanner\scripts -> goc repo
$local = Join-Path $root 'local'

foreach ($d in 'data', 'backups', 'logs', 'models', 'secrets') {
    New-Item -ItemType Directory -Force -Path (Join-Path $local $d) | Out-Null
}
Write-Host "Da tao thu muc: $local"

$envFile = Join-Path $local 'secrets\.env'
if (Test-Path $envFile) {
    Write-Host "Da co $envFile, giu nguyen, khong ghi de."
} else {
    Copy-Item (Join-Path $root '.env.example') $envFile
    Write-Host "Da tao $envFile tu .env.example"
}

# Chi tai khoan hien tai doc duoc thu muc secrets
icacls (Join-Path $local 'secrets') /inheritance:r /grant:r "$($env:USERNAME):(OI)(CI)F" | Out-Null
Write-Host "Da khoa quyen thu muc secrets cho tai khoan $env:USERNAME"

[Environment]::SetEnvironmentVariable('OLLAMA_MODELS', (Join-Path $local 'models'), 'User')
Write-Host "Da dat OLLAMA_MODELS = $(Join-Path $local 'models')"

Write-Host ""
Write-Host "Notepad se mo file .env. Dan Helius key sau HELIUS_API_KEY= roi luu lai."
Start-Process notepad.exe $envFile
