#!/usr/bin/env pwsh
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

try {
  $inputNames = @($input | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ })
  $tag = $null
  $title = $null
  $includePage = $true
  for ($i = 0; $i -lt $args.Count; $i++) {
    $arg = $args[$i]
    if ($arg -eq '--no-page') {
      $includePage = $false
    } elseif ($arg -in @('--tag', '--title')) {
      if ($i + 1 -ge $args.Count -or $args[$i + 1] -like '-*' -or [string]::IsNullOrWhiteSpace($args[$i + 1])) {
        throw "$arg requires a value."
      }
      $value = $args[++$i]
      if ($arg -eq '--tag') { $tag = $value } else { $title = $value }
    } elseif ($arg -like '-*') {
      throw "Unknown option: $arg"
    } elseif ($null -eq $tag) {
      $tag = $arg
    } else {
      throw "Unexpected argument: $arg"
    }
  }
  if ($tag -and $inputNames.Count) { throw 'Supply either a tag or page names on stdin, not both.' }
  if (-not $tag -and -not $inputNames.Count -and -not $title) { throw 'A tag or page names on stdin are required.' }
  if ($tag -and $includePage) { nt page $tag --agent }
  $names = if ($tag) {
    @(nt tags $tag | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Sort-Object -Unique)
  } else { @($inputNames | Sort-Object -Unique) }
  if ($names.Count) {
    $content = @($names | nt props description -r description --heading 2)
    if ($content.Count) {
      if ($title) { ''; "# $title"; '' }
      $content
    }
  }
} catch [System.Management.Automation.NativeCommandExitException] {
  exit $_.Exception.ExitCode
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
