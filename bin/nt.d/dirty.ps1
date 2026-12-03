#!/usr/bin/env pwsh
# UTF-8 stdin -> diagnostics on stderr; no stdout. Exit 0 clean, 1 suspect, 2 error.
param([Parameter(Position = 0, ValueFromRemainingArguments = $true)][string[]]$Rules)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/libs/text-hygiene.ps1"
try {
    if ($Rules -contains '--help' -or $Rules -contains '-h') { Show-HygieneHelp 'dirty'; exit 0 }
    $selected = @(Select-HygieneRules $Rules)
    [Console]::InputEncoding = [Text.UTF8Encoding]::new($false, $true)
    $text = [Console]::In.ReadToEnd()
    $dirty = $false
    foreach ($rule in $selected) {
        $count = & $rule.Find $text
        if ($count -gt 0) {
            $dirty = $true
            [Console]::Error.WriteLine("dirty [$($rule.Name)]: $count finding(s). $($rule.Description)")
        }
    }
    if ($dirty) { exit 1 }
    [Console]::Error.WriteLine('clean: stdin (selected rules)')
    exit 0
} catch {
    [Console]::Error.WriteLine("dirty: failed: $($_.Exception.Message)")
    exit 2
}
