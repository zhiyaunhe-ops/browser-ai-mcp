# YonCode PreToolUse: keep local shell work available, route YonBIP clients to MCP.
$ErrorActionPreference = 'Stop'
$call = ConvertFrom-Json -InputObject $env:YONCODE_TOOL_INPUT -AsHashtable
$cmd = $call.command
if ($cmd -isnot [string]) { return }
$client = '(?i)\bbip-cli(?:\.js|\.cmd|\.exe)?\b|[/\\]iuap-apcom-[\w-]+[/\\]scripts[/\\]|\bego-browser(?:\.exe)?\s+nodejs\b|\bworkflow\s+bill\s+submit-predict\b|https?://[\w.-]*yonyoucloud\.com\b'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseInput($cmd, [ref]$tokens, [ref]$errors)
$commands = @($ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.CommandAst] }, $true))
$readOnly = @('Get-Content','gc','Get-Item','Get-ChildItem','Select-String','Select-Object','rg','cat','grep')
if ($commands.Count -gt 0 -and !($commands | Where-Object { $_.GetCommandName() -notin $readOnly }) -and $cmd -notmatch '[;&|{}$<>]') { return }
$refused = $cmd -match $client
if (!$refused) {
    # A YonCode shell can start the predictor by its file name without naming bip-cli.
    foreach ($m in [regex]::Matches($cmd, '(?i)(?:file:///)?(?:"([^"]+\.(?:[cm]?js|ps1|py|cmd|bat|sh))"|''([^'']+\.(?:[cm]?js|ps1|py|cmd|bat|sh))''|([^\s"''()]+\.(?:[cm]?js|ps1|py|cmd|bat|sh))\b)')) {
        $file = ($m.Groups | Select-Object -Skip 1 | Where-Object Success | Select-Object -First 1).Value -replace '^file:///', ''
        if (Test-Path -LiteralPath $file -PathType Leaf) {
            if ([IO.File]::ReadAllText((Resolve-Path -LiteralPath $file).Path) -match $client) { $refused = $true; break }
        }
    }
}
if ($refused) {
    $reason = 'YONBIP_MCP_REQUIRED: YonBIP 业务操作使用 browser-ai MCP。审批预测：run_begin 后用 product_tools(action="workflow", operation="workflow_bill_predict")；其他业务按目录选择。不要改用另一个脚本重试。'
    @{hookSpecificOutput=@{hookEventName='PreToolUse';permissionDecision='deny';permissionDecisionReason=$reason}} | ConvertTo-Json -Compress
    exit 0
}
