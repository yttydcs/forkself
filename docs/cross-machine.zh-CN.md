# 跨机器派发与文件交付

[English](cross-machine.md) · [启动指南](quickstart.zh-CN.md)

在已连接 ForkSelf 的项目会话里执行下列命令。示例中的机器、会话、工作区和交付 ID 要换成实际值。

升级时先更新 Controller 和工作台，再更新参与的 Node 和集群镜像。自动建目录、显式检出及文件比对与传输需要 Node 上报 `workspaceExchange`。老版本仍可在手工绑定的目录启动普通会话。集群中只有老版本节点时，自动副本请求会等待支持该能力的工作节点上线。

## 选择执行环境

```sh
forkself workspace info --format json
forkself session targets --inspect codex --format json
forkself session start --machine machine_linux --harness codex --prompt "检查 Linux 测试环境，先回报可用工具。"
```

会话默认继承当前项目的逻辑工作区（`logicalWorkspaceId`）。每个物理副本有自己的 `workspaceId`、机器和目录。相同逻辑工作区的文件内容可能不同。已有副本会保留本地改动。

- `session targets` 列出机器、可用工具、容量和工作区。出现 `canCreate` 表示派发时可按需准备空目录。查看列表不会创建目录。派发和文件命令的 `--machine` 接受机器 ID 或唯一名称，重名时请用 ID。
- 若项目只有拥有者一名成员，且目标是其本人管理、具备工作区能力的机器，首次派发可在允许的根目录下自动登记项目位置和副本。共享项目要先绑定目标机器的工作目录。
- 有多个候选目录时，用 `session start --workspace ws_...` 选定物理副本。也可以同时指定 `--machine` 与 `--workspace lws_...` 选择逻辑工作区。
- 发起会话默认订阅子会话事件。若响应中有 `queued: true`，按提示结束当前轮次释放并发名额。

**首次派发不会自动克隆 Git 仓库或复制文件。** 可以让远端会话直接检查环境、获取项目代码，或只接收本次任务需要的文件。

## 集群休眠与文件恢复

- **共享持久卷（PVC）**。会话归档只保存原生历史和恢复信息。新容器挂载同一卷后直接使用当前文件。即使读取旧版完整归档，也会跳过其中的工作区文件。工作区的普通文件不占用每个会话的 16 MiB 文件额度。请为持久卷单独安排备份。
- **平台归档（临时目录）**。容器退出会失去本地文件，平台继续打包工作区。归档包含的普通工作区文件合计上限为 16 MiB，按压缩前的大小计算。恢复时只会使用带工作区的归档重建目录。
- 仅保存原生历史的归档压缩后最多 64 MiB，包含工作区的归档压缩后最多 32 MiB。两种模式解压后均合计最多 64 MiB。扣除元数据和其他文件后，剩余解压空间都可用于单个原生历史文件。历史过大仍可能阻止休眠。遇到归档失败时，请先保留原容器，确认原生历史和工作区都有可用备份。

升级前请备份数据库并保留原容器。新策略在会话下次打开时生效，已经打开的会话继续使用原策略。需要更换持久卷时，先迁移数据并检查绑定。若原集群仍有关联工作区或仅含会话历史的归档，请新建集群绑定目标卷，避免把原会话接到空目录。

## 按需检出代码

在目标会话的空主工作目录运行 `forkself workspace checkout`，按项目配置的仓库清单及默认分支初始化。未配置仓库清单、目录非空、已有 Git 工作区或隔离的会话 worktree 均不能用这条命令覆盖。原有手动绑定和托管检出的配置继续生效。

要复查某个提交，请先明确仓库、分支和提交 ID，再由目标会话用 Git 获取并核对版本。检出项目默认分支不会带上另一个副本的未提交改动。需要本机分支工作区时可用 `forkself workspace fork --name "独立验证"`。

## 批量比对

```sh
forkself files list assets --machine machine_linux
forkself files diff assets --machine machine_linux
forkself files diff assets --machine machine_linux --details --changed-only --format json
```

路径相对当前会话的工作区根目录，可指定一个文件或递归目录。`.` 代表整个工作区。比较已有副本需要两台 Node 的存储中继在线。用 `--workspace ws_...` 可明确指定目标副本。比对时，各端在本地计算 SHA-256，只交换清单。文件时间不参与新旧判断。

| 状态 | 含义 |
| --- | --- |
| `equal` | 内容一致 |
| `localOnly` / `remoteOnly` | 只有一侧存在，双方还没有共同基线 |
| `localChanged` / `remoteChanged` | 与上次传输确认的共同哈希相比，仅一侧有改动 |
| `conflict` | 双方都改过，或有基线后其中一侧的文件消失 |
| `unknown` | 内容不同且没有共同基线，无法判断新旧 |

