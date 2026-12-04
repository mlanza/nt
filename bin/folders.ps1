$folder = Get-Item -LiteralPath (Get-Location).Path
$seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
while ($null -ne $folder.Parent) {
  if ($seen.Add($folder.Name)) {
    "@$($folder.Name)"
  }
  $folder = $folder.Parent
}
