function Write-ShellCommands {
  param([string[]]$Commands)

  if (-not $Commands) { return }

  $failures = @()
  foreach ($command in $Commands) {
    '$ `' + $command + '`'
    ''
    $stderrPath = [System.IO.Path]::GetTempFileName()
    try {
      # Isolate commands so their errors and exit calls cannot interrupt about.
      $script = @'
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
try {
  & {
'@ + "`n$command`n" + @'
  }
} catch [System.Management.Automation.NativeCommandExitException] {
  exit $_.Exception.ExitCode
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
'@
      $PSNativeCommandUseErrorActionPreference = $false
      & pwsh -NoProfile -Command $script 2> $stderrPath
      if ($LASTEXITCODE -ne 0) {
        $failures += [System.IO.File]::ReadAllText($stderrPath).TrimEnd("`r", "`n")
      }
    } finally {
      Remove-Item -LiteralPath $stderrPath -Force
    }
    ''
  }

  if ($failures.Count) {
    'The shell command(s) failed:'
    ''
    $failures -join "`n"
  }
}
