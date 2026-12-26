# 在本机启动 ForkSelf

[English](quickstart.md)

在仓库根目录运行以下命令。先用 Docker 和支持 [`up --wait`](https://docs.docker.com/reference/cli/docker/compose/up/) 的 Compose 启动 PostgreSQL 16、Controller 和 Dashboard。接入本机 Node 时再安装 Go 1.26 或更高版本。

已有部署请先看[已有安装](#已有安装)。Controller 已随附[官方技能](#官方技能)。

## 1. 启动工作台

首次启动前，用 Python 3 创建私有的 `.env`。命令遇到已有文件会停止。在 Windows 上可将 `python3` 换成 `py -3`。请先检查终端中是否已设置同名变量，它们会覆盖 `.env` 中的值。

```sh
python3 -c "import os,secrets; os.umask(0o077); f=open('.env','x'); print('POSTGRES_PASSWORD='+secrets.token_hex(32), 'FORKSELF_ADMIN_TOKEN='+secrets.token_hex(32), sep='\n', file=f); f.close()"
```

也可复制 [`.env.example`](../.env.example) 为 `.env`，用密码管理器为两项分别生成 64 位随机十六进制字符串。请私下备份 `.env`，不要提交或随意重新生成。Controller 用管理令牌保护存储的密钥，已有数据库的密码也不会随文件自动更新。

```sh
docker compose config --quiet
docker compose up --build -d --wait
```

打开 [http://127.0.0.1:24002](http://127.0.0.1:24002)。请保持地址中的 `127.0.0.1`，浏览器来源校验会区分它和 `localhost`。

1. 将 `.env` 中 `FORKSELF_ADMIN_TOKEN` 等号右侧的值粘贴到「现有管理令牌」。
2. 填写显示名称、邮箱和 15 至 128 个字符的独立登录密码，点击「完成初始化并进入」。以后用邮箱和密码登录。

Dashboard 自带的 Nginx 在同一地址转发 API 和 WebSocket。Controller 也在本机 `24000` 端口接受 Node 连接。数据库不向宿主机发布端口。此配置仅供本机使用，未启用需要 Elasticsearch 的数据表。

## 2. 接入本机 Node

在「设备 → 添加设备 → 接入 Node 机器」选择「接入物理 / 虚拟机」，输入 `local-node`，点击「生成接入令牌」。令牌只可使用一次，15 分钟内有效。以下命令在宿主机运行，提示时粘贴接入令牌。Node 检测到 Codex、Antigravity 或 Pi 时，会尝试将内置的 `$forkself` 技能写入相应用户目录。

**Linux 或 macOS（Bash）**

```bash
node_dir="$HOME/.forkself"
mkdir -p -m 700 "$node_dir"
go -C node build -o "$node_dir/forkself-node" ./cmd/node
export FORKSELF_NODE_CONFIG="$PWD/deploy/node.local.json"
export FORKSELF_NODE_STATE="$node_dir/node-state.json"
(
  read -rsp '一次性接入令牌: ' token
  echo
  FORKSELF_ENROLLMENT_TOKEN="$token" "$node_dir/forkself-node"
)
```

**Windows（PowerShell 7.1+）**

```powershell
$nodeDir = Join-Path $HOME '.forkself'
New-Item -ItemType Directory -Path $nodeDir -Force | Out-Null
go -C node build -o "$nodeDir/forkself-node.exe" ./cmd/node
$env:FORKSELF_NODE_CONFIG = (Resolve-Path './deploy/node.local.json').Path
$env:FORKSELF_NODE_STATE = "$nodeDir/node-state.json"
$env:FORKSELF_ENROLLMENT_TOKEN = Read-Host '一次性接入令牌' -MaskInput
try {
    & "$nodeDir/forkself-node.exe"
} finally {
    Remove-Item Env:FORKSELF_ENROLLMENT_TOKEN
}
```

保持进程运行，在「设备」中确认 `local-node` 在线。[示例配置](../deploy/node.local.json) 使用新建的 `~/.forkself/node-state.json.data/workspaces` 作为工作区。要使用现有项目，可在仓库外复制一份配置，为 `roots` 填入允许访问的现有目录绝对路径数组，再将 `FORKSELF_NODE_CONFIG` 指向该副本。请将包含机器凭据的状态文件留在这些目录之外。

发起对话前，在 Node 所在系统用同一用户安装并登录至少一个支持的 Agent（例如 Codex）。Node 会检测可执行文件。设备在线仅表示与 Controller 连通。

## 官方技能

默认提供 `$case-drive`、`$kb-curator`、`$team-management`、`$continuous-work`、`$large-scale` 和 `$runtime-guardian`，可以按账号逐项关闭。项目技能按需加载。[协作与持续维护](collaboration.zh-CN.md)介绍了如何分派、复查、配置长期角色和停止定时任务。

默认使用随附版本时，Controller 每次启动都会检查已安装的官方技能。开启「随平台更新」且未自定义的技能会自动更新。停用的技能仍保持停用。你可以在「配置 → 云端 Skill 库」单独关闭自动更新。

平台会保留同名个人技能。个人副本的调用指令、名称、描述和完整文件包与当前官方版本一致时，可在详情中点击「跟随官方版本」。确认后保留原 ID，转为可停用的受保护官方技能。后续编辑会暂停自动更新。

留空使用随附版本。设置 `FORKSELF_OFFICIAL_SKILLS_REPO=off` 可停止自动安装。若要定期从 GitHub 检查更新，在 `.env` 中加入以下配置并重新运行启动命令。

```dotenv
FORKSELF_OFFICIAL_SKILLS_REPO=https://github.com/yttydcs/forkself-skills
```

Node 在受支持的编程会话中提供 `forkself` 命令。你可以让会话运行 `forkself status` 确认项目身份。普通终端里可用 `forkself-node forkself --help` 查看命令。访问项目还需要有效身份。

如需让另一台机器上的会话协作、批量对比目录或按需传输文件，请参阅[跨机器派发与文件交付](cross-machine.zh-CN.md)。

## 已有安装

1. 保留原来的管理令牌、数据库、存储卷和 Compose 项目名。先备份再升级。命令 `aib` 仍然可用。将提示词里的 `$ai-builder` 改为 `$forkself`。Node 只清理能够确认由它安装且未被修改的旧技能。请单独核对自定义过的技能。
2. 先停止 Node，备份配置、状态文件和数据目录（默认在状态文件路径后加 `.data`）。升级后沿用原路径，包括旧的 `~/.ai-builder-local/state.json`，无需重新接入。Node 初次读取旧 JSON 时会保留私有备份，再将同一路径转换为内置的 bbolt 数据库。设备无需另装软件。更新服务启动命令时，请使用实际下载的可执行文件路径。
3. 可选：将 `AI_BUILDER_*` 改为 `FORKSELF_*`。新键优先，即使显式留空也不会回退。以下命令依次预览、另存并验证配置。

```sh
python3 deploy/migrate_env.py .env
python3 deploy/migrate_env.py .env --output .env.forkself
docker compose --env-file .env.forkself config --quiet
```

工具只更改单行赋值的键名，不打印配置值，也不会覆盖已有文件。遇到键名冲突、跨行值或旧变量引用时会提示手动处理。核对路径和技能仓地址后，启动时继续指定 `--env-file .env.forkself`。请妥善保管配置和备份，其中包含凭据。

旧版 Node 无法直接读取新格式。回退前先停机，保留当前数据，核对迁移后执行的命令和待发事件，再恢复与旧程序匹配的配置、状态和数据目录。直接覆盖可能遗失事件或导致操作重复执行。

## 在任务执行期间更新 Node

先更新 Controller 和工作台，再在设备空闲时更新旧版 Node。独立 Node 需要由服务管理器在正常退出和异常退出后重新拉起。若在终端直接运行，退出后请用原配置和状态路径重新启动。

「系统设置」中的「等待任务结束后再升级」控制计划更新。关闭后，支持原生历史恢复的会话可以在工作中更新。正在执行的脚本、待审批操作和无法确认已开始的任务会推迟普通更新。切换期间，发到运行中会话的新消息会排队。

Node 退出时会结束所管理的 Harness。更新或意外重启后，平台对已确认开始的普通会话尝试接续一次。它会打开原生会话，提示模型先核对已有结果，再继续未完成的工作。旧命令和审批不会自动重放。用户主动停止、已经完成或再次中断的工作不会自动接续。仅网络重连不会触发接续。集群工作节点仍沿用原有的归档与恢复流程。

新版在读取配置或初始化本地状态时失败，可在版本和文件校验通过后恢复旧程序。若程序本身无法启动，请检查服务日志和备份，按上面的回退步骤核对状态格式。

## 停止、重启和排查

- 按 Ctrl+C 停止 Node。重启时复用原配置和状态路径，直接运行已编译的程序，无需再次设置接入令牌。
- 在仓库根目录执行 `docker compose down` 停止服务并保留卷。执行 `docker compose up -d --wait` 恢复服务。
- 如果启动失败，检查 `docker compose ps -a` 和 `docker compose logs --tail=80`。浏览器打开 [登录状态接口](http://127.0.0.1:24002/api/v1/auth/status) 应返回 JSON，空库中 `setupRequired` 为 `true`。若无法访问，再检查 [Controller 健康接口](http://127.0.0.1:24000/healthz)。
