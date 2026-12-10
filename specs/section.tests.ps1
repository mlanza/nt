$ErrorActionPreference = 'Stop'
$section = "$PSScriptRoot/../bin/nt.d/section.ps1"
function nt {
  $command = $args[0]
  $rest = @($args | Select-Object -Skip 1)
  switch ($command) {
    page {
      $global:pageCalls++
      if ($rest[0] -cne $global:tag -or $rest[1] -ne '--agent') { throw 'Wrong intro page' }
      "# $($rest[0])"; 'Intro'
    }
    tags {
      if ($rest[0] -cne $global:tag) { throw 'Wrong tag' }
      $global:names
    }
    props {
      $global:propsCalls++
      $names = @($input)
      if (-not $names.Count) { throw 'Empty catalog must not query props' }
      if (($rest -join '|') -cne 'description|-r|description|--heading|2') { throw 'Wrong description rendering' }
      foreach ($name in $names) { "## $name"; 'description:: fixture' }
    }
    default { throw "Unexpected command: $command" }
  }
}
foreach ($tag in @('Hat', 'Skill')) {
  $global:tag = $tag
  $global:names = @('Writer', '', 'Developer', 'Writer')
  $global:pageCalls = 0
  $global:propsCalls = 0
  $output = @(& $section $tag)
  if (($output -join '|') -cne "# $tag|Intro|## Developer|description:: fixture|## Writer|description:: fixture") { throw 'Wrong default section' }
  if ($global:pageCalls -ne 1 -or $global:propsCalls -ne 1) { throw 'Wrong default calls' }
  $global:pageCalls = 0
  $output = @(& $section --tag $tag --title Catalog --no-page)
  if ($global:pageCalls -ne 0 -or ($output -join '|') -cne '|# Catalog||## Developer|description:: fixture|## Writer|description:: fixture') { throw 'Wrong no-page/title section' }
}
$global:names = @()
$global:propsCalls = 0
$output = @(& $section Skill --no-page)
if ($output.Count -or $global:propsCalls) { throw 'Empty catalog must stay empty' }
$global:pageCalls = 0
$global:propsCalls = 0
$output = @(@('Writer', ' Developer ', '', 'Writer') | & $section --title Skills --no-page)
if (($output -join '|') -cne '|# Skills||## Developer|description:: fixture|## Writer|description:: fixture') { throw 'Wrong stdin section' }
if ($global:pageCalls -or $global:propsCalls -ne 1) { throw 'Stdin mode must not include a tag page' }
$output = @('Developer' | & $section)
if (($output -join '|') -cne '## Developer|description:: fixture') { throw 'Stdin must work without a title' }
$global:propsCalls = 0
$output = @(@('', ' ') | & $section --title Skills --no-page)
if ($output.Count -or $global:propsCalls) { throw 'Empty stdin must not render an empty section or query props' }
foreach ($options in @( @(), @('--tag'), @('--title'), @('--unknown'), @('Skill', 'Extra'))) {
  $output = @(& pwsh -NoProfile -File $section @options 2>&1)
  if ($LASTEXITCODE -ne 1) { throw "Invalid arguments accepted: $options" }
}
'PASS: tag catalogs and stdin references, intro pages, titles, no-page, sorting, empty input, and invalid arguments'
