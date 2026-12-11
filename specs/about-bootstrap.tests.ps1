$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$fixture = Join-Path $repo '.work/about-source-tests'
$null = New-Item -ItemType Directory -Force $fixture
$source = Get-Content -LiteralPath "$repo/bin/nt.d/about.ps1" -Raw
$source = $source.Replace('$PSScriptRoot/libs/', "$repo/bin/nt.d/libs/")
# Source-selection fixtures must not reuse or populate the shared render cache.
$source = $source.Replace('$cacheSpec = Get-AboutCacheSpec -Dotfile:$dotfile', '$cacheSpec = $null')
$source = $source.Replace('$sections = @(Get-AboutSections)', '$sections = @()')
$about = Join-Path $fixture 'about.ps1'
Set-Content -LiteralPath $about -Value $source

function Test-Path { $global:configs.ContainsKey($args[$args.IndexOf('-LiteralPath') + 1]) }
function Get-Content { $global:configs[$args[$args.IndexOf('-LiteralPath') + 1]] }
function nt {
  $command, $rest = $args
  $lines = @($input)
  switch ($command) {
    prereq { $global:topicFeeds += ,$lines; $lines }
    seen { $lines }
    page { '# Fixture' }
    tidy { $lines }
    fprops { }
    terms { }
    shell { }
    default { throw "Unexpected command: $command" }
  }
}
function Distinct {
  param([string[]]$Items)
  $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  @($Items | Where-Object { $_ -and $seen.Add($_) })
}
function Check {
  param([string[]]$Options, [string[]]$Pipeline, [string[]]$Expected, [switch]$NoNotebook, [string[]]$ExpectedOutput, [switch]$NoFeed)
  $global:topicFeeds = @()
  $output = if ($Pipeline.Count) { @($Pipeline | & $about @Options) } else { @(& $about @Options) }
  if ($PSBoundParameters.ContainsKey('ExpectedOutput') -and ($output -join "`n") -cne ($ExpectedOutput -join "`n")) {
    throw "Wrong output: $($output -join '|')"
  }
  if ($Expected.Count) {
    if ($NoFeed) {
      if ($global:topicFeeds.Count) { throw 'Terms-only display must not invoke notebook pipelines' }
    } elseif (($global:topicFeeds[0] -join '|') -cne ($Expected -join '|')) {
      throw "Wrong topics: $($global:topicFeeds[0] -join '|'); expected $($Expected -join '|')"
    }
  } elseif (-not $NoNotebook -and ($global:topicFeeds.Count -or $output.Count)) {
    throw 'Empty input must not invoke notebook pipelines'
  }
}

$global:configs = @{}
$cwdConfig = Join-Path (Get-Location).Path '.ntaboutrc'
$global:configs[$cwdConfig] = @('Config0', 'Duplicate', ' ')
$global:configs[(Join-Path $HOME '.ntaboutrc')] = @('Home', 'Duplicate')
$rcfileTerms = @('Config0', 'Duplicate', 'Home')
$sourceTerms = @('CLI', 'Duplicate', 'Piped', 'Explicit')

Check @() @() @()
Check @('Explicit') @() @('Explicit') -ExpectedOutput @('# Fixture')
Check @('Piped') @('Piped') @('Piped') -ExpectedOutput @('# Fixture')
Check @('--terms=["CLI","Duplicate"]', 'Explicit') @('Piped') (Distinct $sourceTerms) -ExpectedOutput @('# Fixture')
Check @('--seeded=wide', 'Solo') @() @('Solo') -ExpectedOutput @('Solo', '', '↓↓↓', '', '# Fixture')
Check @('--seeded=list', 'Two words') @() @('Two words') -ExpectedOutput @('Two words', '', '↓↓↓', '', '# Fixture')
Check @('--seeded=omit', 'Solo') @() @('Solo') -ExpectedOutput @('# Fixture')
Check @('--seeded=only', 'Solo') @() @('Solo') -ExpectedOutput @('Solo') -NoFeed
Check @('--seeded=wide', 'Two words') @() @('Two words') -ExpectedOutput @('"Two words"', '', '↓↓↓', '', '# Fixture')
foreach ($options in @(
  @('Explicit', '--rcfiles'),
  @('Explicit', '-rc'),
  @('--rcfiles', 'Explicit'),
  @('-rc', 'Explicit', '--rcfiles')
)) {
  Check $options @() (Distinct (@('Explicit') + $rcfileTerms)) -ExpectedOutput @('# Fixture')
}
Check @('--rcfiles') @() $rcfileTerms -ExpectedOutput @('# Fixture')
Check @('-rc') @() $rcfileTerms -ExpectedOutput @('# Fixture')
Check @('--seeded', 'Solo', '--rcfiles') @() (Distinct (@('Solo') + $rcfileTerms)) -ExpectedOutput (@((Distinct (@('Solo') + $rcfileTerms)) -join ' '), '', '↓↓↓', '', '# Fixture')
Check @('--seeded', 'Solo') @() @('Solo') -ExpectedOutput @('Solo', '', '↓↓↓', '', '# Fixture')
Check @('--terms=["CLI","Duplicate"]', 'Explicit', '-rc') @('Piped') (Distinct ($sourceTerms + $rcfileTerms)) -ExpectedOutput @('# Fixture')
Check @('Explicit', '--omit', 'Shell', '-rc') @() (Distinct (@('Explicit') + $rcfileTerms)) -ExpectedOutput @('# Fixture')
Check @('--rcfiles', 'Explicit', '--omit', 'Shell') @() (Distinct (@('Explicit') + $rcfileTerms)) -ExpectedOutput @('# Fixture')

$global:configs = @{}
Check @('--rcfiles') @() @()
Check @('-rc') @() @()

foreach ($raw in @('bad JSON', 'null', '{}', '"String"', '[1]', '["Valid",null]')) {
  $result = @(& pwsh -NoProfile -File $about --terms $raw 2>&1)
  if ($LASTEXITCODE -ne 1 -or ($result -join "`n") -notmatch 'JSON array of strings') {
    throw "Invalid terms were not rejected: $raw"
  }
}
foreach ($legacy in @('-s', '--source', '-s=rcfiles', '--source=rcfiles')) {
  $result = @(& pwsh -NoProfile -File $about $legacy 2>&1)
  if ($LASTEXITCODE -ne 1 -or ($result -join "`n") -notmatch 'replaced by --rcfiles / -rc') {
    throw "Legacy option was not rejected: $legacy"
  }
}
foreach ($invalid in @('--rcfiles=true', '-rc=rcfiles')) {
  $result = @(& pwsh -NoProfile -File $about $invalid 2>&1)
  if ($LASTEXITCODE -ne 1 -or ($result -join "`n") -notmatch 'does not take a value') {
    throw "Flag value was not rejected: $invalid"
  }
}
'PASS: rcfile source selection, seeded provenance display (terms, ↓↓↓ boundary, then content), quiet unseeded and omit, terms-only, invalid formats and JSON'
