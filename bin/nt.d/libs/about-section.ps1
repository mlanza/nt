function Write-AboutSection {
  param(
    [bool]$Omit,
    [scriptblock]$Build
  )

  # Build lazily: omitted sections do not query content or run commands.
  if ($Omit) { return }
  $section = & $Build
  if (-not $section) { return }

  ''
  '---'
  "# $($section.Title)"
  ''
  & $section.Body
}
