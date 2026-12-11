#!/usr/bin/env pwsh
<#
.SYNOPSIS
  Expand terms in a prompt using existing nt helpers.
.DESCRIPTION
  Reads a prompt from an optional positional argument or stdin. When terms
  are detected through `nt terms`, it appends an `---` section with the
  context pulled from `nt about`. The section is only added when
  terms are present.
#>
param(
  [string]$prompt
)
# Initialize prompt and payload from stdin if piped
$rawInput = ''
if ([Console]::IsInputRedirected) {
  $rawInput = [Console]::In.ReadToEnd()
}
$payload = $null
$skillValues = @()
$index = 0
while ($index -lt $args.Count) {
  $arg = $args[$index]
  if ($arg -match '(?i)^(?:-{1,2}(?:skill|action))(?:=(.+))?$') {
    $value = $matches[1]
    if (-not $value) {
      $index++
      if ($index -ge $args.Count) {
        break
      }
      $value = $args[$index]
    }
    if ($value) {
      $skillValues += $value
    }
  }
  $index++
}
if ($skillValues.Count -gt 0) {
  $skillValues = $skillValues |
    Where-Object { $_ } |
    ForEach-Object { $_.Trim() }
  $formattedActions = $skillValues | ForEach-Object {
    if ($_ -match '^\[\[.+\]\]$') {
      $_
    } else {
      "[[${_}]]"
    }
  }
  $prompt = "You are $([string]::Join(' and ', $formattedActions))."
}
if (-not $prompt -and $rawInput) {
  $prompt = $rawInput
} elseif ($prompt -and $rawInput) {
  $payload = $rawInput
}
if (-not $prompt) {
  return
}
$cleanPrompt = $prompt.TrimEnd("`r", "`n")
if (-not $cleanPrompt.Trim()) {
  return
}
$terms = @($cleanPrompt | nt terms) |
  ForEach-Object { $_.Trim() } |
  Where-Object { $_ } |
  Select-Object -Unique
$pattern = '(?s)(\[{3,})(.+?)(\]{3,})'
$finalPrompt = [regex]::Replace($cleanPrompt, $pattern, [System.Text.RegularExpressions.MatchEvaluator]{
  param($match)
  $open = $match.Groups[1].Value
  $close = $match.Groups[3].Value
  $inner = $match.Groups[2].Value
  $count = [math]::Min($open.Length, $close.Length)
  $target = [math]::Max(2, $count - 1)
  $prefix = '[' * $target
  $suffix = ']' * $target
  return "$prefix$inner$suffix"
})
# Plain `nt about` with no display flags: the ↓↓↓ seeded boundary belongs
# only to explicit --seeded calls, never to appended prompt context.
$aboutArgs = @('about') + $terms
$contextOutput = & nt @aboutArgs
$contextText = ($contextOutput -join "`n").Trim()
if ($LASTEXITCODE -ne 0 -or -not $contextText) {
  $warnings = ($terms | ForEach-Object { "⚠️ [[$_]]" }) -join ', '
  $contextText = "[Terms not found: $warnings]"
}

# Handle payload if present
if ($payload) {
  if ($terms.Count -gt 0) {
    $promptBlock = "$finalPrompt`n`n---`n$contextText"
  } else {
    $promptBlock = $finalPrompt
  }
  Write-Output $promptBlock
  $payloadTrimmed = $payload.TrimEnd("`r", "`n")
  # blank line before separator
  Write-Output ""
  $sepOutput = $payloadTrimmed | nt sep
  $sepOutput = $sepOutput -replace '(?m)^---$', "---`n# Input"
  Write-Output $sepOutput
  return
}

if ($terms.Count -eq 0) {
  Write-Output $finalPrompt
  return
}

Write-Output "$finalPrompt`n`n---`n$contextText"
