# Harness 插件

设备上装好工具后，Node 默认会查找可执行文件。使用者在会话中选择设备和工具即可。站点管理员可以打开「配置 → 插件」，搜索 Harness 名称、命令或协议，查看当前版本支持的工具。

这里显示平台内置的适配能力。设备是否安装、是否能登录、有哪些模型分别以 Node 的发现结果、原生工具的登录状态和实际握手结果为准。插件目录不会收录本地路径、自定义参数或账号信息。

| 工具 | 默认命令 | 协议 | 原生目录同步 |
| --- | --- | --- | --- |
| Codex | `codex app-server --listen stdio://` | Codex App Server | Skill、HTTP MCP |
| Antigravity CLI | `agy acp` | ACP | Skill、HTTP MCP |
| Claude ACP | `claude-agent-acp` | ACP | Skill |
| OpenCode | `opencode acp` | ACP | Skill |
| Copilot CLI | `copilot --acp --stdio` | ACP | Skill |
| Qwen Code | `qwen --acp` | ACP | Skill |
| Pi | `pi --mode rpc` | Pi RPC | Skill、HTTP MCP |

原生目录同步指将资源写入工具自己的配置目录。会话仍可按现有授权使用平台提供的云端 Skill。支持同一协议的两个工具可以使用不同的模型、登录方式和配置格式。

## 从发现到运行

1. [注册表](../node/internal/platform/harness_plugins.go)提供内置工具的启动参数、发现规则和可选的原生集成。用户手动配置的同 ID 项优先。`disableAutoDiscovery: true` 只使用显式配置，并关闭安装目录的补充查找。
2. Node 先检查指定路径或 PATH，再检查有限的安装目录。插件可以提供额外查找方式，例如 Windows 上的 Codex 应用包、Antigravity 本地目录。发现阶段不启动模型进程。只安装 Claude CLI 时，设备会提示缺少 ACP 适配器。
3. [协议驱动](../node/internal/platform/harness_protocol.go)负责创建适配器、查询原生信息、绑定事件和校验恢复条件。默认能力用于启动前的发现。已有会话的项目和工作目录限制继续生效，Pi 预览与恢复仍需要本机的会话绑定。
4. [原生资源定义](../node/internal/platform/harness_resources.go)指定可写目录、配置格式和校验器。用户发起的原生同步要求协议与可执行文件名匹配。模型目录和账号的识别规则各自保留，显示名不能单独授予 Skill 或 MCP 写入能力。

