$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$fixture = Join-Path $repo '.work/about-section-tests'
$null = New-Item -ItemType Directory -Force $fixture
$source = Get-Content -LiteralPath "$repo/bin/nt.d/about.ps1" -Raw
$source = $source.Replace('$PSScriptRoot/libs/', "$repo/bin/nt.d/libs/")
$source = $source.Replace('$cacheSpec = Get-AboutCacheSpec -Dotfile:$dotfile', '$cacheSpec = $null')
$source = $source.Replace('$sections = @(Get-AboutSections)', '$sections = @($global:testSections)')
$source = $source.Replace('Write-ShellCommands -Commands $commands', 'Get-TestShellOutput')
$about = Join-Path $fixture 'about.ps1'
Set-Content -LiteralPath $about -Value $source

function nt {
  $command, $rest = $args
  $lines = @($input)
  $global:calls.Add($command) > $null
  switch ($command) {
    prereq { $lines }
    seen { $lines }
    page { '# Fixture' }
    tidy { $lines }
    fprops { $global:references[$rest[0]] }
    props {
      if (-not $lines.Count) { throw 'Empty reference expansion' }
      foreach ($line in $lines) { "## $line"; 'description:: fixture' }
    }
    shell { $global:shellCommands }
    default { throw "Unexpected command: $command" }
  }
}
function Get-TestShellOutput { 'fixture command output' }
function Check {
  param([hashtable]$References, [string[]]$Options, [string[]]$Titles, [int]$PropsCalls, [int]$ShellCalls = 0)
  $global:references = $References
  $global:calls = [Collections.Generic.List[string]]::new()
  $output = @(& $about Fixture @Options)
  $actual = @($output | Where-Object { $_ -match '^# (Skills|See Also|Related Reading|Tools \(1\))$' })
  if (($actual -join '|') -cne ($Titles -join '|')) { throw "Wrong headings: $actual" }
  if (@($global:calls | Where-Object { $_ -eq 'props' }).Count -ne $PropsCalls) { throw 'Wrong props call count' }
  if (@($global:calls | Where-Object { $_ -eq 'shell' }).Count -ne $ShellCalls) { throw 'Wrong shell call count' }
  foreach ($title in $Titles) {
    $index = [array]::IndexOf($output, $title)
    if ($output[$index - 1] -ne '---' -or $output[$index + 1] -ne '') { throw 'Wrong section framing' }
  }
}
$global:testSections = @(
  @{ key = 'skills'; title = 'Skills' },
  @{ key = 'see-also'; title = 'See Also' },
  @{ key = 'shell'; title = 'Shell' }
)
Check @{} @('--omit', 'shell') @() 0
Check @{ skills = @('Coding') } @('--omit=shell') @('# Skills') 1
Check @{ 'see-also' = @('Architecture') } @('--omit=shell') @('# See Also') 1
$both = @{ skills = @('Coding'); 'see-also' = @('Architecture') }
Check $both @('--omit=shell') @('# Skills', '# See Also') 2
Check $both @('--omit', 'shell', '--omit', 'see-also') @('# Skills') 1
Check $both @('--omit=skills,see-also,shell') @() 0
Check $both @('--omit', 'skills', 'see-also', 'shell') @() 0
Check @{} @() @() 0 1
$global:testSections = @(@{ key = 'related'; title = 'Related Reading' })
Check @{ related = @('Architecture') } @() @('# Related Reading') 1
Check @{ related = @('Architecture') } @('--omit=related') @() 0
Check @{ related = @('Architecture') } @('--omit=Related Reading') @('# Related Reading') 1
$global:testSections = @()
Check $both @() @() 0
$global:testSections = @(@{ key = 'shell'; title = 'Tools' })
$global:shellCommands = @('fixture-help')
Check @{} @() @('# Tools (1)') 0 1
Check @{} @('--omit=shell') @() 0
$global:testSections = @(
  @{ key = 'skills'; title = 'Skills' },
  @{ key = 'see-also'; title = 'See Also' },
  @{ key = 'shell'; title = 'Tools' }
)
Check $both @() @('# Skills', '# See Also', '# Tools (1)') 2 1
$global:testSections = @($global:testSections[2], $global:testSections[1], $global:testSections[0])
Check $both @() @('# Tools (1)', '# See Also', '# Skills') 2 1
'PASS: configured-only metadata sections, configured order, common properties, key-based omit, and special shell titles'
