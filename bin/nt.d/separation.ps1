#!/usr/bin/env pwsh
# Bounded outgoing-reference traversal. Keep stdout as plain terms for pipelines.
$ErrorActionPreference = 'Stop'
$degrees = 0
$includeTags = $false
$roots = [System.Collections.Generic.List[string]]::new()
try {
  for ($i = 0; $i -lt $args.Count; $i++) {
    $arg = [string]$args[$i]
    switch -Regex ($arg) {
      '^--degrees(?:=(.*))?$' {
        $value = $Matches[1]
        if ($arg -eq '--degrees') {
          if (++$i -ge $args.Count) { throw '--degrees requires a nonnegative integer.' }
          $value = [string]$args[$i]
        }
        if ($value -notmatch '^\d+$' -or -not [int]::TryParse($value, [ref]$degrees)) {
          throw '--degrees requires a nonnegative integer.'
        }
        break
      }
      '^--tags$' { $includeTags = $true; break }
      '^-' { throw "Unknown option: $arg" }
      default { $roots.Add($arg) }
    }
  }
  if ([Console]::IsInputRedirected) {
    foreach ($line in ([Console]::In.ReadToEnd() -split '\r?\n')) {
      if ($line.Trim()) { $roots.Add($line.Trim()) }
    }
  }
  if (-not $roots.Count) { throw 'Supply a term directly or through stdin.' }

  function Invoke-NtChecked {
    param([string[]]$Arguments)
    $global:LASTEXITCODE = 0
    $result = @(& nt @Arguments)
    if ($LASTEXITCODE -ne 0) { throw "nt $($Arguments[0]) failed." }
    $result
  }

  $seen = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $resolved = [System.Collections.Generic.Dictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase)
  $queue = [System.Collections.Generic.Queue[object]]::new()
  function Add-Term {
    param([string]$Reference, [int]$Distance)
    if (-not $Reference.Trim()) { return }
    if (-not $resolved.ContainsKey($Reference)) {
      $canonical = ((Invoke-NtChecked @('name', $Reference)) -join "`n").Trim()
      $resolved[$Reference] = $canonical
      if (-not $canonical) { Write-Warning "Unresolved reference: $Reference" }
    }
    $canonical = $resolved[$Reference]
    if ($canonical -and $seen.Add($canonical)) {
      $queue.Enqueue(@{ Name = $canonical; Distance = $Distance })
    }
  }
  foreach ($root in $roots) { Add-Term $root 0 }
  while ($queue.Count) {
    $item = $queue.Dequeue()
    Write-Output $item.Name
    # Degree 0 includes direct links; each additional degree adds another hop.
    if ($item.Distance -gt $degrees) { continue }
    $content = (Invoke-NtChecked @('page', $item.Name)) -join "`n"
    # Ignore fenced examples, matching nt terms' default policy.
    $content = [regex]::Replace($content, '(?s)```.*?```', '')
    $tagLines = [regex]::Matches($content, '(?m)^\s*(?:-\s+)?tags::\s*(.*)$')
    $ordinary = [regex]::Replace($content, '(?m)^\s*(?:-\s+)?tags::.*$', '')
    $global:LASTEXITCODE = 0
    $references = @($ordinary | nt terms)
    if ($LASTEXITCODE -ne 0) { throw 'nt terms failed.' }
    if ($includeTags) {
      $references += @($ordinary | nt terms --type tag)
      if ($LASTEXITCODE -ne 0) { throw 'nt terms failed.' }
      foreach ($line in $tagLines) {
        foreach ($tag in ($line.Groups[1].Value -split ',')) {
          $tag = $tag.Trim() -replace '^#', '' -replace '^\[\[|\]\]$', ''
          if ($tag) { $references += $tag }
        }
      }
    }
    foreach ($reference in $references) { Add-Term $reference ($item.Distance + 1) }
  }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
