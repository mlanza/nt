$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/../bin/nt.d/libs/shell-allow.ps1"

function Assert-Allowed {
  param([string]$Command, [array]$Rules, [bool]$Expected)
  if ((Test-ShellAllowed -Command $Command -Rules $Rules) -ne $Expected) {
    throw "Unexpected permission for: $Command"
  }
}

$rules = @(@('roles'), @('hc'), @('nt', 'tags'))
foreach ($command in @('roles', 'roles list', 'hc --skill', 'hc run test', 'nt tags Hat', 'nt tags "two words"')) {
  Assert-Allowed $command $rules $true
}
foreach ($command in @(
  'roles-other', 'hc-other --skill', 'nt props description', 'nt tags-other Hat',
  './hc --skill', 'hc.exe --skill', 'hc --skill; roles', 'hc --skill && roles',
  'hc --skill || roles', 'roles | hc', 'roles > out', 'roles 2>&1',
  'roles $(hc --skill)', 'roles (hc --skill)', 'roles "$env:PATH"',
  'roles @args', '& hc --skill', '. hc --skill', 'roles &', 'roles --x:$(hc)',
  'roles --% & whoami', 'hc --% ; whoami', 'roles "& whoami"', 'roles ''$(whoami)''',
  'using module evil; hc --skill'
)) {
  Assert-Allowed $command $rules $false
}
Assert-Allowed 'hc --skill' (, @('hc', '--skill')) $true
Assert-Allowed 'hc --skills' (, @('hc', '--skill')) $false
Assert-Allowed 'roles' @() $false
'PASS: literal prefixes, lookalikes, default deny and injection rejection'

$dir = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
$null = New-Item -ItemType Directory $dir
try {
  $global = Join-Path $dir 'global.json'
  $local = Join-Path $dir 'local.json'
  $missing = Get-ShellAllowRules @($global, $local)
  if ($missing.Rules.Count) { throw 'Missing configs allowed commands' }
  [IO.File]::WriteAllText($global, '{"allow":[["roles"]]}')
  [IO.File]::WriteAllText($local, '{"allow":[["hc","--skill"]]}')
  $merged = Get-ShellAllowRules @($global, $local)
  Assert-Allowed 'roles' $merged.Rules $true
  Assert-Allowed 'hc --skill' $merged.Rules $true
  Assert-Allowed 'hc run' $merged.Rules $false
  foreach ($bad in @('{bad', '{"shell":{"allow":[["hc"]]}}', '{"allow":[["hc"],"roles"]}', '{"allow":[[]]}', '{"allow":[[null]]}')) {
    [IO.File]::WriteAllText($local, $bad)
    $invalid = Get-ShellAllowRules @($local)
    if ($invalid.Rules.Count) { throw 'Malformed config granted permissions' }
  }
  'PASS: config union, absent configs and malformed-config denial'
} finally {
  Remove-Item $dir -Recurse -Force
}
