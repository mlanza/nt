#!/usr/bin/env pwsh

. "$PSScriptRoot/libs/shell-allow.ps1"
$silent = $args -contains '--silent'
$allow = Get-ShellAllowRules -Silent:$silent -Paths @(
  (Join-Path ([Environment]::GetFolderPath('UserProfile')) '.shellrc'),
  (Join-Path $PWD.Path '.shellrc')
)

$content = @($input) -join "`n"
$properties = [regex]::Matches($content, '(?m)^[\t ]*(?:-\s+)?shell::[^\S\r\n]*(?<value>[^\r\n]*)')

$seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)

foreach ($property in $properties) {
  foreach ($command in [regex]::Matches($property.Groups['value'].Value, '(?<!`)`(?<command>[^`\r\n]+)`(?!`)')) {
    $text = $command.Groups['command'].Value
    if (-not $seen.Add($text)) { continue }

    if (Test-ShellAllowed -Command $text -Rules $allow.Rules) {
      $text
    } elseif (-not $silent) {
      [Console]::Error.WriteLine("nt shell: ignored command not allowed by .shellrc: $text")
    }
  }
}
