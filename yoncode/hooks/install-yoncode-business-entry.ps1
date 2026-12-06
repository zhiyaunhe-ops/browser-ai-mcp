# Install into the existing registered YonCode shell hook so active sessions also see updates.
$ErrorActionPreference = 'Stop'
$workspace = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$guard = (Resolve-Path (Join-Path $PSScriptRoot 'yoncode-business-entry.ps1')).Path.Replace('\','/')
$hook = Join-Path $HOME '.yoncode/hooks/require-ego-lite.ps1'
$settings = Get-Content (Join-Path $HOME '.yoncode/settings.json') -Raw | ConvertFrom-Json
foreach ($shell in 'PowerShell','Bash') {
    $commands = ($settings.hooks.PreToolUse | Where-Object matcher -eq $shell).hooks.command
    if (!($commands -match 'require-ego-lite\.ps1')) { throw "Existing Ego hook is not registered for $shell" }
}
$source = [IO.File]::ReadAllText($hook)
if ($source.Contains($guard)) { return }
$anchor = '$command = $inputData.command'
if (!$source.Contains($anchor)) { throw "Unknown YonCode hook format: $hook" }
$rootPattern = '^' + [regex]::Escape($workspace) + '(?:[\\/]|$)'
$line = "if ((Get-Location).Path -match '$($rootPattern.Replace("'","''"))') { . '$($guard.Replace("'","''"))' }"
[IO.File]::WriteAllText($hook, $source.Replace($anchor, $line + [Environment]::NewLine + $anchor))
