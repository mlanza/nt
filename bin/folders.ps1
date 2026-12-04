$configPath = Join-Path $HOME '.foldersrc'
if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) { return }

$comparison = if ($IsWindows) { [System.StringComparer]::OrdinalIgnoreCase } else { [System.StringComparer]::Ordinal }
$allowed = [System.Collections.Generic.HashSet[string]]::new($comparison)
foreach ($line in Get-Content -LiteralPath $configPath) {
  $entry = $line.Trim()
  if (-not $entry) { continue }
  if ($entry -eq '~') {
    $entry = $HOME
  } elseif ($entry.StartsWith('~/') -or $entry.StartsWith('~\')) {
    $entry = Join-Path $HOME $entry.Substring(2)
  }
  if (-not [System.IO.Path]::IsPathFullyQualified($entry)) { continue }
  $directory = Get-Item -LiteralPath $entry -ErrorAction SilentlyContinue
  if ($directory -is [System.IO.DirectoryInfo]) {
    $null = $allowed.Add($directory.FullName)
  }
}

$folder = Get-Item -LiteralPath (Get-Location).Path
$ancestor = $folder
$ceiling = $null
while ($null -ne $ancestor) {
  if ($allowed.Contains($ancestor.FullName)) {
    $ceiling = $ancestor
  }
  $ancestor = $ancestor.Parent
}
if ($null -eq $ceiling) { return }

$seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
while ($null -ne $folder.Parent) {
  if ($seen.Add($folder.Name)) {
    "@$($folder.Name)"
  }
  if ($comparison.Equals($folder.FullName, $ceiling.FullName)) { break }
  $folder = $folder.Parent
}
