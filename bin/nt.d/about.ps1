#!/usr/bin/env pwsh
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

try {
  . "$PSScriptRoot/libs/about-section.ps1"
  . "$PSScriptRoot/libs/shell-section.ps1"
  $topics = @($input)
  $omit = @()
  for ($i = 0; $i -lt $args.Count; $i++) {
    $arg = $args[$i]
    if ($arg -eq '--omit' -or $arg -like '--omit=*') {
      $value = if ($arg -eq '--omit') {
        if ($i + 1 -ge $args.Count -or $args[$i + 1] -like '--*') {
          throw '--omit requires a section name or comma-separated section names.'
        }
        $args[++$i]
      } else {
        $arg.Substring('--omit='.Length)
      }
      $values = @($value)
      if ($arg -eq '--omit') {
        while ($i + 1 -lt $args.Count -and $args[$i + 1] -notlike '--*') {
          $values += $args[++$i]
        }
      }
      $names = @($values | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() })
      if ($names -contains '') { throw '--omit requires nonempty section names.' }
      $omit += $names
    } else {
      $topics += $arg
    }
  }
  $prereqs = $topics | nt prereq | nt seen
  $body = $topics | nt seen | nt prereq | nt seen | nt page --less | nt tidy
  $body
  Write-AboutSection -Omit ('Skills' -in $omit) -Build {
    $skills = @($body | nt fprops skills --list | nt seen)
    if (-not $skills.Count) { return }
    $content = @($skills | sort | nt props tags description -r description --heading=2)
    if ($content.Count) {
      @{ Title = 'Skills'; Body = { $content }.GetNewClosure() }
    }
  }
  Write-AboutSection -Omit ('See Also' -in $omit) -Build {
    $wikilinks = @($body | nt fprops skills prerequisites --not | nt wikilinks | nt seen)
    # Empty native pipelines fall back to positional arguments, not an empty query.
    if (-not $wikilinks.Count) { return }
    $mentioned = @($wikilinks | nt n --unaliased | Where-Object { $_ -notin ($topics + $prereqs) })
    if (-not $mentioned.Count) { return }
    $content = @($mentioned | sort | nt props tags description -r description --heading=2)
    if ($content.Count) {
      @{ Title = 'See Also'; Body = { $content }.GetNewClosure() }
    }
  }
  Write-AboutSection -Omit ('Shell' -in $omit) -Build {
    $commands = @($body | nt shell)
    if ($commands.Count) {
      @{ Title = "Shell ($($commands.Count))"; Body = { Write-ShellCommands -Commands $commands }.GetNewClosure() }
    }
  }
} catch [System.Management.Automation.NativeCommandExitException] {
  # Native commands already report their errors on stderr.
  exit $_.Exception.ExitCode
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
