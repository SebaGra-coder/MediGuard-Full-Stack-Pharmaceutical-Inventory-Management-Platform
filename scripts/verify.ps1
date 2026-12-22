$ErrorActionPreference = 'Stop'

function Invoke-Check {
    param([string]$Label, [string]$Command, [string[]]$Arguments)
    Write-Host "`n=== $Label ===" -ForegroundColor Cyan
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Label non superato (exit code $LASTEXITCODE)."
    }
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw 'Node.js e npm non risultano installati.'
}

Invoke-Check 'Installazione dipendenze' 'npm' @('ci')

if (-not (Test-Path '.env')) {
    Invoke-Check 'Generazione configurazione locale' 'npm' @('run', 'setup')
} else {
    Write-Host 'File .env già presente: non verrà modificato.' -ForegroundColor Yellow
}

Invoke-Check 'ESLint' 'npm' @('run', 'lint')
Invoke-Check 'Test automatici' 'npm' @('test')
Invoke-Check 'Build Next.js' 'npm' @('run', 'build')

if (Get-Command docker -ErrorAction SilentlyContinue) {
    Invoke-Check 'Validazione Docker Compose' 'docker' @('compose', 'config', '--quiet')
} else {
    Write-Host 'Docker non disponibile: controllo Compose saltato.' -ForegroundColor Yellow
}

Write-Host "`nTutti i controlli disponibili sono stati superati." -ForegroundColor Green
Write-Host 'Il test su smartphone richiede comunque un URL HTTPS attendibile e un dispositivo reale.'
