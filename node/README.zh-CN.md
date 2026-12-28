<div align="center">

# ForkSelf Node

[English](README.md) · **简体中文**

**一个控制面，统一调度你所有机器上的所有编码 Agent。**

[ForkSelf](../README.zh-CN.md) · [本机启动](../docs/quickstart.zh-CN.md)

[Controller](../controller/README.zh-CN.md) · [Dashboard](../dashboard/README.zh-CN.md) · [Node](../node/README.zh-CN.md)

</div>

**ForkSelf 的跨平台机器执行端（Windows / Linux / Kubernetes Worker + `forkself` CLI）。** 每台机器只需运行一个轻量 Go 二进制，自动发现本机已安装的编码 Agent，并通过其**官方公开 stdio 协议**（ACP v1、Codex App Server、Pi RPC）驱动会话。绝不抓屏、绝不注入桌面应用、绝不偷读私有数据库；工作区代码与本地登录态留在执行环境中，启用多机号池同步时由自有 Controller 以信封加密方式仅向已授权的受信 Node 下发凭据。

| 模块 | 核心职责 |
| --- | --- |
| **Node** | 设备注册、Harness 子进程托管、持久化 Outbox 结果投递、进程树生命周期管理与 `forkself` CLI |
| [**Controller**](../controller/README.zh-CN.md) | 账号与项目作用域、命令队列、持久化会话历史、数据表与统一存储 |
| [**Dashboard**](../dashboard/README.zh-CN.md) | 设备管理、原生模型/技能目录、拖拽停靠工作台与会话控制 |

## 运行架构

```mermaid
flowchart LR
    UI["Dashboard 工作台"] <-->|"Session API"| C["Controller 控制面"]
    N["Windows / Linux Node<br/>宿主机或 Kubernetes Worker"] -->|"主动心跳与轮询"| C
    C -->|"下发待执行命令"| N
    N -->|"ACK 与事件断点续传"| C
    N <--> D["本地持久化命令状态与 Outbox"]
    N <-->|"ACP v1"| A["ACP Harnesses"]
    N <-->|"Codex App Server"| B["Codex"]
    N <-->|"Pi RPC"| P["Pi"]
```

## 单独运行

每组命令都从仓库根目录的 `node/` 运行。完整部署见[本机启动](../docs/quickstart.zh-CN.md)。

先启动 Controller 并初始化首个管理员账号，在 Dashboard 的 **设备（Devices）** 页面生成一次性设备注册令牌（Enrollment Token）。

新安装请使用 `FORKSELF_*`。只有在新变量未设置时才读取对应的 `AI_BUILDER_*`。显式空值也优先。升级时请**沿用原配置、私有状态路径和存储卷**。Worker 会沿用已有的 `~/.ai-builder/node-state.json`。如果新旧状态文件都存在，请明确设置 `FORKSELF_NODE_STATE`。

Node 已内置存储引擎，设备无需另装数据库。首次读到旧版 v1 或 v2 JSON 状态时，Node 会先校验，在原文件旁保留私有备份，再将原路径切换为二进制数据库。即使文件名仍以 `.json` 结尾也请沿用原路径。状态和备份均含设备凭据，应妥善保管。

已确认送达且可重复执行的检查结果最多缓存 256 条，编码后的结果合计不超过 16 MiB。待发结果和防止重复写入的命令记录独立保留。命令历史仍会增长，请关注磁盘剩余空间。

日常备份请先停止 Node，再复制状态文件及配套目录。旧版程序无法读取新格式。迁移时留下的备份不包含其后的工作记录，已经执行过新命令后直接恢复旧备份可能丢失待发事件或重复执行操作。

Node 在托管会话和脚本里提供 `forkself` 命令。简写 `fs` 排在原有 PATH 之后，同名命令优先。自动化脚本建议使用 `forkself` 全名。还可用 `forkself-node fs`，原 `aib` 与 `forkself-node aib` 仍可用。

