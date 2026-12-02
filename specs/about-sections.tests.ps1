$ErrorActionPreference = 'Stop'
$about = "$PSScriptRoot/../bin/nt.d/about.ps1"

# Mock the dispatcher boundary, including its dangerous empty-input fallback.
function nt {
  $command, $rest = $args
  $lines = @($input)
  $global:aboutTestCalls.Add($command) > $null
  switch ($command) {
    prereq { $lines }
    seen { $lines }
    page { '# Fixture' }
    tidy { $lines }
    fprops {
      if ($rest -contains '--list') { $global:aboutTestSkills }
      else { '# Fixture' }
    }
    wikilinks { $global:aboutTestLinks }
    n {
      if (-not $lines.Count) { throw 'Page name is required' }
      $lines
    }
    props {
      if (-not $lines.Count) { throw 'Unintended positional page expansion' }
      foreach ($line in $lines) { "## $line"; 'description:: fixture' }
    }
    shell { throw 'Omitted Shell was queried' }
    default { throw "Unexpected command: $command" }
  }
}
function Check {
  param([string[]]$Skills, [string[]]$Links, [string[]]$Options, [string[]]$ExpectedTitles, [int]$PropsCalls, [int]$NameCalls)
  $global:aboutTestSkills = $Skills
  $global:aboutTestLinks = $Links
  $global:aboutTestCalls = [Collections.Generic.List[string]]::new()
  $output = @(& $about Fixture @Options)
  $titles = @($output | Where-Object { $_ -match '^# (Skills|See Also)$' })
  if (($titles -join '|') -ne ($ExpectedTitles -join '|')) { throw "Wrong sections: $titles" }
  if (@($global:aboutTestCalls | Where-Object { $_ -eq 'props' }).Count -ne $PropsCalls) { throw 'Wrong props call count' }
  if (@($global:aboutTestCalls | Where-Object { $_ -eq 'n' }).Count -ne $NameCalls) { throw 'Wrong name call count' }
  if (@($output | Where-Object { $_ -eq '---' }).Count -ne $ExpectedTitles.Count) { throw 'Wrong separator count' }
  foreach ($title in $ExpectedTitles) {
    $index = [array]::IndexOf($output, $title)
    if ($output[$index - 1] -ne '---' -or $output[$index - 2] -ne '' -or $output[$index + 1] -ne '') { throw 'Changed separator formatting' }
  }
}
Check @('Summarizing') @() @('--omit=Shell') @('# Skills') 1 0
Check @() @() @('--omit', 'Shell') @() 0 0
Check @() @('Fixture') @('--omit=Shell') @() 0 1
Check @() @('Other') @('--omit=Shell') @('# See Also') 1 1
Check @('Summarizing') @('Other') @('--omit=Shell') @('# Skills', '# See Also') 2 1
Check @('Summarizing') @('Other') @('--omit=Skills,See Also,Shell') @() 0 0
Check @('Summarizing') @('Other') @('--omit', 'Skills', 'See Also', 'Shell') @() 0 0
Check @('Summarizing') @('Other') @('--omit=Skills', '--omit=Shell') @('# See Also') 1 1
'PASS: empty Skills, absent/filtered See Also, populated sections, separators, omit forms and lazy Shell'
