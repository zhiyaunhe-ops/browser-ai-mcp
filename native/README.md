# Windows stdio 连接器

每个 MCP 连接只在注册时短暂启动 Node，随后由 Rust 转发字节。认证和角色绑定沿用共享服务，不重发中断的请求。Node 仍是共享服务和启动脚本的运行环境。

在仓库根目录安装 npm 依赖，使用 Windows Rust 工具链构建并验证。GNU 工具链需要配套的 `dlltool` 和 `as`。

```powershell
cargo build --locked --release --manifest-path native/Cargo.toml
if ($LASTEXITCODE) { throw 'Build failed' }
$dir = Join-Path $env:LOCALAPPDATA 'Programs/BrowserAI'
New-Item -ItemType Directory -Force $dir | Out-Null
Copy-Item native/target/release/browser-ai-stdio.exe $dir
$env:BROWSER_AI_TEST_STDIO = Join-Path $dir 'browser-ai-stdio.exe'
node --test tests/yoncode-resident.test.js
```

工作区可能带有低完整性标签，因此先复制到用户程序目录再测试。测试覆盖独立数据目录中的 Node、原生和混合连接。切换时保留原环境变量，尤其是参与后台身份校验的 `BROWSER_AI_EGO_BIN`。只有客户端、连接器与服务使用相同 Windows 用户和完整性级别才适合切换。

| MCP 配置 | 值 |
| --- | --- |
| command | 通过测试的安装路径（上面的 `$env:BROWSER_AI_TEST_STDIO`） |
| args | Node 可执行文件绝对路径、`src/stdio-setup.js` 绝对路径、原有 `--tools execution` 或 `--tools review` 参数，保留原有角色开关 |

如果 Windows 降低了新程序的完整性级别，或与现有后台混用时报 `EPERM`，继续使用普通的 `node src/mcp.js` 注册。不要修改管道权限。非 Windows、显式 `--data-dir` 和 `--tools all` 沿用原入口。

## 验证客户端能独立退出

用两个客户端连接同一后台，先关闭启动后台的客户端。它应立即释放标准输入、输出和错误管道，另一个客户端仍能列出工具。若第一个客户端一直等到后台退出，检查它实际启动的是否为重新构建的连接器，而不是旧安装目录中的程序。

## Windows 内存采样器

从仓库根目录构建并安装独立的只读工具：

~~~powershell
cargo build --locked --release --manifest-path native/Cargo.toml --bin ego-memory
if ($LASTEXITCODE) { throw 'Build failed' }
$dir = Join-Path $env:LOCALAPPDATA 'Programs/Yoncode/BrowserAI/resources-v1'
New-Item -ItemType Directory -Force $dir | Out-Null
Copy-Item native/target/release/ego-memory.exe $dir
node src/yoncode-resident.js --status
~~~

状态命令只在查询时运行采样器，不常驻。没有运行中的共享服务时，也可直接运行 `ego-memory.exe`。它只读取 Windows 进程计数器，列出占用最大的五个 Ego 进程。数值单位为字节；`unavailable` 非零代表有进程无法测量，合计只覆盖 `sampled` 个进程。无需改动 Ego Lite 安装或配置。

## Related documents

- [安装 Browser AI](../install.md)
- [共享服务与页面回收](../README.md)
