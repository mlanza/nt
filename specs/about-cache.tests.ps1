$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/../bin/nt.d/libs/about-cache.ps1"

foreach ($text in @('', '[logseq]', '[cache]', "[cache]`n# no expiry", "[cache]`n[logseq]`nexpire = '1h'")) {
  $expire = Get-AboutCacheExpire $text
  if ($expire -ne [TimeSpan]::FromMinutes(30)) { throw "Expected default 30m: $text" }
}
foreach ($case in @(
  @{ Text = "[cache]`nexpire = '15m'"; Expected = [TimeSpan]::FromMinutes(15) },
  @{ Text = "[cache]`nexpire = '1h'"; Expected = [TimeSpan]::FromHours(1) },
  @{ Text = "[cache]`nexpire = '0m'"; Expected = [TimeSpan]::Zero },
  @{ Text = "[cache]`nexpire = 'invalid'"; Expected = $null }
)) {
  if ((Get-AboutCacheExpire $case.Text) -ne $case.Expected) { throw "Wrong configured expiry: $($case.Text)" }
}

# Read-only mocks exercise configuration absence without touching the real config.
function Test-Path { $script:configExists }
function Get-Content { $script:configText }
$script:configExists = $false
$spec = Get-AboutCacheSpec
if ($null -eq $spec -or $spec.Expire -ne [TimeSpan]::FromMinutes(30)) { throw 'Missing config must enable 30m caching' }
$script:configExists = $true
$script:configText = '[logseq]'
if ((Get-AboutCacheSpec).Expire -ne [TimeSpan]::FromMinutes(30)) { throw 'Missing cache settings must default to 30m' }
$script:configText = "[cache]`nexpire = '15m'"
if ((Get-AboutCacheSpec).Expire -ne [TimeSpan]::FromMinutes(15)) { throw 'Configured expiry must override default' }
foreach ($value in @('0m', 'invalid')) {
  $script:configText = "[cache]`nexpire = '$value'"
  if ($null -ne (Get-AboutCacheSpec)) { throw "Explicit $value must disable caching" }
}
foreach ($location in @('dotfile')) {
  $script:configText = "[cache]`nlocation = '$location'"
  if ((Get-AboutCacheSpec).Location -ne 'temp') { throw 'Without --dotfile, use temp caching' }
  $spec = Get-AboutCacheSpec -Dotfile
  if ($spec.Location -ne 'dotfile' -or $spec.Root -ne (Get-Location).Path) { throw 'Opt-in must use cwd dotfile' }
}
$script:configText = "[cache]`nlocation = 'temp'"
if ((Get-AboutCacheSpec -Dotfile).Location -ne 'temp') { throw 'Flag must not override temp configuration' }
'PASS: default expiry, config overrides, explicit disabling, and dotfile opt-in'
