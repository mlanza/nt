#!/usr/bin/env pwsh
# UTF-8 stdin -> UTF-8 stdout; diagnostics on stderr. Exit 0 success, 2 error.
# All transformations finish before output. No file writes or backups.
param([Parameter(Position = 0, ValueFromRemainingArguments = $true)][string[]]$Rules)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/libs/text-hygiene.ps1"
try {
    if ($Rules -contains '--help' -or $Rules -contains '-h') { Show-HygieneHelp 'clean'; exit 0 }
    $selected = @(Select-HygieneRules $Rules)
    [Console]::InputEncoding = [Text.UTF8Encoding]::new($false, $true)
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $text = [Console]::In.ReadToEnd()
    foreach ($rule in $selected) {
        $count = & $rule.Find $text
        if ($count -gt 0) {
            $text = & $rule.Fix $text
            [Console]::Error.WriteLine("clean [$($rule.Name)]: fixed $count finding(s). $($rule.Description)")
        }
    }
    [Console]::Out.Write($text)
    exit 0
} catch {
    [Console]::Error.WriteLine("clean: failed: $($_.Exception.Message)")
    exit 2
}
