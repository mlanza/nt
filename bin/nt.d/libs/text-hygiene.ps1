# Shared rule catalog: Find(text) returns a finding count; Fix(text) returns new text.
# Find and Fix are pure: no reads, writes, logging, or mutation of their input.
# Descriptions serve both --help and per-rule diagnostics; defaults encode policy.
# Only the help renderer below performs output; command scripts own stdin/stdout.
function Get-HygieneRules {
    @(
        [pscustomobject]@{
            Name = 'bom'; Default = $true
            Description = 'Remove U+FEFF encoding signatures (BOM), including embedded artifacts. Legacy intentional word-joining use is also removed.'
            Find = { param($text) [regex]::Matches($text, '\uFEFF').Count }
            Fix = { param($text) $text.Replace([string][char]0xFEFF, '') }
        }
        [pscustomobject]@{
            Name = 'zero-width'; Default = $true
            Description = 'Remove U+200B invisible word-break opportunities. WARNING: these may be intentional in some languages.'
            Find = { param($text) [regex]::Matches($text, '\u200B').Count }
            Fix = { param($text) $text.Replace([string][char]0x200B, '') }
        }
        [pscustomobject]@{
            Name = 'non-joiner'; Default = $true
            Description = 'Remove U+200C zero-width non-joiners, which prevent character joining. WARNING: meaningful in some languages.'
            Find = { param($text) [regex]::Matches($text, '\u200C').Count }
            Fix = { param($text) $text.Replace([string][char]0x200C, '') }
        }
        [pscustomobject]@{
            Name = 'joiner'; Default = $true
            Description = 'Remove U+200D zero-width joiners, which join characters/emoji. WARNING: may change language shaping or emoji.'
            Find = { param($text) [regex]::Matches($text, '\u200D').Count }
            Fix = { param($text) $text.Replace([string][char]0x200D, '') }
        }
        [pscustomobject]@{
            Name = 'nul'; Default = $true
            Description = 'Remove U+0000 NUL characters: binary padding/artifacts with no intended role in Markdown text.'
            Find = { param($text) [regex]::Matches($text, '\u0000').Count }
            Fix = { param($text) $text.Replace([string][char]0x0000, '') }
        }
        [pscustomobject]@{
            Name = 'nbsp'; Default = $true
            Description = 'Replace U+00A0 non-breaking spaces with ordinary spaces, preserving word boundaries.'
            Find = { param($text) [regex]::Matches($text, '\u00A0').Count }
            Fix = { param($text) $text.Replace([string][char]0x00A0, ' ') }
        }
        [pscustomobject]@{
            Name = 'line-endings'; Default = $true
            Description = 'Repair mixed endings/bare CR; preserve dominant CRLF or LF (ties use LF). Uniform CRLF is clean.'
            Find = {
                param($text)
                $crlf = [regex]::Matches($text, "`r`n").Count
                $lf = [regex]::Matches($text, "(?<!`r)`n").Count
                $bare = [regex]::Matches($text, "`r(?!`n)").Count
                if ($crlf -gt 0 -and $lf -gt 0) { $bare + [Math]::Min($crlf, $lf) } else { $bare }
            }
            Fix = {
                param($text)
                $crlf = [regex]::Matches($text, "`r`n").Count
                $lf = [regex]::Matches($text, "(?<!`r)`n").Count
                $normalized = $text.Replace("`r`n", "`n").Replace("`r", "`n")
                if ($crlf -gt $lf) { $normalized.Replace("`n", "`r`n") } else { $normalized }
            }
        }
        [pscustomobject]@{
            Name = 'format'; Default = $false
            Description = 'Remove OTHER Unicode Cf characters (e.g. bidi controls). Opt-in: may change meaningful text.'
            Find = { param($text) [regex]::Matches($text, '[\p{Cf}-[\uFEFF\u200B\u200C\u200D]]').Count }
            Fix = { param($text) $text -replace '[\p{Cf}-[\uFEFF\u200B\u200C\u200D]]', '' }
        }
        [pscustomobject]@{
            Name = 'backslash-wraps'; Default = $false
            Description = 'Collapse backslash line wraps to a space. Opt-in: may change Markdown hard breaks or code.'
            Find = { param($text) [regex]::Matches($text, '\\\r?\n[\t ]*').Count }
            Fix = { param($text) $text -replace '\\\r?\n[\t ]*', ' ' }
        }
    )
}

# Select only requested facets, in pipeline order; reject typos before reading input.
function Select-HygieneRules {
    param([string[]]$Names)
    $rules = @(Get-HygieneRules)
    if (-not $Names) { return $rules | Where-Object Default }
    foreach ($name in $Names) {
        $rule = $rules | Where-Object Name -EQ $name
        if (-not $rule) { throw "Unknown rule '$name'. Available: $($rules.Name -join ', ')." }
        $rule
    }
}

function Show-HygieneHelp {
    param([string]$Command)
    [Console]::Error.WriteLine("nt $Command [rule ...] < text (UTF-8 stdin; no file writes)")
    [Console]::Error.WriteLine('No rules: use defaults (*). Named rules: run only those, in supplied order.')
    [Console]::Error.WriteLine('Facets are positional rule names, not switches. Both tools accept the same names.')
    [Console]::Error.WriteLine('Defaults follow the historical note-cleaning policy, not a guarantee that matching text is corrupt.')
    [Console]::Error.WriteLine('format and backslash-wraps require explicit names: they may remove valid bidi controls or Markdown/code syntax.')
    foreach ($rule in (Get-HygieneRules)) {
        $mark = if ($rule.Default) { '*' } else { ' ' }
        [Console]::Error.WriteLine("$mark $($rule.Name): $($rule.Description)")
    }
    [Console]::Error.WriteLine('dirty: no stdout; exit 0 clean for selected rules, 1 suspect, 2 error. Reports every matching rule on stderr.')
    [Console]::Error.WriteLine('clean: transformed UTF-8 stdout, changes on stderr; exit 0 success, 2 error. No automatic write-back or backups.')
    [Console]::Error.WriteLine('Strict UTF-8 input: malformed bytes fail; no guessed Windows-1252 conversion. Already decoded/replaced upstream bytes cannot be recovered.')
    [Console]::Error.WriteLine('Text checks cannot diagnose source-file encoding, terminal display, or Logseq database paste corruption.')
    [Console]::Error.WriteLine('Examples:')
    [Console]::Error.WriteLine("  nt page Coding | nt $Command                  # default facets")
    [Console]::Error.WriteLine("  nt page Coding | nt $Command nul nbsp         # only these two facets")
    [Console]::Error.WriteLine('  nt page Coding | nt clean bom | nt clean nbsp # compose narrow fixes')
    [Console]::Error.WriteLine('  nt page Coding | nt clean bom nbsp | nt dirty bom nbsp # verify the same facets')
    [Console]::Error.WriteLine('To include an opt-in facet with defaults, name every desired facet explicitly; named facets replace, not extend, defaults.')
}
