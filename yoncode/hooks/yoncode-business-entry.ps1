# YonCode PreToolUse: keep local shell work available, route YonBIP clients to MCP.
$ErrorActionPreference = 'Stop'
if (-not $env:YONCODE_TOOL_INPUT) { return }
$call = ConvertFrom-Json -InputObject $env:YONCODE_TOOL_INPUT -AsHashtable -Depth 32
$cmd = $call.command
if ($cmd -isnot [string] -or -not $cmd.Trim()) { return }
$client = '(?i)\bbip-cli(?:\.js|\.cmd|\.exe)?\b|[/\\]iuap-apcom-[\w-]+[/\\]scripts[/\\]|\bego-browser(?:\.exe)?\s+nodejs\b|\bworkflow\s+bill\s+submit-predict\b|https?://[\w.-]*yonyoucloud\.com\b'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseInput($cmd, [ref]$tokens, [ref]$errors)
$commands = @($ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.CommandAst] }, $true))
$hasRedirection = @($ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.RedirectionAst] }, $true)).Count -gt 0
$readOnly = @(
    'Set-Location','cd','sl','Push-Location','pushd','Pop-Location','popd','Get-Location','pwd',
    'Get-Content','gc','cat','type','Get-Item','gi','Get-ChildItem','gci','dir','ls',
    'Select-String','sls','Select-Object','select','Where-Object','where','Sort-Object','sort',
    'Measure-Object','measure','Format-Table','ft','Format-List','fl','Out-String',
    'Test-Path','Resolve-Path','Split-Path','Join-Path','rg','grep','head','tail','wc'
)
# Allow pure read-only inspection pipelines (including Set-Location; Get-ChildItem | Select-Object) with no write redirections.
$allReadOnly = ($commands.Count -gt 0) -and (-not $hasRedirection) -and (-not ($commands | Where-Object {
    $cname = $_.GetCommandName()
    (-not $cname) -or ($cname -notin $readOnly) -or ($_.InvocationOperator -in @('Ampersand','Dot'))
}))
if ($allReadOnly) { return }

$directEgo = $commands | Where-Object {
    $name = $_.GetCommandName()
    $argsList = $_.CommandElements
    $name -and ([IO.Path]::GetFileName($name) -in @('ego-browser','ego-browser.exe','ego-browser.cmd')) -and
        $argsList.Count -gt 1 -and $argsList[1] -is [System.Management.Automation.Language.StringConstantExpressionAst] -and
        $argsList[1].Value -eq 'nodejs'
}
$refused = [bool]$directEgo -or $cmd -match $client
if (!$refused) {
    # Only scan referenced script file contents when the command actually executes an interpreter or script.
    $execRunners = @('node','node.exe','pwsh','pwsh.exe','powershell','powershell.exe','python','python.exe','python3','cmd','cmd.exe','bash','sh','ego-browser','ego-browser.exe')
    $invokesScript = [bool]($commands | Where-Object {
        $cname = $_.GetCommandName()
        ($_.InvocationOperator -in @('Ampersand','Dot')) -or
        ($cname -and ($cname.ToLowerInvariant() -in $execRunners -or $cname -match '(?i)\.(?:[cm]?js|ps1|py|cmd|bat|sh)$'))
    })
    if ($invokesScript) {
        foreach ($m in [regex]::Matches($cmd, '(?i)(?:file:///)?(?:"([^"]+\.(?:[cm]?js|ps1|py|cmd|bat|sh))"|''([^'']+\.(?:[cm]?js|ps1|py|cmd|bat|sh))''|([^\s"''()]+\.(?:[cm]?js|ps1|py|cmd|bat|sh))\b)')) {
            $file = ($m.Groups | Select-Object -Skip 1 | Where-Object Success | Select-Object -First 1).Value -replace '^file:///', ''
            if (Test-Path -LiteralPath $file -PathType Leaf) {
                if ([IO.File]::ReadAllText((Resolve-Path -LiteralPath $file).Path) -match $client) { $refused = $true; break }
            }
        }
    }
}
if ($refused) {
    $reason = 'YONBIP_MCP_REQUIRED: YonBIP 业务操作使用 browser-ai MCP。审批预测：run_begin 后用 product_tools(action="workflow", operation="workflow_bill_predict")；页面操作用 run_begin + browser_run（勿直接调 ego-browser nodejs 或 bip-cli）；其他业务按 product_tools 目录选择。不要改用另一个脚本重试。'
    @{hookSpecificOutput=@{hookEventName='PreToolUse';permissionDecision='deny';permissionDecisionReason=$reason}} | ConvertTo-Json -Compress
    exit 0
}
