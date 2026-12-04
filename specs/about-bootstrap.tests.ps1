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
$allNotebookTerms = Distinct ($rcfileTerms + $folderTerms)
$explicitTerms = @('Explicit')
$sourceTerms = @('CLI', 'Duplicate', 'Piped', 'Explicit')
$termsOnly = Distinct ($sourceTerms + $explicitTerms)
$termsPlusNotebook = Distinct ($termsOnly + $allNotebookTerms)

Check @() @() @()
Check @('Explicit') @() $explicitTerms 0 -ExpectedOutput @('# Fixture')
Check @('Piped') @('Piped') @('Piped') 0 -ExpectedOutput @('# Fixture')
Check @('--terms=["CLI","Duplicate"]', 'Explicit') @('Piped') (Distinct ($sourceTerms)) 0 -ExpectedOutput @('# Fixture')
Check @('--seeded=wide', 'Solo') @() @('Solo') 0 -ExpectedOutput @('Solo', '', '↓↓↓', '', '# Fixture')
Check @('--seeded=list', 'Two words') @() @('Two words') 0 -ExpectedOutput @('Two words', '', '↓↓↓', '', '# Fixture')
Check @('--seeded=omit', 'Solo') @() @('Solo') 0 -ExpectedOutput @('# Fixture')
Check @('--seeded=only', 'Solo') @() @() 0 -NoNotebook -ExpectedOutput @('Solo')
Check @('Explicit', '-s') @() (Distinct (@('Explicit') + $allNotebookTerms)) 1 -ExpectedOutput @('# Fixture')
Check @('-s') @() $allNotebookTerms 1 -ExpectedOutput @('# Fixture')
Check @('Explicit', '-s', 'rcfiles') @() (Distinct (@('Explicit') + $rcfileTerms)) 0 -ExpectedOutput @('# Fixture')
Check @('Explicit', '--source', 'folders') @() (Distinct (@('Explicit') + $folderTerms)) 1 -ExpectedOutput @('# Fixture')
Check @('Explicit', '--source=folders') @() (Distinct (@('Explicit') + $folderTerms)) 1 -ExpectedOutput @('# Fixture')
Check @('Explicit', '-s', 'rcfiles', 'folders') @() (Distinct (@('Explicit') + $allNotebookTerms)) 1 -ExpectedOutput @('# Fixture')
Check @('Explicit', '--source', 'rcfiles', '--source', 'folders') @() (Distinct (@('Explicit') + $allNotebookTerms)) 1 -ExpectedOutput @('# Fixture')
Check @('--seeded', 'Solo', '-s') @() (Distinct (@('Solo') + $allNotebookTerms)) 1 -ExpectedOutput @('# Fixture')
Check @('--seeded', 'Solo', '-s', 'folders') @() (Distinct (@('Solo') + $folderTerms)) 1 -ExpectedOutput @('# Fixture')
Check @('--seeded', 'Solo') @() @('Solo') 0 -ExpectedOutput @('# Fixture')
Check @('-s', 'rcfiles', '-s', 'folders') @() $allNotebookTerms 1 -ExpectedOutput @('# Fixture')

$global:configs = @{}
Check @('-s', 'rcfiles', '-s', 'folders') @() $folderTerms 1 -ExpectedOutput @('# Fixture')
Check @('-s') @() $folderTerms 1 -ExpectedOutput @('# Fixture')

foreach ($raw in @('bad JSON', 'null', '{}', '"String"', '[1]', '["Valid",null]')) {
  $result = @(& pwsh -NoProfile -File $about --terms $raw 2>&1)
  if ($LASTEXITCODE -ne 1 -or ($result -join "`n") -notmatch 'JSON array of strings') {
    throw "Invalid terms were not rejected: $raw"
  }
}
$result = @(& pwsh -NoProfile -File $about --source bad 2>&1)
if ($LASTEXITCODE -ne 1 -or ($result -join "`n") -notmatch 'rcfiles and folders') { throw 'Invalid source was not rejected' }
$result = @(& pwsh -NoProfile -File $about -s terms 2>&1)
if ($LASTEXITCODE -ne 1 -or ($result -join "`n") -notmatch 'rcfiles and folders') { throw 'Reserved source was not rejected' }
'PASS: source selection, seeded formatting, default terms-only, invalid formats and JSON'
