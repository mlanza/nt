#!/usr/bin/env pwsh
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

try {
  . "$PSScriptRoot/libs/about-section.ps1"
  . "$PSScriptRoot/libs/shell-section.ps1"
  . "$PSScriptRoot/libs/about-cache.ps1"

  function Get-AboutSections {
    $json = & deno run --allow-read "$PSScriptRoot/libs/about-sections.js" (Get-AboutConfigPath)
    ConvertFrom-Json -InputObject ($json -join "`n")
  }

  function Invoke-AboutRender {
    param(
      [string[]]$Topics,
      [string[]]$Omit,
      [string]$Seeded,
      [object[]]$Sections,
      [switch]$Hierarchy
    )

    & {
      # Seeded provenance: show the incoming terms, then the ↓↓↓ boundary
      # ("this produces that"), then everything those terms produced. The
      # boundary belongs only to explicit --seeded list/wide display; omit
      # stays quiet and only stops after the terms. Gate on the known modes:
      # PowerShell binds $null to a [string] param as '', which defeated the
      # old \$null -ne \$Seeded test and printed the boundary everywhere.
      if ($Seeded -in @('list', 'wide', 'only')) {
        $seededTerms = @($Topics)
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

      $prereqs = $Topics | nt prereq | nt seen
      $pageOptions = @('--less')
      if ($Hierarchy) { $pageOptions += '--hierarchy' }
      $body = $Topics | nt seen | nt prereq | nt seen | nt page @pageOptions | nt tidy
      $body

      foreach ($section in $Sections) {
        Write-AboutSection -Omit ($section.key -in $Omit) -Build {
          if ($section.key -eq 'shell') {
            $commands = @($body | nt shell)
            if ($commands.Count) {
              @{ Title = "$($section.title) ($($commands.Count))"; Body = { Write-ShellCommands -Commands $commands }.GetNewClosure() }
            }
            return
          }
          $references = @($body | nt fprops $section.key --list | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | nt seen)
          if (-not $references.Count) { return }
          $content = @($references | sort | nt props tags description -r description --heading=2)
          if ($content.Count) {
            @{ Title = $section.title; Body = { $content }.GetNewClosure() }
          }
        }
      }
    }
  }

  $inputTerms = @($input)
  $cliTerms = @()
  $omit = @()
  $rcfiles = $false
  $seeded = $null
  $cacheBust = $false
  $dotfile = $false
  $hierarchy = $true

  for ($i = 0; $i -lt $args.Count; $i++) {
    $arg = $args[$i]

    if ($arg -eq '--hierarchy') {
      $hierarchy = $true
    } elseif ($arg -like '--hierarchy=*') {
      throw '--hierarchy does not take a value.'
    } elseif ($arg -eq '--rcfiles' -or $arg -eq '-rc') {
      $rcfiles = $true
    } elseif ($arg -like '--rcfiles=*' -or $arg -like '-rc=*') {
      throw '--rcfiles / -rc does not take a value.'
    } elseif ($arg -eq '-s' -or $arg -eq '--source' -or $arg -like '-s=*' -or $arg -like '--source=*') {
      throw '--source / -s has been replaced by --rcfiles / -rc.'
    } elseif ($arg -eq '--dotfile') {
      $dotfile = $true
    } elseif ($arg -like '--dotfile=*') {
      throw '--dotfile does not take a value.'
    } elseif ($arg -eq '--cache-bust') {
      $cacheBust = $true
    } elseif ($arg -like '--cache-bust=*') {
      throw '--cache-bust does not take a value.'
    } elseif ($arg -eq '--seeded' -or $arg -like '--seeded=*') {
      $seeded = if ($arg -eq '--seeded') {
        if ($i + 1 -lt $args.Count -and $args[$i + 1] -in @('list', 'omit', 'only', 'wide')) {
          $args[++$i]
        } else { 'wide' }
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
        if ($i + 1 -ge $args.Count -or $args[$i + 1] -like '-*') {
          throw '--omit requires a section name or comma-separated section names.'
        }
        $args[++$i]
      } else {
        $arg.Substring('--omit='.Length)
      }
      $values = @($value)
      if ($arg -eq '--omit') {
        while ($i + 1 -lt $args.Count -and $args[$i + 1] -notlike '-*') {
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
  $selectedSources = if ($rcfiles) { @('rcfiles') } else { @() }

  if ($rcfiles) {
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

  $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  $topics = @($topics | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ -and $seen.Add($_) })
  if (-not $topics.Count) { return }

  $sections = @(Get-AboutSections)
  # Cache freshness is deliberately controlled by expiry and explicit busting,
  # including namespace membership and description changes.
  $cacheSpec = Get-AboutCacheSpec -Dotfile:$dotfile
  $cacheKey = if ($cacheSpec -and $cacheSpec.Location -ne 'dotfile') {
    Get-AboutCacheKey -Topics $topics -Omit $omit -Seeded $seeded -Sources $selectedSources -Sections $sections
  } else { $null }
  $cachePath = if ($cacheSpec) { Get-AboutCachePath -Root $cacheSpec.Root -Key $cacheKey -Location $cacheSpec.Location } else { $null }
  if ($cacheSpec) {
    if ($cacheBust) {
      if ($cacheSpec.Location -eq 'dotfile') { Clear-AboutCache -Path $cachePath }
      else { Clear-AboutCacheAll -Root $cacheSpec.Root }
    } elseif (Test-AboutCacheFresh -Path $cachePath -Expire $cacheSpec.Expire) {
      $cached = Read-AboutCache -Path $cachePath
      if ($cached) {
        $cached
        return
      }
    }
  }

  $output = @(& Invoke-AboutRender -Topics $topics -Omit $omit -Seeded $seeded -Sections $sections -Hierarchy:$hierarchy)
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