Node 默认启用 [Harness 内置插件](../docs/harness-plugins.zh-CN.md)，自动发现设备上的工具。管理员可在「配置 → 插件」查看支持的协议与原生同步能力。还可以在执行设备上用 `forkself-node plugin install` [注册其他可信 ACP 工具](../docs/harness-plugins.zh-CN.md#在设备上安装-acp-插件)，在「设备 → Harness」确认版本。

ForkSelf 启动或恢复托管会话时，会在首次输入中提示模型优先用 `forkself session start` 委派新任务。指定模型或 Harness 只影响执行选择。用户指定其他委派工具或继续已有外部对话时，沿用指定工具。其他程序独立启动的会话保持各自的委派方式。

会话及脚本使用 `FORKSELF_*` 运行时变量，同步提供旧 `AIB_*` 别名。CLI 优先使用新身份，旧会话的令牌和地址不会与新身份混用。新资源链接使用 `forkself://`，脚本进度行使用 `::forkself:progress ` 加 JSON。仍可打开 `aib://` 链接和读取 `::aib:progress` 进度。

平台主技能改为 `$forkself`，下发成功后仅清理未修改且只有 `SKILL.md` 的受管旧技能，保留用户自定义内容。原有 CLI 凭据继续使用 `~/.aib/credentials.json`，新登录使用 `~/.forkself/credentials.json`。若两份文件都存在，请先将不用的那份移至其他安全位置。

### Docker（Worker 镜像）

```sh
docker build --platform linux/amd64 -f Dockerfile.agent-worker \
  --build-arg INSTALL_CLAUDE=0 --build-arg INSTALL_ANTIGRAVITY=0 \
  --build-arg INSTALL_OPENCODE=0 --build-arg INSTALL_COPILOT=0 \
  --build-arg INSTALL_QWEN=0 --build-arg INSTALL_PI=0 \
  -t forkself-node-worker:local .
```

连接到 Controller 示例网络并按提示输入一次性令牌。首次注册后复用两个卷，后续启动移除 `--entrypoint /bin/sh` 和镜像名后的额外参数。

```sh
worker_image=forkself-node-worker:local

docker run --rm -it --name forkself-worker --platform linux/amd64 \
  --network forkself-demo \
  -e FORKSELF_CONTROLLER_URL=http://forkself-controller:24000 \
  -e FORKSELF_WORKER_NAME=docker-worker \
  -v forkself-worker-home:/home/aibworker \
  -v forkself-worker-workspace:/workspace \
  --entrypoint /bin/sh "$worker_image" -ec '
    printf "Device enrollment token: " >&2
    stty -echo
    IFS= read -r FORKSELF_ENROLLMENT_TOKEN
    stty echo
    printf "\n" >&2
    export FORKSELF_ENROLLMENT_TOKEN
    exec /usr/local/bin/forkself-worker-entrypoint.sh
  '
```

### 源码启动（Go 1.26+）

在用户目录下创建 `.forkself/node.json`（省略 `harnesses` 时自动启用内置 7 大预设）：

```json
{
  "controllerUrl": "http://127.0.0.1:24000",
  "name": "dev-workstation",
  "roots": ["/path/to/workspaces"],
  "capacity": 4
}
```

Linux / macOS：

```sh
go build -o forkself-node ./cmd/node
export FORKSELF_NODE_CONFIG="$HOME/.forkself/node.json"
export FORKSELF_NODE_STATE="$HOME/.forkself/node-state.json"
read -rsp "设备注册令牌 " FORKSELF_ENROLLMENT_TOKEN
printf "\n"
export FORKSELF_ENROLLMENT_TOKEN
./forkself-node
```

Windows PowerShell：

```powershell
go build -o forkself-node.exe ./cmd/node
$env:FORKSELF_NODE_CONFIG = "$env:USERPROFILE\.forkself\node.json"
$env:FORKSELF_NODE_STATE = "$env:USERPROFILE\.forkself\node-state.json"
$enrollment = Read-Host '设备注册令牌' -AsSecureString
$env:FORKSELF_ENROLLMENT_TOKEN = [System.Net.NetworkCredential]::new('', $enrollment).Password
.\forkself-node.exe
```

> 首次注册完成后，Node 会将凭据持久化到 `FORKSELF_NODE_STATE`（文件权限限制仅本用户可读），后续启动请移除 `FORKSELF_ENROLLMENT_TOKEN`。

## 支持的原生 Harness 与协议

| Harness | 协议 | 默认启动命令 |
| --- | --- | --- |
| **Codex** | Codex App Server | `codex app-server --listen stdio://` |
| **Antigravity CLI** | ACP v1 | `agy acp` |
| **Claude Code** | ACP v1（经 `claude-agent-acp`） | `claude-agent-acp` |
| **OpenCode** | ACP v1 | `opencode acp` |
| **GitHub Copilot CLI** | ACP v1 | `copilot --acp --stdio` |
| **Qwen Code** | ACP v1 | `qwen --acp` |
| **Pi** | Pi RPC | `pi --mode rpc` |

Antigravity 内置配置（`agy acp`）为进程启动、初始化和新建或恢复会话共预留 90 秒。可在本地 Harness 配置中将 `startupTimeoutSeconds` 设为 1 至 180 秒，覆盖默认启动时限。

## 核心工程亮点

- **断网续传与幂等命令执行**：命令在执行前先持久化落盘，防止重连重复触发 prompt；事件与结果经持久化 Outbox 至少一次投递，网络波动时本地 Agent 子进程继续运行不中断。
- **重启后接续工作**　独立 Node 启动时先补交上次的事件和回执，确认上线后再接新命令。对于已开始且支持原生恢复的会话，Controller 最多发送一次接续提示。模型需要先核对现场，平台不会重放结果未知的命令。参见[在任务执行期间更新 Node](../docs/quickstart.zh-CN.md#在任务执行期间更新-node)。
- **子进程清理**　Windows 使用 `Job Object (KILL_ON_JOB_CLOSE)` 托管子进程。Linux 在正常退出时清理进程组。请配置服务管理器在进程被强制终止时清理残留进程，再重新启动 Node。
- **路径边界与符号链接校验**：所有会话与项目 `scopeCwd` 均解析真实规范路径并校验位于配置的 `roots` 之下，拒绝 UNC 与设备路径。
- **个人资源与 Skills/MCP 安全同步**：参见 [RESOURCE_SYNC.md](RESOURCE_SYNC.md)，支持哈希校验、备份与显式回滚，Skills/MCP 配置同步从不改写本地 CLI 登录凭据（多机号池凭据同步仅在显式启用账号托管时生效）。
- **OTA 自更新与签名诚实性**：`binary` 模式自更新在替换前强制校验体积、SHA-256 与最小环境 `--version` 自检；支持下载前离线 Ed25519 验签（编译期 `ReleasePublicKeyHex` 优先于 `FORKSELF_OTA_PUBLIC_KEY`，`FORKSELF_REQUIRE_SIGNED_OTA=true` 在未配有效公钥时 fail-closed），且心跳 `signedSelfUpdate` 仅在实际配置有效公钥时上报 `true`。
- **子进程最小凭据暴露**：`state.json`（含 `nodeToken`）强制仅本用户可读（Unix `0600` / Windows 受保护 DACL）；Harness、托管脚本、Git 与自检子进程过滤继承的保留变量，不传递 `nodeToken`。Node 按需为会话和脚本注入运行上下文与限定权限的 `FORKSELF_SESSION_TOKEN`（旧名 `AIB_SESSION_TOKEN`），并对诊断日志做密钥脱敏。
- **内置 `forkself` CLI**：同一二进制兼具 `forkself` 命令行入口，支持项目记忆、会话与平台资源操作。

## 开发与验证

每组命令都从仓库根目录的 `node/` 运行。完整部署见[本机启动](../docs/quickstart.zh-CN.md)。

```sh
go test ./...
go vet ./...
```

## 开源协议

本项目基于 **GNU Affero General Public License v3.0 ([AGPL-3.0](LICENSE))** 开源。

如需商业双授权，请联系 **yttydcs@gmail.com**。