以 Codex 为例，[插件定义](../node/internal/platform/harness_plugins.go)和 [App Server 适配器](../node/internal/platform/codex.go)用 Go 编写，随 `forkself-node` 发布。Node 在工作目录里运行本机的 `codex app-server --listen stdio://`，通过标准输入输出交换 [JSON-RPC 消息](https://developers.openai.com/codex/app-server/)。适配器发起 `initialize` 握手，通过 `thread/start` 或 `thread/resume` 取得原生线程，再用 `turn/start` 提交消息。插件目录只描述这些能力，不包含 Codex 本体。

## 交接、分支与编辑消息

**交接**适合更换工具或执行设备。选定一条回复交接时，工作台会把可查阅的记录固定到这条回复。从会话顶部发起交接时，截止点为创建新会话时的最新记录。填写交接说明即可，原会话可以离线。支持平台 CLI 的设备会在首次收到用户消息时，给新会话附上按需查询指引。模型可用 `forkself session read <原会话 ID> --view result` 查阅最近一轮，或用 `--view turns --from 1 --to 3` 分段查看。事件序号和轮次编号分开计算。

**分支**适合让同一个工具尝试另一种方案。工作台会保留原会话，复用分叉点之前的记录，在分支上方只读展示。两边共用当前目录，分叉不回退文件。需要隔离文件时可另建工作区并交接。原生分叉要求原设备上的会话绑定仍有效，暂不支持弹性集群和会话临时工作树。

| 适配器 | 从当前进度分支 | 从历史回复分支 |
| --- | --- | --- |
| Codex App Server | `thread/fork` | 使用已结束轮次的 `lastTurnId`，核对新线程的来源和最后一轮 |
| Pi RPC | `clone` | 用 `get_entries` 核对活动路径，在下一条用户消息之前 `fork`。当前末尾使用 `clone` |
| ACP | 握手声明 `fork` 时调用 `session/fork` | 当前适配器不提供历史位置选择 |

**编辑并重新发送**保留原消息和原回答。点击自己消息旁的铅笔，检查内容、附件和引用。能定位到上一轮时，按钮显示「发送到新分支」。第一条消息或缺少原生定位信息的旧记录会显示「发送到新会话」，从空白上下文开始。分叉请求失败时，平台不会改成空白会话再次发送。

升级 Controller 和 Node 后，打开或恢复原生会话会重新协商分支能力。旧版分支的来源记录仅供查看，无法追溯补入原生上下文。各工具的实际支持情况取决于设备上的版本和原生记录是否仍可访问。

## Skill 目录

内置 `forkself` Skill 首次安装和更新沿用内置 ID。Codex、Pi 的同 ID 自定义启动脚本可以由专用协议识别。多个工具共用 ACP，自动写入还需要识别到对应命令。使用其他名称的 ACP 包装器时，可以照常发起会话，Node 会跳过该目录的自动安装。

| 工具 | 默认个人 Skill 目录 | 配置目录覆盖 |
| --- | --- | --- |
| Codex | `~/.agents/skills` | 沿用用户主目录 |
| Antigravity | `~/.gemini/config/skills` | 沿用用户主目录 |
| [Claude](https://code.claude.com/docs/en/skills) | `~/.claude/skills` | `CLAUDE_CONFIG_DIR` |
| [OpenCode](https://opencode.ai/docs/skills/) | `~/.config/opencode/skills` | 优先 `OPENCODE_CONFIG_DIR`，其次为 `$XDG_CONFIG_HOME/opencode` |
| [Copilot](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference) | `~/.copilot/skills` | `COPILOT_HOME` |
| [Qwen](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/settings/) | `~/.qwen/skills` | `QWEN_HOME` |
| Pi | `~/.pi/agent/skills` | `PI_CODING_AGENT_DIR` |

配置目录下的 `skills` 子目录用于同步。原生目录可被同一设备用户下的其他会话读取，部分工具还会扫描其他工具的兼容目录。只给当前任务使用的 Skill，建议在对话里通过 `$名称` 显式调用。手动同步和自动同步沿用现有的预览、修改检测与回滚机制。

## 只为一条 ACP 会话连接 HTTP MCP

1. 在个人配置库中保存单个 HTTP MCP 服务的 JSON。示例为 `{"name":"docs","transport":"http","url":"https://example.org/mcp","bearerToken":"{{secret.docs}}"}`。请换成实际服务地址和已配置的密钥变量，无需认证时省略 `bearerToken`。不接受 `bearerTokenEnvVar` 或任意启动命令。
2. 在本人设备上新建 ACP 对话，打开输入框中的模型菜单或运行设置，选择「HTTP MCP」。默认不选，最多 8 个，服务名忽略大小写后必须唯一。集群和共享设备暂不开放。更新后要等 Node 和 Controller 协商能力并上报心跳，才会出现入口。
3. Node 在 [ACP 创建或加载会话](https://agentclientprotocol.com/protocol/v1/session-setup)时检查工具是否声明 HTTP MCP。显式选择后如果对方不支持，启动会提示错误。原生目录同步和会话注入相互独立，避免把同名服务以两种方式重复提供给同一工具。

会话私有元数据只保存资源 ID。每次启动和恢复时，Node 用当前待执行命令单独获取最新配置。资源被删除或权限失效会阻止恢复。ForkSelf 不把认证内容写入启动命令、提示词或工具的用户配置文件。**所选的本机 Harness 会收到服务地址和认证信息**，请只连接可信工具，注意第三方程序自身的日志和会话参与者可以调用的能力。

## 在设备上安装 ACP 插件

设备所有者可用本地命令注册支持 [ACP v1](https://agentclientprotocol.com/protocol/v1/initialization) 的程序。Node 通过标准输入输出与独立进程交换消息。插件使用运行 Node 的系统账号，能访问该账号可用的文件、环境变量和网络。**只安装已核对来源、可执行文件和参数的工具。** 个人预览插件的 ZIP、会话 CLI 和 Controller 都没有安装设备插件的入口。

先用 [ACP 注册表](https://agentclientprotocol.com/get-started/registry) 查找工具及其维护者，按官方方式在执行设备上安装并完成本地登录。以 [Mistral Vibe](https://docs.mistral.ai/vibe/code/use-vibe-in-other-ides) 为例，确保 Node 的运行账号能找到 `vibe-acp`，新建 UTF-8 文件 `vibe.json`。

```json
{
  "schemaVersion": 1,
  "id": "vibe",
  "name": "Mistral Vibe",
  "version": "1.0.0",
  "protocol": "acp",
  "command": "vibe-acp",
  "startupTimeoutSeconds": 60,
  "skillDir": "~/.vibe/skills"
}
```

在执行设备上使用该 Node 的 `FORKSELF_NODE_CONFIG` 和绝对路径 `FORKSELF_NODE_STATE`，以同一系统账号运行命令。

```sh
forkself-node plugin check vibe.json
forkself-node plugin install vibe.json
forkself-node plugin list
```

1. `check` 只校验清单和随附文件，不执行程序。使用 `command` 时，Node 通过独立的设备发现流程判断本机能否找到命令。该字段可写成可执行文件名或本机绝对路径。参数用 `args` 字符串数组传递，如 `"command": "gemini", "args": ["--acp"]`。清单不存放登录凭据，不自动下载依赖。使用包管理器作为命令时，包管理器本身可能联网安装，建议预先安装并锁定版本。
2. `install` 将清单写入设备的私有索引。新版 Node 每 5 秒检查一次变更，每分钟复查命令是否可用。Controller 支持设备插件后，后续心跳会把名称、可用状态和插件版本显示在「设备 → Harness」。已能找到命令的工具仍需用一次实际会话验证登录和模型权限。
3. 更新时保留 `id`，修改清单的 `version`，再次运行 `install`。版本号由插件作者维护，独立于上游程序的自报版本。`forkself-node plugin rollback vibe` 可切回上一个清单版本，`forkself-node plugin remove vibe` 可移除注册。正在运行的进程保持原版本。通过 `command` 引用的本地软件由设备自行管理，回滚清单不会降级该软件。

如果需要自行编写桥接器，可用任意语言实现 ACP v1 的 stdio 服务，编译为独立可执行文件。将清单中的 `command` 换成 `"adapter": "my-bridge.exe"`，可执行文件与清单放在同一目录。随包模式只复制单个文件，上限 128 MiB，Windows 仅接受 `.exe`。Node 按内容散列分开保存各版本，启动前校验文件。散列用于检测文件变更，来源仍需由安装者核对。为保留运行中会话和回滚能力，移除注册不会自动删除已复制的文件或已同步的 Skill。

### 能力边界

- 设备的内置、手动和外部工具总数最多 64 个，外部插件索引含上一个版本最多 64 KiB。外部 ID 长度上限 48，首字符为小写字母，后续允许小写字母、数字、下划线和连字符。内置 ID 保留。冲突的清单会被拒绝。
- 未指定 `skillDir` 时不写入原生 Skill。支持 `~/.<id>/skills` 或 `~/.config/<id>/skills`，例如 Vibe 的[个人 Skill 目录](https://docs.mistral.ai/vibe/code/cli/skills)。仅在自动同步规则中明确指定设备和插件时才会同步。可以手动预览、同步单文件或完整包并回滚。外部插件不自动获得同名内置工具的账号、账号池或原生 MCP 文件写入能力。
- 模型和命令通过协议探测。部分工具只提供斜杠命令，使用默认模型即可。只含命令的结果限定在当前探测范围。首次强制刷新会短暂等待异步命令通知，普通会话启动不等待。
- 某些工具只能在原进程中恢复历史。通过真实进程重启验证后，如有此限制，设置 `"disableResume": true`，防止 Node 把它当作可休眠恢复的工具。该选项只收紧能力。未声明支持恢复的工具始终不可恢复。

## 让插件支持账号迁移

账号迁移是可选能力，独立于 ACP 握手。七个内置工具各自注册[账号适配逻辑](../node/internal/platform/account_plugin.go)，负责原生路径、凭据格式、可迁移性、导入和清理策略。平台负责授权、加密托管、传输、写入前备份和回读校验。原生工具仍负责首次登录及续期。设备绑定、不可导出的钥匙串条目等限制仍然有效。

### 在两台设备上同步

假设某个 ACP 工具把全部可迁移凭据单独保存在 `~/.example/auth.json`。插件作者可以在清单里声明该文件，使用内置的 JSON 读写方式。

```json
{
  "schemaVersion": 1,
  "id": "example",
  "version": "1.0",
  "name": "Example",
  "protocol": "acp",
  "command": "example-acp",
  "account": { "mode": "json", "file": "~/.example/auth.json" }
}
```

1. 在两台设备上分别检查清单。确认来源和路径可信后，使用本机 Node 的运行账号安装。带有 `account` 的清单每次安装及回滚到该版本都要显式授权。没有声明这项能力的插件照常安装。

   ```sh
   forkself-node plugin check example.json
   forkself-node plugin install example.json --allow-account
   forkself-node plugin list
   ```

2. 在来源设备完成该工具的原生登录，等设备上报新能力。在工作台的「机器账号」中检测该工具，选择「拉取到云端」。浏览器只显示账号状态和标识。
3. 从云端账号选择下发目标。只有本人名下、已上报相同账号标识且工具可用的设备可选。目前外部账号只支持用户显式操作，不参与账号池轮换、Case 自动切换或集群自动分配。
4. 下发后 Node 重新读取文件并核对凭据内容。核验失败会尝试恢复原文件。可从工作台回滚到备份，或清理设备上的插件凭据并保留云端账号。现有会话可能缓存旧登录信息，必要时重新打开会话。

**授权前请核对文件内容。** 允许的文件名为 `auth.json` 或 `credentials.json`，目录限 `~/.<id>/` 或 `~/.config/<id>/`，内置和保留目录不可用。JSON 模式按非空对象整文件拉取、替换和清除，禁止将混合了个人偏好或其他密钥的文件直接声明为此模式。文件和云端凭据包各自受 128 KiB 限制。卸载不会清除本地凭据。新版本获准访问同一路径后也能读取其中已有的凭据。

标识包含插件 ID、账号模式、文件位置、启动命令、参数和随包程序摘要。仅改展示名称或版本号可沿用原绑定。变更上述关键字段后需要重新确认并拉取，跨系统的不同构建也会得到不同标识。直接引用的 `command` 只匹配命令配置，设备所有者需自行确认实际安装的程序。旧版 Controller 未协商账号能力时，外部插件仍可用于普通会话。

### 需要转换凭据格式时

随包程序可以设置 `"adapter": "example.exe"`、`"account": {"mode":"adapter","file":"~/.example/auth.json"}` 并移除 `command`。Node 校验程序摘要后，单独执行一次 `example.exe --forkself-account-v1`。输入和输出各为一个 UTF-8 JSON 对象，使用标准输入输出，最长 10 秒。每次只传当前操作的本地文件和指定的云端凭据，不传平台令牌、会话启动参数或其他账号。**进程使用本机系统账号运行，仍须信任其代码。**

| 操作 | 请求中除 `version: 1`、`action` 外的字段 | 成功响应示例 |
| --- | --- | --- |
| `export` | `local` 为原生文件内容 | `{"version":1,"account":{"key":"example"}}` 或 `{"version":1,"absent":true}` |
| `import` | `account` 为待下发对象，原文件存在时附加 `local` | `{"version":1,"local":{"key":"example","theme":"dark"}}` |
| `clear` | `local` 为原生文件内容 | `{"version":1,"remove":true}` 或保留非凭据设置的 `{"version":1,"local":{"theme":"dark"}}` |

适配器只返回转换后的对象，由 Node 写入声明的文件。导入后再次导出的对象须与云端一致。保留其他设置的清理操作完成后，导出必须返回 `absent`。失败时以非零状态退出，避免把凭据写进日志。可参考[临时适配器和往返测试](../node/internal/platform/account_plugin_process_test.go)。

## 为 Node 增加内置 ACP 工具

需要开箱即用的发现规则或专用原生集成时，可以把适配器随 Node 编译和发布。

如果工具遵循现有 ACP，先在 `builtinHarnessPlugins` 末尾追加一项。以下为示例，具体参数以工具的启动约定为准。

```go
{
    preset: HarnessConfig{
        ID: "example", Name: "Example", Protocol: "acp",
        Command: "example", Args: []string{"acp"},
    },
},
```

这样即可复用 PATH 发现、ACP 通信和模型协商。原生账号、配置写入、历史归档分别按需接入，默认留空。若要支持新协议，请实现相应的协议驱动并验证历史归属、权限请求和中断行为。

在主仓根目录运行以下命令，更新并校验工作台和 Controller 随源码分发的目录。

```sh
go -C node generate ./internal/platform
go -C node test ./...
go -C controller test ./internal/control/fleet
npm --prefix dashboard run test:run -- system-plugins-panel system-settings-panel
```

[生成器](../node/internal/cmd/harnesscatalog/main.go)从 Node 读取内置插件定义。编译工作台和 Controller 时不需要另外安装或运行 Node。集群在 Worker 连接前只声明默认镜像中计划提供的工具。增加镜像预装工具时，同时检查 [Worker 构建配置](../node/Dockerfile.agent-worker)和生成器中的镜像清单，保留原有的调度顺序。
