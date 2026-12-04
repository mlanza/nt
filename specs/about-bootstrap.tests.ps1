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
function Distinct {
  param([string[]]$Items)
  $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  @($Items | Where-Object { $_ -and $seen.Add($_) })
}
function Check {
  param([string[]]$Options, [string[]]$Pipeline, [string[]]$Expected, [int]$FolderCalls = 0, [switch]$NoNotebook, [string[]]$ExpectedOutput)
  $global:topicFeeds = @()
  $global:folderCalls = 0
  $output = if ($Pipeline.Count) { @($Pipeline | & $about @Options) } else { @(& $about @Options) }
  if ($PSBoundParameters.ContainsKey('ExpectedOutput') -and ($output -join "`n") -cne ($ExpectedOutput -join "`n")) {
    throw "Wrong output: $($output -join '|')"
  }
  if ($global:folderCalls -ne $FolderCalls) { throw 'Wrong folder call count' }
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
$folderTerms = @('@folder', 'Duplicate')
$defaultTerms = Distinct ($rcfileTerms + @('@folder'))
$soloTerms = Distinct (@('Solo') + $defaultTerms)
$wideAllTerms = Distinct (@('CLI', 'Duplicate', 'Piped', 'Explicit') + $defaultTerms)
Check @() @() $defaultTerms 1 -ExpectedOutput @('# Fixture')
Check @('Explicit') @() (Distinct (@('Explicit') + $defaultTerms)) 1 -ExpectedOutput @('# Fixture')
Check @('Explicit', '-s') @() @('Explicit') 0 -ExpectedOutput @('# Fixture')
Check @('-s') @() @() 0 -NoNotebook -ExpectedOutput @()
Check @('Explicit', '-s', 'rcfiles') @() (@('Explicit') + $rcfileTerms) 0 -ExpectedOutput @('# Fixture')
Check @('Explicit', '--source', 'folders') @() (Distinct (@('Explicit') + $folderTerms)) 1 -ExpectedOutput @('# Fixture')
Check @('Explicit', '--source=folders') @() (Distinct (@('Explicit') + $folderTerms)) 1 -ExpectedOutput @('# Fixture')
Check @('Explicit', '-s', 'rcfiles', 'folders') @() (Distinct (@('Explicit') + $rcfileTerms + @('@folder'))) 1 -ExpectedOutput @('# Fixture')
Check @('Explicit', '--source', 'rcfiles', '--source', 'folders') @() (Distinct (@('Explicit') + $rcfileTerms + @('@folder'))) 1 -ExpectedOutput @('# Fixture')
Check @('--terms=["CLI","Duplicate"]', 'Explicit') @('Piped') (Distinct (@('CLI', 'Duplicate', 'Piped', 'Explicit') + $defaultTerms)) 1 -ExpectedOutput @('# Fixture')
Check @('--seeded', '--terms=["CLI","Duplicate"]', 'Explicit') @('Piped') $wideAllTerms 1 -ExpectedOutput @('# Fixture')
Check @('--seeded=wide', 'Solo') @() $soloTerms 1 -ExpectedOutput @(($soloTerms -join ' '), '', '↓↓↓', '', '# Fixture')
Check @('--seeded=list', 'Two words') @() (Distinct (@('Two words') + $defaultTerms)) 1 -ExpectedOutput ((Distinct (@('Two words') + $defaultTerms)) + @('', '↓↓↓', '', '# Fixture'))
Check @('--seeded=omit', 'Solo', '-s', 'folders') @() (Distinct (@('Solo') + $folderTerms)) 1 -ExpectedOutput @('# Fixture')
Check @('--seeded=only', 'Solo', '-s') @() @() 0 -NoNotebook -ExpectedOutput @('Solo')
Check @('--seeded') @() $defaultTerms 1 -ExpectedOutput @('# Fixture')
$global:configs = @{}
Check @('-s', 'rcfiles', '-s', 'folders') @() $defaultTerms 1 -ExpectedOutput @('# Fixture')
# Invalid JSON fails before notebook access. Use child processes because about exits.
foreach ($raw in @('bad JSON', 'null', '{}', '"String"', '[1]', '["Valid",null]')) {
  $result = @(& pwsh -NoProfile -File $about --terms $raw 2>&1)
  if ($LASTEXITCODE -ne 1 -or ($result -join "`n") -notmatch 'JSON array of strings') {
    throw "Invalid terms were not rejected: $raw"
  }
}
$result = @(& pwsh -NoProfile -File $about --source bad 2>&1)
if ($LASTEXITCODE -ne 1 -or ($result -join "`n") -notmatch 'rcfiles and folders') { throw 'Invalid source was not rejected' }
$result = @(& pwsh -NoProfile -File $about -s terms 2>&1)
if ($LASTEXITCODE -ne 1 -or ($result -join "`n") -notmatch 'rcfiles and folders') { throw 'Reserved terms source was not rejected' }
'PASS: source selection, seeded formatting, default all sources, invalid formats and JSON'
