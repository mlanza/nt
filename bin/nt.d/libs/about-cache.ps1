function Get-AboutConfigPath {
  $homeDir = $HOME ?? $env:HOME ?? $env:USERPROFILE
  $env:NOTE_CONFIG ?? (Join-Path $homeDir '.config/nt/config.toml')
}

function Get-AboutCacheExpire {
  param([string]$Text)

  if (-not $Text) { return [TimeSpan]::FromMinutes(30) }

  $inCache = $false
  foreach ($line in ($Text -split "`r?`n")) {
    $trim = $line.Trim()
    if ($trim -match '^\[cache\]\s*(?:#.*)?$') {
      $inCache = $true
      continue
    }
    if ($inCache -and $trim -match '^\[[^\]]+\]') {
      break
    }
    if ($inCache -and $trim -match '^expire\s*=\s*(?<raw>"[^"]*"|''[^'']*''|\S+)\s*(?:#.*)?$') {
      $raw = $matches.raw.Trim('"', "'")
      if ($raw -match '^(?<value>\d+)(?<unit>ms|s|m|h|d)$') {
        $value = [double]$matches.value
        switch ($matches.unit) {
          'ms' { return [TimeSpan]::FromMilliseconds($value) }
          's' { return [TimeSpan]::FromSeconds($value) }
          'm' { return [TimeSpan]::FromMinutes($value) }
          'h' { return [TimeSpan]::FromHours($value) }
          'd' { return [TimeSpan]::FromDays($value) }
        }
      }
      return $null
    }
  }

  [TimeSpan]::FromMinutes(30)
}

function Get-AboutCacheLocation {
  param([string]$Text)

  $inCache = $false
  foreach ($line in ($Text -split "`r?`n")) {
    $trim = $line.Trim()
    if ($trim -match '^\[cache\]\s*(?:#.*)?$') { $inCache = $true; continue }
    if ($inCache -and $trim -match '^\[[^\]]+\]') { break }
    if ($inCache -and $trim -match '^location\s*=\s*(?<raw>"[^"]*"|''[^'']*''|\S+)\s*(?:#.*)?$') {
      $location = $matches.raw.Trim('"', "'")
      if ($location -eq 'dotfile') { return 'dotfile' }
      if ($location -eq 'temp') { return 'temp' }
      throw "Unsupported cache location: $location"
    }
  }
  'temp'
}

function Get-AboutCacheSpec {
  param([switch]$Dotfile)
  $path = Get-AboutConfigPath
  try {
    $text = if (Test-Path -LiteralPath $path -PathType Leaf) {
      Get-Content -LiteralPath $path -Raw
    } else { $null }
    $expire = Get-AboutCacheExpire $text
    if ($null -eq $expire -or $expire -le [TimeSpan]::Zero) { return $null }
    $configuredLocation = Get-AboutCacheLocation $text
    $location = if ($Dotfile -and $configuredLocation -eq 'dotfile') { 'dotfile' } else { 'temp' }
    [pscustomobject]@{
      ConfigPath = $path
      Expire = $expire
      Location = $location
      Root = if ($location -eq 'dotfile') { (Get-Location).Path } else { Join-Path ([IO.Path]::GetTempPath()) 'ntabout' }
    }
  } catch {
    $null
  }
}

function Get-AboutNormalizedTerms {
  param([string[]]$Terms)

  $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  @($Terms | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ -and $seen.Add($_) })
}

function Get-AboutCacheKey {
  param(
    [string[]]$Topics,
    [string[]]$Omit,
    [string]$Seeded,
    [string[]]$Sources,
    [object[]]$Sections
  )

  $parts = @(
    'ntabout'
    'v3'
    ('topics=' + ((Get-AboutNormalizedTerms $Topics) -join [char]0x1F))
    ('omit=' + ((Get-AboutNormalizedTerms $Omit) -join [char]0x1F))
    ('seeded=' + ([string]$Seeded))
    ('sources=' + ((Get-AboutNormalizedTerms $Sources) -join [char]0x1F))
    ('sections=' + (ConvertTo-Json -InputObject @($Sections) -Compress -Depth 5))
  )
  $bytes = [Text.Encoding]::UTF8.GetBytes(($parts -join [char]0x1E))
  [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
}

function Get-AboutCachePath {
  param(
    [string]$Root,
    [string]$Key,
    [string]$Location = 'temp'
  )

  if ($Location -eq 'dotfile') { return Join-Path $Root '.ntabout' }
  Join-Path $Root "ntabout-$Key.md"
}

function Test-AboutCacheFresh {
  param(
    [string]$Path,
    [TimeSpan]$Expire
  )

  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
  $age = [DateTime]::UtcNow - (Get-Item -LiteralPath $Path).LastWriteTimeUtc
  $age -lt $Expire
}

function Read-AboutCache {
  param([string]$Path)

  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
  @(Get-Content -LiteralPath $Path)
}

function Write-AboutCache {
  param(
    [string]$Path,
    [string[]]$Lines
  )

  $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Path)
  Set-Content -LiteralPath $Path -Value $Lines
}

function Clear-AboutCache {
  param([string]$Path)

  if (Test-Path -LiteralPath $Path -PathType Leaf) {
    Remove-Item -LiteralPath $Path -Force
  }
}

function Clear-AboutCacheAll {
  param([string]$Root)

  if (-not (Test-Path -LiteralPath $Root -PathType Container)) { return }
  Get-ChildItem -LiteralPath $Root -Filter 'ntabout-*.md' -File -ErrorAction SilentlyContinue |
    Remove-Item -Force -ErrorAction SilentlyContinue
}
