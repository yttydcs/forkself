# 在本机启动 AI Builder

[English](quickstart.md)

在仓库根目录运行以下命令。先用 Docker 和支持 [`up --wait`](https://docs.docker.com/reference/cli/docker/compose/up/) 的 Compose 启动 PostgreSQL 16、Controller 和 Dashboard。接入本机 Node 时再安装 Go 1.26 或更高版本。

## 1. 启动工作台

首次启动前，用 Python 3 创建私有的 `.env`。命令遇到已有文件会停止。在 Windows 上可将 `python3` 换成 `py -3`。请先检查终端中是否已设置同名变量，它们会覆盖 `.env` 中的值。

```sh
python3 -c "import os,secrets; os.umask(0o077); f=open('.env','x'); print('POSTGRES_PASSWORD='+secrets.token_hex(32), 'AI_BUILDER_ADMIN_TOKEN='+secrets.token_hex(32), sep='\n', file=f); f.close()"
```

也可复制 [`.env.example`](../.env.example) 为 `.env`，用密码管理器为两项分别生成 64 位随机十六进制字符串。请私下备份 `.env`，不要提交或随意重新生成。Controller 用管理令牌保护存储的密钥，已有数据库的密码也不会随文件自动更新。

```sh
docker compose config --quiet
docker compose up --build -d --wait
```

打开 [http://127.0.0.1:24002](http://127.0.0.1:24002)。请保持地址中的 `127.0.0.1`，浏览器来源校验会区分它和 `localhost`。

1. 将 `.env` 中 `AI_BUILDER_ADMIN_TOKEN` 等号右侧的值粘贴到「现有管理令牌」。
2. 填写显示名称、邮箱和 15 至 128 个字符的独立登录密码，点击「完成初始化并进入」。以后用邮箱和密码登录。

Dashboard 自带的 Nginx 在同一地址转发 API 和 WebSocket。Controller 也在本机 `24000` 端口接受 Node 连接。数据库不向宿主机发布端口。此配置仅供本机使用，未启用需要 Elasticsearch 的数据表。

## 2. 接入本机 Node

在「设备 → 添加设备 → 接入 Node 机器」选择「接入物理 / 虚拟机」，输入 `local-node`，点击「生成接入令牌」。令牌只可使用一次，15 分钟内有效。以下命令在宿主机运行，提示时粘贴接入令牌。Node 检测到 Codex、Antigravity 或 Pi 时，会尝试将内置的 `ai-builder` 技能写入相应用户目录。

**Linux 或 macOS（Bash）**

```bash
node_dir="$HOME/.ai-builder-local"
mkdir -p -m 700 "$node_dir"
go -C node build -o "$node_dir/ai-builder-node" ./cmd/node
export AI_BUILDER_NODE_CONFIG="$PWD/deploy/node.local.json"
export AI_BUILDER_NODE_STATE="$node_dir/state.json"
(
  read -rsp '一次性接入令牌: ' token
  echo
  AI_BUILDER_ENROLLMENT_TOKEN="$token" "$node_dir/ai-builder-node"
)
```

**Windows（PowerShell 7.1+）**

```powershell
$nodeDir = Join-Path $HOME '.ai-builder-local'
New-Item -ItemType Directory -Path $nodeDir -Force | Out-Null
go -C node build -o "$nodeDir/ai-builder-node.exe" ./cmd/node
$env:AI_BUILDER_NODE_CONFIG = (Resolve-Path './deploy/node.local.json').Path
$env:AI_BUILDER_NODE_STATE = "$nodeDir/state.json"
$env:AI_BUILDER_ENROLLMENT_TOKEN = Read-Host '一次性接入令牌' -MaskInput
try {
    & "$nodeDir/ai-builder-node.exe"
} finally {
    Remove-Item Env:AI_BUILDER_ENROLLMENT_TOKEN
}
```

保持进程运行，在「设备」中确认 `local-node` 在线。[示例配置](../deploy/node.local.json) 使用新建的 `~/.ai-builder-local/state.json.data/workspaces` 作为工作区。要使用现有项目，可在仓库外复制一份配置，为 `roots` 填入允许访问的现有目录绝对路径数组，再将 `AI_BUILDER_NODE_CONFIG` 指向该副本。请将包含机器凭据的状态文件留在这些目录之外。

发起对话前，在 Node 所在系统用同一用户安装并登录至少一个支持的 Agent（例如 Codex）。Node 会检测可执行文件。设备在线仅表示与 Controller 连通。

## 停止、重启和排查

- 按 Ctrl+C 停止 Node。重启时复用原配置和状态路径，直接运行已编译的程序，无需再次设置接入令牌。
- 在仓库根目录执行 `docker compose down` 停止服务并保留卷。执行 `docker compose up -d --wait` 恢复服务。
- 如果启动失败，检查 `docker compose ps -a` 和 `docker compose logs --tail=80`。浏览器打开 [登录状态接口](http://127.0.0.1:24002/api/v1/auth/status) 应返回 JSON，空库中 `setupRequired` 为 `true`。若无法访问，再检查 [Controller 健康接口](http://127.0.0.1:24000/healthz)。
