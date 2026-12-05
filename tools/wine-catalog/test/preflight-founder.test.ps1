# Prova del preflight del founder (solo Windows, strumenti FINTI, nessuna rete e nessuna credenziale).
#   powershell -ExecutionPolicy Bypass -File tools\wine-catalog\test\preflight-founder.test.ps1
$ErrorActionPreference = 'Stop'
$preflight = (Resolve-Path (Join-Path $PSScriptRoot '..\preflight-founder.ps1')).Path
$ps = Join-Path $PSHOME 'powershell.exe'
$base = Join-Path ([IO.Path]::GetTempPath()) ('vinea preflight ' + [guid]::NewGuid().ToString('N'))
$falliti = 0

function New-Finto([string]$cartella, [string]$nome, [string]$corpo) {
  New-Item -ItemType Directory -Force $cartella | Out-Null
  Set-Content -LiteralPath (Join-Path $cartella $nome) -Value $corpo -Encoding Ascii
}

function Invoke-Preflight([string[]]$percorsi, [hashtable]$ambiente = @{}, [switch]$Completo, [string]$CartellaGit = (Join-Path $base 'nessun-git')) {
  $salvati = @{ Path = $env:Path; LOCALAPPDATA = $env:LOCALAPPDATA; PYTHON_BIN = $env:PYTHON_BIN }
  try {
    $env:Path = $percorsi -join ';'
    $env:LOCALAPPDATA = Join-Path $base 'locale'
    $env:PYTHON_BIN = ''
    foreach ($k in $ambiente.Keys) { Set-Item -Path "env:$k" -Value $ambiente[$k] }
    $argomenti = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $preflight, '-CaCert', $script:ca, '-CartelleGit', $CartellaGit)
    if (-not $Completo) { $argomenti += '-SoloControlli' }
    return (& $ps $argomenti) -join "`n"
  } finally {
    foreach ($k in $salvati.Keys) { Set-Item -Path "env:$k" -Value $salvati[$k] }
  }
}

function Assert-Riga([string]$caso, [string]$uscita, [string]$atteso) {
  if ($uscita -match $atteso) { Write-Host "ok   $caso" }
  else { Write-Host "FAIL $caso (atteso /$atteso/)"; Write-Host $uscita; $script:falliti++ }
}

try {
  New-Item -ItemType Directory -Force (Join-Path $base 'locale') | Out-Null
  $certificati = Join-Path $base 'certificati con spazio'
  New-Finto $certificati 'ca.crt' "-----BEGIN CERTIFICATE-----`nfinto`n-----END CERTIFICATE-----"
  $script:ca = Join-Path $certificati 'ca.crt'

  $soloPython = Join-Path $base 'solo-python'
  New-Finto $soloPython 'python.cmd' '@echo Python 3.12.0'
  $conPython3 = Join-Path $base 'python3'
  New-Finto $conPython3 'python3.cmd' '@echo Python 3.12.0'
  $ageNelPath = Join-Path $base 'age-nel-path'
  New-Finto $ageNelPath 'age.cmd' '@echo v1.2.0'
  $bashVero = Join-Path $base 'Git\bin'
  New-Finto $bashVero 'bash.cmd' '@echo bash'
  $bashWsl = Join-Path $base 'Windows\System32'
  New-Finto $bashWsl 'bash.cmd' '@echo wsl'

  # La verifica dell'archivio chiama `python3` quando PYTHON_BIN non c'è: un solo `python` non basta.
  Assert-Riga 'solo python, senza PYTHON_BIN: manca' (Invoke-Preflight @($soloPython)) '(?m)^MANCA\s+python 3'
  Assert-Riga 'python3 presente: ok' (Invoke-Preflight @($conPython3)) '(?m)^OK\s+python 3'
  $conVariabile = Invoke-Preflight @($soloPython) @{ PYTHON_BIN = (Join-Path $soloPython 'python.cmd') }
  Assert-Riga 'PYTHON_BIN impostata: ok' $conVariabile '(?m)^OK\s+python 3'
  # Il runbook fa girare la verifica in una Git Bash aperta a parte: la variabile di PowerShell non ci arriva.
  Assert-Riga 'PYTHON_BIN impostata: ricorda export in Git Bash' $conVariabile "export PYTHON_BIN='/[a-z]/"

  # La verifica chiama `age` per nome: trovarlo nella cartella di WinGet fuori dal PATH non basta.
  $winget = Join-Path $base 'locale\Microsoft\WinGet\Packages\FiloSottile.age_finto\age'
  New-Finto $winget 'age.exe' 'finto'
  $senzaAge = Invoke-Preflight @($conPython3)
  Assert-Riga 'age solo fuori dal PATH: manca' $senzaAge '(?m)^MANCA\s+age'
  Assert-Riga 'age solo fuori dal PATH: indica la cartella' $senzaAge ([regex]::Escape($winget))
  Assert-Riga 'age nel PATH: ok' (Invoke-Preflight @($ageNelPath)) '(?m)^OK\s+age'

  Assert-Riga 'bash di Git: ok' (Invoke-Preflight @($bashVero)) '(?m)^OK\s+bash'
  Assert-Riga 'solo il bash di WSL: manca' (Invoke-Preflight @($bashWsl)) '(?m)^MANCA\s+bash'
  # L'installazione predefinita di Git mette nel PATH solo `Git\cmd`: WSL risponde a `bash`, ma Git Bash c'è.
  $gitInstallato = Join-Path $base 'programmi con git\Git'
  New-Finto (Join-Path $gitInstallato 'bin') 'bash.exe' 'finto'
  $gitFuori = Invoke-Preflight @($bashWsl) -CartellaGit $gitInstallato
  Assert-Riga 'Git Bash installata fuori dal PATH: ok' $gitFuori '(?m)^OK\s+bash'
  Assert-Riga 'Git Bash installata fuori dal PATH: dice quale aprire' $gitFuori ([regex]::Escape((Join-Path $gitInstallato 'bin\bash.exe')))

  # Certificato in una cartella con spazi: la stringa di connessione deve citarlo per intero.
  $psqlFinto = Join-Path $base 'psql'
  New-Finto $psqlFinto 'psql.cmd' @'
@echo off
if "%~1"=="--version" (
  echo psql ^(PostgreSQL^) 17.0
  exit /b 0
)
echo %* > "%~dp0argomenti.txt"
echo psql finto: nessuna connessione
exit /b 1
'@
  # Il preflight scrive il proprio log in Documenti: si rimuovono solo i log di psql FINTO, anche in caso di errore,
  # senza toccare quelli di una prova F-06 vera.
  try {
    $null = Invoke-Preflight @($psqlFinto) @{} -Completo
  } finally {
    Get-ChildItem -LiteralPath ([Environment]::GetFolderPath('MyDocuments')) -Filter 'vinea-verifica-percorso-*.log' -ErrorAction SilentlyContinue |
      Where-Object { (Get-Content -LiteralPath $_.FullName -Raw) -match 'psql finto: nessuna connessione' } |
      Remove-Item -Force
  }
  $argomentiPsql = Get-Content -LiteralPath (Join-Path $psqlFinto 'argomenti.txt') -Raw
  $atteso = "sslrootcert='" + ($script:ca -replace '\\', '/') + "'"
  Assert-Riga 'certificato con spazi citato' $argomentiPsql ([regex]::Escape($atteso))
} finally {
  Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
}

if ($falliti) { Write-Host "$falliti prove fallite."; exit 1 }
Write-Host 'Tutte le prove superate.'
