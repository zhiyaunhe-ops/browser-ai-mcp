# Windows stdio 连接器试点

每个 MCP 连接只在注册时短暂启动 Node，随后由 Rust 转发字节。认证和角色绑定沿用共享服务，不重发中断的请求。Node 仍是共享服务和启动脚本的运行环境。

在仓库根目录安装 npm 依赖，使用 Windows Rust 工具链构建并验证。GNU 工具链需要配套的 `dlltool` 和 `as`。

```powershell
cargo build --locked --release --manifest-path native/Cargo.toml
node --test tests/yoncode-resident.test.js
```

在独立测试数据目录里，用测试客户端连接现有 Node 后台，核对工具列表、同一后台 PID、各角色和断开回收。只有客户端、连接器与服务使用相同 Windows 用户和完整性级别才适合切换。

| MCP 配置 | 值 |
| --- | --- |
| command | `native/target/release/browser-ai-stdio.exe` 的绝对路径 |
| args | Node 可执行文件绝对路径、`src/stdio-setup.js` 绝对路径、原有 `--tools execution` 或 `--tools review` 参数，保留原有角色开关 |

如果 Windows 降低了新程序的完整性级别，或与现有后台混用时报 `EPERM`，继续使用普通的 `node src/mcp.js` 注册。不要修改管道权限。非 Windows、显式 `--data-dir` 和 `--tools all` 沿用原入口。

## Related documents

- [安装 Browser AI](../install.md)
- [共享服务与页面回收](../README.md)
