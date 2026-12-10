#!/usr/bin/env pwsh
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$inputTerms = @($input)
if ($inputTerms.Count) {
  $inputTerms | & "$PSScriptRoot/bin/nt.d/about.ps1" @args
} else {
  & "$PSScriptRoot/bin/nt.d/about.ps1" @args
}
