function Get-ShellAllowRules {
  param([string[]]$Paths, [switch]$Silent)

  $rules = @()
  foreach ($path in ($Paths | Select-Object -Unique)) {
    if (-not [System.IO.File]::Exists($path)) { continue }
    try {
      $config = ConvertFrom-Json -InputObject ([System.IO.File]::ReadAllText($path)) -AsHashtable -ErrorAction Stop
      if ($config -isnot [System.Collections.IDictionary] -or $config['allow'] -isnot [array]) {
        throw 'Expected a top-level allow array.'
      }
      $valid = @()
      foreach ($rule in $config['allow']) {
        if ($rule -isnot [array] -or $rule.Count -eq 0) { throw 'Each allow rule must be a nonempty token array.' }
        foreach ($token in $rule) {
          if ($token -isnot [string] -or [string]::IsNullOrWhiteSpace($token)) {
            throw 'Allow tokens must be nonempty strings.'
          }
        }
        $valid += ,$rule
      }
      $rules += $valid
    } catch {
      if (-not $Silent) {
        [Console]::Error.WriteLine("Invalid shell allowlist '$path': $($_.Exception.Message)")
      }
    }
  }
  @{ Rules = $rules }
}

function Test-ShellAllowed {
  param([string]$Command, [array]$Rules)

  # Each extracted shell entry must be exactly one direct command; reject chains,
  # pipelines and nested shell calls. Allowed program behavior is outside this validation boundary.
  $tokens = $null
  $errors = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseInput($Command, [ref]$tokens, [ref]$errors)
  if ($errors.Count -or $ast.UsingStatements.Count -or $ast.Attributes.Count -or
      $ast.BeginBlock -or $ast.ProcessBlock -or $ast.CleanBlock -or
      $ast.ParamBlock -or $ast.EndBlock.Statements.Count -ne 1 -or $ast.EndBlock.Traps.Count) { return $false }
  $pipeline = $ast.EndBlock.Statements[0]
  if ($pipeline -isnot [System.Management.Automation.Language.PipelineAst] -or
      $pipeline.Background -or $pipeline.PipelineElements.Count -ne 1) { return $false }
  $call = $pipeline.PipelineElements[0]
  if ($call -isnot [System.Management.Automation.Language.CommandAst] -or
      $call.Redirections.Count -or $call.InvocationOperator -ne 'Unknown') { return $false }

  $words = @()
  foreach ($element in $call.CommandElements) {
    if ($element -is [System.Management.Automation.Language.StringConstantExpressionAst]) {
      $words += $element.Value
    } elseif ($element -is [System.Management.Automation.Language.CommandParameterAst] -and
              -not $element.Argument -and $element.Extent.Text -match '^--?[\w-]+$') {
      $words += $element.Extent.Text
    } else {
      # Variables, expandable strings, subexpressions, splatting and expressions are not literal tokens.
      return $false
    }
  }
  # Reject native stop-parsing and metacharacters even in quoted literals:
  # batch-file programs may reinterpret them after PowerShell tokenization.
  if ($words -contains '--%' -or @($words | Where-Object { $_ -match '[;&|<>`$()]' }).Count) {
    return $false
  }
  foreach ($rule in $Rules) {
    if ($words.Count -lt $rule.Count) { continue }
    $matches = $true
    for ($i = 0; $i -lt $rule.Count; $i++) {
      if (-not [string]::Equals($words[$i], $rule[$i], [StringComparison]::Ordinal)) {
        $matches = $false
        break
      }
    }
    if ($matches) { return $true }
  }
  $false
}
