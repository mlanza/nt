$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$fixture = Join-Path $repo '.work/about-source-tests'
$null = New-Item -ItemType Directory -Force $fixture
$source = Get-Content -LiteralPath "$repo/bin/nt.d/about.ps1" -Raw
$source = $source.Replace('$PSScriptRoot/libs/', "$repo/bin/nt.d/libs/")
$source = $source.Replace('& "$PSScriptRoot/../folders.ps1"', 'Get-TestFolders')
$about = Join-Path $fixture 'about.ps1'
Set-Content -LiteralPath $about -Value $source

function Test-Path { $global:configs.ContainsKey($args[$args.IndexOf('-LiteralPath') + 1]) }
function Get-Content { $global:configs[$args[$args.IndexOf('-LiteralPath') + 1]] }
function Get-TestFolders { $global:folderCalls++; '@folder'; 'Duplicate' }
function nt {
  $command, $rest = $args
  $lines = @($input)
  switch ($command) {
    prereq { $global:topicFeeds += ,$lines; $lines }
    seen { $lines }
    page { '# Fixture' }
    tidy { $lines }
    fprops { }
    wikilinks { }
    shell { }
    default { throw "Unexpected command: $command" }
  }
}
function Check {
  param([string[]]$Options, [string[]]$Pipeline, [string[]]$Expected, [int]$FolderCalls = 0)
  $global:topicFeeds = @()
  $global:folderCalls = 0
  $output = if ($Pipeline.Count) { @($Pipeline | & $about @Options) } else { @(& $about @Options) }
  if ($global:folderCalls -ne $FolderCalls) { throw 'Wrong folder call count' }
  if ($Expected.Count) {
    if (($global:topicFeeds[0] -join '|') -cne ($Expected -join '|')) {
      throw "Wrong topics: $($global:topicFeeds[0] -join '|'); expected $($Expected -join '|')"
    }
  } elseif ($global:topicFeeds.Count -or $output.Count) {
    throw 'Empty input must not invoke notebook pipelines'
  }
}
$global:configs = @{}
$expectedConfigs = @()
$directory = [IO.DirectoryInfo]::new((Get-Location).Path)
while ($null -ne $directory) {
  $term = "Config$($expectedConfigs.Count)"
  $global:configs[(Join-Path $directory.FullName '.ntaboutrc')] = @($term, 'Duplicate', ' ')
  $expectedConfigs += $term
  $directory = $directory.Parent
}
$homeConfig = Join-Path $HOME '.ntaboutrc'
if (-not $global:configs.ContainsKey($homeConfig)) {
  $global:configs[$homeConfig] = @('Home', 'Duplicate')
  $expectedConfigs += 'Home'
}
$rcTerms = @($expectedConfigs[0], 'Duplicate') + @($expectedConfigs | Select-Object -Skip 1)
Check @() @() @()
Check @('Explicit') @() @('Explicit')
Check @() @('Piped') @('Piped')
Check @('--terms', '[" Two words ","Duplicate","Two words",""]') @() @('Two words', 'Duplicate')
Check @('--rcfiles') @() $rcTerms
Check @('--folders') @() @('@folder', 'Duplicate') 1
Check @('Explicit', '--folders') @() @('Explicit', '@folder', 'Duplicate') 1
Check @('--terms=["CLI","Duplicate"]', 'Explicit', '--rcfiles', '--folders') @('Piped') (@('CLI', 'Duplicate', 'Piped', 'Explicit') + $expectedConfigs + @('@folder')) 1
$global:configs = @{}
Check @('--rcfiles') @() @()
# Invalid JSON fails before notebook access. Use child processes because about exits.
foreach ($raw in @('bad JSON', 'null', '{}', '"String"', '[1]', '["Valid",null]')) {
  $result = @(& pwsh -NoProfile -File $about --terms $raw 2>&1)
  if ($LASTEXITCODE -ne 1 -or ($result -join "`n") -notmatch 'JSON array of strings') {
    throw "Invalid terms were not rejected: $raw"
  }
}
'PASS: opt-in rcfiles/folders, JSON validation, positional/pipeline terms, ordering, deduplication, empty input'