例如，美术在 Windows 发布了「角色素材 v3」，Linux 上的测试会话想确认手里是不是这一版，可以用发布回执中的 ID 执行 `forkself files diff assets --against delivery_123 --details`。核对清单是否包含预期文件，再查看 `summary.equal`、`summary.total` 和 `excluded`。两台机器内容相同也可能都还停留在 v2。对比结果为空、存在排除项或缺少共同基线时，不能据此断言已经是最新版。

`local` 总是指运行命令的一侧。`--details` 展示各路径的状态和哈希。`--changed-only` 从明细中省略相同文件。列表和比对支持 `--offset`、`--limit`，每页默认 500 条，上限 1,000。单侧每次扫描最多 8,000 个文件，清单上限 1.5 MiB。超限时分目录处理。链接、私有元数据和部分敏感路径会被排除，查看 `excluded` 并在传输前检查清单，尤其是包含凭据的目录。

## 显式传输

```sh
forkself files push assets --machine machine_linux --changed-only
forkself files pull reports --machine machine_linux --details
```

`push` 从当前副本写向对端，`pull` 从对端写到当前副本。目录传输保留相对路径，只复制安全的改动，不删除目标端独有的文件。传输会为已确认一致的文件建立或更新基线。只读比对不会推进基线。

若目标也有改动、缺少可用基线或存在冲突，命令会报告跳过的文件并返回非零退出码。已经成功的文件会保留。再次比对并人工或由负责人决定后，可对单个已存在的文件指定预期的**目标端**旧哈希，目标再次发生变化时会拒绝覆盖。

```sh
forkself files diff assets/icon.png --machine machine_linux --details
forkself files push assets/icon.png --machine machine_linux --expect-sha256 "$REMOTE_SHA256"
```

## 把文件交给当前对话的用户

用户需要拿到文件时，请逐个执行交付命令并确认成功。用户可以在聊天记录和「产出物」中找到附件，换设备后也能打开。如果缺少附件，用同一命令补交相应文件。

```sh
forkself file deliver charts/timing.png
forkself file deliver results.md --name "测试报告.md"
forkself file deliver bundle.zip
```

本轮成功结束后，Node 还会尝试自动交付最终回复中用 Markdown 明确链接的文件，例如 `[报告](results.md)` 或 `![图表](charts/timing.png)`。纯文本路径、代码示例、引用块和之前的消息都不会触发交付。优先使用相对路径，避免在回复中暴露私人目录。绝对路径和 `file:///` 链接也受以下限制。

- 仅处理会话工作目录下本轮新建或更新的普通文件。Antigravity 还可使用当前原生会话的输出目录。隐藏文件、敏感路径、符号链接和含 `..` 的路径会被排除。
- 支持 PNG、JPEG、WebP、GIF、PDF、ZIP、DOCX、XLSX、PPTX，以及 UTF-8 编码的 MD、TXT、CSV、TSV。每轮最多检查 16 个不同路径，文件合计不超过 64 MiB。最终回复超过 256 KiB 时跳过自动交付。

在工作台点开可预览的附件，文件会显示在对话右侧。切换同一会话的附件时，当前标签页会复用已有的预览面板。窄屏一次显示一个面板，关闭预览即可回到对话。

图片可切换原始尺寸，1 MiB 以内的 UTF-8 文本可查看原文。较短的 Markdown 报告还可切换到排版预览。预览只显示文内链接和图片的文字说明，不会访问引用的地址。ZIP 可查看前 100 项的文件名和大小，预览时不会解压。所有文件都可以下载。单个文件默认上限为 16 MiB，实际大小受平台配置和账户配额限制。

项目会话将文件保存为项目资产，项目成员可以按资产权限访问。个人会话保存为个人资产。会话分享的查看者可访问分享范围内的附件，静态快照不包含之后交付的文件。添加链接或交付文件前，请确认读者范围并移除敏感信息。

## 发送临时材料或发布项目资产

```sh
forkself files send reports --to session_reviewer --name "Linux 测试报告"
forkself files publish assets --name "角色素材 v3"
```

`send` 将文件交给同一用户、同一项目中的另一个会话，保留 7 天并投递会话通知。`publish` 将文件保存为项目资产。每批最多 256 个常规文件、合计 64 MiB，还受账户配额和项目资产大小限制。下列命令由接收方使用交付 ID 执行。

```sh
forkself files inbox --format json
forkself files list --against delivery_123
forkself files diff reports --against delivery_123 --details
forkself files pull reports --against delivery_123
```

收到通知不会写入目录。接收方主动拉取后才会落盘。交付清单保留原路径，与历史交付比对不会改变两台在线机器之间的基线。原有 `forkself file` 命令继续用于管理单个资产和存储卷。
