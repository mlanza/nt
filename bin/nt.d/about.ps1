#!/usr/bin/env pwsh
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

try {
  . "$PSScriptRoot/libs/about-section.ps1"
  . "$PSScriptRoot/libs/shell-section.ps1"
  . "$PSScriptRoot/libs/about-cache.ps1"

  function Invoke-AboutRender {
    param(
      [string[]]$Topics,
      [string[]]$Omit,
      [string]$Seeded
    )

    & {
      $prereqs = $Topics | nt prereq | nt seen
      $body = $Topics | nt seen | nt prereq | nt seen | nt page --less | nt tidy
      $body

      if ($null -ne $Seeded) {
        $seededTerms = @($Topics)
        if ($Seeded -ne 'omit') {
          if ($Seeded -eq 'list') {
            $seededTerms
          } else {
            ($seededTerms | ForEach-Object {
              if ($_ -match '\s') { ConvertTo-Json -InputObject $_ -Compress } else { $_ }
            }) -join ' '
          }
          if ($Seeded -eq 'only') { return }
          ''
          '↓↓↓'
          ''
        }
      }

      Write-AboutSection -Omit ('Skills' -in $Omit) -Build {
        $skills = @($body | nt fprops skills --list | nt seen)
        if (-not $skills.Count) { return }
        $content = @($skills | sort | nt props tags description -r description --heading=2)
        if ($content.Count) {
          @{ Title = 'Skills'; Body = { $content }.GetNewClosure() }
        }
      }

      Write-AboutSection -Omit ('See Also' -in $Omit) -Build {
        $wikilinks = @($body | nt fprops skills prerequisites --not | nt wikilinks | nt seen)
        # Empty native pipelines fall back to positional arguments, not an empty query.
        if (-not $wikilinks.Count) { return }
        $mentioned = @($wikilinks | nt n --unaliased | Where-Object { $_ -notin ($Topics + $prereqs) })
        if (-not $mentioned.Count) { return }
        $content = @($mentioned | sort | nt props tags description -r description --heading=2)
        if ($content.Count) {
          @{ Title = 'See Also'; Body = { $content }.GetNewClosure() }
        }
      }

      Write-AboutSection -Omit ('Shell' -in $Omit) -Build {
        $commands = @($body | nt shell)
        if ($commands.Count) {
          @{ Title = "Shell ($($commands.Count))"; Body = { Write-ShellCommands -Commands $commands }.GetNewClosure() }
        }
      }
    }
  }

  $inputTerms = @($input)
  $cliTerms = @()
  $omit = @()
  $sourceNames = @()
  $sourceMode = $false
  $seeded = $null
  $cacheBust = $false

  for ($i = 0; $i -lt $args.Count; $i++) {
    $arg = $args[$i]

    if ($arg -eq '-s' -or $arg -eq '--source' -or $arg -like '-s=*' -or $arg -like '--source=*') {
      $sourceMode = $true
      $value = if ($arg -eq '-s' -or $arg -eq '--source') {
        if ($i + 1 -lt $args.Count -and $args[$i + 1] -notlike '-*') {
          $args[++$i]
        } else {
          ''
        }
      } elseif ($arg -like '-s=*') {
        $arg.Substring(3)
      } else {
        $arg.Substring('--source='.Length)
      }
      if ($value) { $sourceNames += $value }
    } elseif ($sourceMode -and $arg -like '-*') {
      throw '--source must be last and followed only by source names.'
    } elseif ($sourceMode) {
      $sourceNames += $arg
    } elseif ($arg -eq '--cache-bust') {
      $cacheBust = $true
    } elseif ($arg -like '--cache-bust=*') {
      throw '--cache-bust does not take a value.'
    } elseif ($arg -eq '--seeded' -or $arg -like '--seeded=*') {
      $seeded = if ($arg -eq '--seeded') {
        if ($i + 1 -lt $args.Count -and $args[$i + 1] -in @('list', 'omit', 'only', 'wide')) {
          $args[++$i]
        } else { 'omit' }
      } else { $arg.Substring('--seeded='.Length) }
      if ($seeded -notin @('list', 'omit', 'only', 'wide')) { throw '--seeded must be list, omit, only or wide.' }
    } elseif ($arg -eq '--terms' -or $arg -like '--terms=*') {
      $raw = if ($arg -eq '--terms') {
        if ($i + 1 -ge $args.Count) { throw '--terms requires a JSON array of strings.' }
        $args[++$i]
      } else {
        $arg.Substring('--terms='.Length)
      }
      try {
        $parsed = ConvertFrom-Json -InputObject $raw -NoEnumerate
      } catch {
        throw '--terms must be a JSON array of strings.'
      }
      if ($parsed -isnot [array] -or @($parsed | Where-Object { $_ -isnot [string] }).Count) {
        throw '--terms must be a JSON array of strings.'
      }
      $cliTerms += $parsed
    } elseif ($arg -eq '--omit' -or $arg -like '--omit=*') {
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
      $inputTerms += $arg
    }
  }

  $topics = @($cliTerms) + @($inputTerms)
  $selectedSources = if ($sourceMode) {
    if (-not $sourceNames.Count) {
      @('rcfiles', 'folders')
    } else {
      $allowed = @('rcfiles', 'folders')
      foreach ($source in $sourceNames) {
        if ($source -notin $allowed) { throw "--source supports only rcfiles and folders: $source" }
      }
      @($allowed | Where-Object { $_ -in $sourceNames })
    }
  } else {
    @()
  }

  if ('rcfiles' -in $selectedSources) {
    $paths = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $directory = [IO.DirectoryInfo]::new((Get-Location).Path)
    while ($null -ne $directory) {
      $config = Join-Path $directory.FullName '.ntaboutrc'
      if ($paths.Add($config) -and (Test-Path -LiteralPath $config -PathType Leaf)) {
        $topics += @(Get-Content -LiteralPath $config)
      }
      $directory = $directory.Parent
    }
    $config = Join-Path $HOME '.ntaboutrc'
    if ($paths.Add($config) -and (Test-Path -LiteralPath $config -PathType Leaf)) {
      $topics += @(Get-Content -LiteralPath $config)
    }
  }

  if ('folders' -in $selectedSources) {
    try {
      $topics += @(& "$PSScriptRoot/../folders.ps1")
    } catch {
      [Console]::Error.WriteLine("⚠ folders failed: $($_.Exception.Message)")
    }
  }

  $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  $topics = @($topics | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ -and $seen.Add($_) })
  if (-not $topics.Count) { return }

  $cacheSpec = Get-AboutCacheSpec
  $cacheKey = if ($cacheSpec) {
    Get-AboutCacheKey -Topics $topics -Omit $omit -Seeded $seeded -Sources $selectedSources
  } else { $null }
  $cachePath = if ($cacheSpec) { Get-AboutCachePath -Root $cacheSpec.Root -Key $cacheKey } else { $null }
  if ($cacheSpec) {
    if ($cacheBust) {
      Clear-AboutCacheAll -Root $cacheSpec.Root
    } elseif (Test-AboutCacheFresh -Path $cachePath -Expire $cacheSpec.Expire) {
      $cached = Read-AboutCache -Path $cachePath
      if ($cached) {
        $cached
        return
      }
    }
  }

  $output = @(& Invoke-AboutRender -Topics $topics -Omit $omit -Seeded $seeded)
  $output

  if ($cacheSpec) {
    try {
      Write-AboutCache -Path $cachePath -Lines $output
    } catch {
      # Cache is best-effort; rendering still succeeds without it.
    }
  }
} catch [System.Management.Automation.NativeCommandExitException] {
  # Native commands already report their errors on stderr.
  exit $_.Exception.ExitCode
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
