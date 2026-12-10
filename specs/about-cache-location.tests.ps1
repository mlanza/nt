$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/../bin/nt.d/libs/about-cache.ps1"

foreach ($case in @(
  @{ Text = ''; Expected = 'temp' },
  @{ Text = '[logseq]'; Expected = 'temp' },
  @{ Text = "[cache]`nlocation = 'temp'"; Expected = 'temp' },
  @{ Text = "[cache]`nlocation = 'dotfile' # local"; Expected = 'dotfile' },
  @{ Text = "[logseq]`nlocation = 'dotfile'"; Expected = 'temp' }
)) {
  if ((Get-AboutCacheLocation $case.Text) -ne $case.Expected) { throw "Wrong location: $($case.Text)" }
}
foreach ($invalid in @('elsewhere', 'dotfiles')) {
  $rejected = $false
  try { Get-AboutCacheLocation "[cache]`nlocation = '$invalid'" } catch { $rejected = $true }
  if (-not $rejected) { throw "Invalid location must be rejected: $invalid" }
}

$fixture = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
$null = New-Item -ItemType Directory -Path $fixture
try {
  $local = Get-AboutCachePath -Root $fixture -Key 'first' -Location 'dotfile'
  if ($local -ne (Join-Path $fixture '.ntabout')) { throw 'Wrong dotfile path' }
  if ((Get-AboutCachePath -Root $fixture -Key 'second' -Location 'dotfile') -ne $local) { throw 'Dotfile must be a single file' }
  $temp = Get-AboutCachePath -Root $fixture -Key 'first'
  Write-AboutCache -Path $temp -Lines @('# Temp')
  Write-AboutCache -Path $local -Lines @('# Local', 'Context')
  if ((Read-AboutCache -Path $local) -join '|' -cne '# Local|Context') { throw 'Wrong local cache output' }
  if ((Get-Content -LiteralPath $local) -join '|' -cne '# Local|Context') { throw 'Dotfile must contain only context, no cache key' }
  if (-not (Test-AboutCacheFresh -Path $local -Expire ([TimeSpan]::FromMinutes(30)))) { throw 'New cache must be fresh' }
  Clear-AboutCache -Path $local
  if ((Test-Path -LiteralPath $local) -or -not (Test-Path -LiteralPath $temp)) { throw 'Local bust must remove only .ntabout' }
  Write-AboutCache -Path $local -Lines @('# Keep')
  Clear-AboutCacheAll -Root $fixture
  if ((Test-Path -LiteralPath $temp) -or -not (Test-Path -LiteralPath $local)) { throw 'Temp bust must leave dotfile alone' }
} finally {
  Remove-Item -LiteralPath $fixture -Recurse -Force
}
'PASS: cache locations, plaintext dotfile without metadata, and scoped cache clearing'
