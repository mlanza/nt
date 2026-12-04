$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$fixture = Join-Path $repo '.work/folders-allowlist'
$script:fixtureHome = Join-Path $fixture 'home'
$allowed = Join-Path $script:fixtureHome 'Allowed'
$nested = Join-Path $allowed 'Alpha/Beta/alpha'
$sibling = Join-Path $script:fixtureHome 'Allowed-other'
foreach ($dir in @($script:fixtureHome, $allowed, $nested, $sibling)) {
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
}
# Redirect only the HOME lookup in a script copy: never touches the user's rc.
$source = Get-Content -LiteralPath (Join-Path $repo 'bin/folders.ps1') -Raw
$command = [scriptblock]::Create($source.Replace('$HOME', '$script:fixtureHome'))
$rc = Join-Path $script:fixtureHome '.foldersrc'
function Check($entries, $cwd, $expected, $label) {
  if ($null -eq $entries) {
    Remove-Item -LiteralPath $rc -ErrorAction SilentlyContinue
  } else {
    [System.IO.File]::WriteAllLines($rc, [string[]]$entries)
  }
  Push-Location $cwd
  try { $actual = @(& $command) } finally { Pop-Location }
  if (($actual -join '|') -cne ($expected -join '|')) {
    throw "$label failed: expected [$expected], got [$actual]"
  }
  "PASS: $label"
}
# Stop at the allowed root, inclusive; no names above it may escape.
$expected = @('@alpha', '@Beta', '@Allowed')
Check $null $nested @() 'missing rc is silent'
$isolatedScript = Join-Path $fixture 'folders-missing-rc.ps1'
$homeLiteral = "'" + $script:fixtureHome.Replace("'", "''") + "'"
[System.IO.File]::WriteAllText($isolatedScript, $source.Replace('$HOME', $homeLiteral))
$missingOutput = @(& pwsh -NoProfile -File $isolatedScript)
if ($LASTEXITCODE -ne 0 -or $missingOutput.Count -ne 0) {
  throw 'Missing rc must produce empty stdout and exit 0 in a standalone process'
}
'PASS: missing rc standalone process has empty stdout and exit 0'
Check @() $nested @() 'empty rc is silent'
Check @($allowed) $nested $expected 'absolute ancestor bounds ordered deduplicated output'
Check @($allowed, $allowed, ' ') $nested $expected 'duplicate allow entries and blank lines'
Check @($allowed) $sibling @() 'sibling prefix is not a descendant'
Check @($nested) $allowed @() 'parent of allowed entry is not permitted'
Check @('Allowed', './Allowed', '../Allowed', '~other', 'C:Allowed') $nested @() 'relative entries are rejected'
Check @('~/Allowed') $nested $expected 'tilde slash expansion'
Check @('~\Allowed') $nested $expected 'tilde backslash expansion'
Check @('~') $nested @('@alpha', '@Beta', '@Allowed', '@home') 'bare tilde expansion and home ceiling'
Check @((Join-Path $allowed '.'), (Join-Path $fixture 'missing')) $nested $expected 'dot normalization and missing directory'
Check @($rc) $nested @() 'file entries do not permit output'
Check @($allowed) $allowed @('@Allowed') 'allowed directory emits only itself'
Check @($nested) $nested @('@alpha') 'nested allowed root emits only itself'
Check @($sibling, $allowed) $nested $expected 'any allowed ancestor qualifies'
foreach ($entries in @(@($allowed, $nested), @($nested, $allowed))) {
  Check $entries $nested $expected 'overlap chooses highest root independent of rc order'
}
Check @('~', '~/Allowed') $nested @('@alpha', '@Beta', '@Allowed', '@home') 'overlap with home uses most permissive ceiling'
'PASS: folders allowlist suite'
