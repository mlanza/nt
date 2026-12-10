$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$fixture = Join-Path $repo '.work/about-source-tests'
$null = New-Item -ItemType Directory -Force $fixture
$source = Get-Content -LiteralPath "$repo/bin/nt.d/about.ps1" -Raw
$source = $source.Replace('$PSScriptRoot/libs/', "$repo/bin/nt.d/libs/")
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
    wikilinks { }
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
  param([string[]]$Options, [string[]]$Pipeline, [string[]]$Expected, [switch]$NoNotebook, [string[]]$ExpectedOutput)
  $global:topicFeeds = @()
  $output = if ($Pipeline.Count) { @($Pipeline | & $about @Options) } else { @(& $about @Options) }
  # Rendering currently emits the body before seeds; unseeded calls also emit seeds.
  if ($ExpectedOutput.Count -and -not ($Options -match '^--seeded')) {
    $ExpectedOutput += @(($Expected -join ' '), '', '↓↓↓', '')
  }
  if ($PSBoundParameters.ContainsKey('ExpectedOutput') -and ($output -join "`n") -cne ($ExpectedOutput -join "`n")) {
    throw "Wrong output: $($output -join '|')"
  }
  if ($Expected.Count) {
    if (($global:topicFeeds[0] -join '|') -cne ($Expected -join '|')) {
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
Check @('--seeded=wide', 'Solo') @() @('Solo') -ExpectedOutput @('# Fixture', 'Solo', '', '↓↓↓', '')
Check @('--seeded=list', 'Two words') @() @('Two words') -ExpectedOutput @('# Fixture', 'Two words', '', '↓↓↓', '')
Check @('--seeded=omit', 'Solo') @() @('Solo') -ExpectedOutput @('# Fixture')
Check @('--seeded=only', 'Solo') @() @('Solo') -ExpectedOutput @('# Fixture', 'Solo')
foreach ($options in @(
  @('Explicit', '-s'),
  @('Explicit', '-s', 'rcfiles'),
  @('Explicit', '--source=rcfiles'),
  @('Explicit', '--source', 'rcfiles', '--source', 'rcfiles')
)) {
  Check $options @() (Distinct (@('Explicit') + $rcfileTerms)) -ExpectedOutput @('# Fixture')
}
Check @('-s') @() $rcfileTerms -ExpectedOutput @('# Fixture')
Check @('--seeded', 'Solo', '-s') @() (Distinct (@('Solo') + $rcfileTerms))
Check @('--seeded', 'Solo') @() @('Solo')
Check @('--terms=["CLI","Duplicate"]', 'Explicit', '-s') @('Piped') (Distinct ($sourceTerms + $rcfileTerms)) -ExpectedOutput @('# Fixture')

$global:configs = @{}
Check @('-s', 'rcfiles') @() @()
Check @('-s') @() @()

foreach ($raw in @('bad JSON', 'null', '{}', '"String"', '[1]', '["Valid",null]')) {
  $result = @(& pwsh -NoProfile -File $about --terms $raw 2>&1)
  if ($LASTEXITCODE -ne 1 -or ($result -join "`n") -notmatch 'JSON array of strings') {
    throw "Invalid terms were not rejected: $raw"
  }
}
foreach ($invalidSource in @('bad', 'terms', 'folders')) {
  $result = @(& pwsh -NoProfile -File $about --source $invalidSource 2>&1)
  if ($LASTEXITCODE -ne 1 -or ($result -join "`n") -notmatch 'supports only rcfiles:') {
    throw "Invalid source was not rejected: $invalidSource"
  }
}
'PASS: rcfile source selection, seeded formatting, default terms-only, invalid formats and JSON'
