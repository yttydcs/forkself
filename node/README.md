<div align="center">

# ForkSelf Node

**English** · [简体中文](README.zh-CN.md)

**One control plane. Every coding agent. Every machine.**

[ForkSelf](../README.md) · [Local setup](../docs/quickstart.md)

[Controller](../controller/README.md) · [Dashboard](../dashboard/README.md) · [Node](../node/README.md)

</div>

**The machine-side half of ForkSelf.** One Go binary per Windows/Linux machine (or Kubernetes worker) that discovers your installed coding agents and drives them over their **documented stdio protocols** (ACP v1, Codex App Server, Pi RPC). It never scrapes TUIs, injects into desktop apps, or reads private databases. Workspaces and local provider sign-ins stay with the execution environment; when multi-machine Account Pool sync is enabled, the Controller delivers envelope-encrypted credentials only to authorized trusted Nodes.

**中文简介** · Windows／Linux 原生编程 Agent 执行端，支持 Kubernetes Worker 与 `forkself` CLI。通过公开协议启动和管理会话，具备持久化 Outbox 与进程树生命周期管理，网络恢复后继续投递结果。

| Component | Responsibility |
| --- | --- |
| **Node** | Device enrollment, Harness subprocesses, durable result delivery, OS process-tree ownership, and `forkself` CLI |
| [**Controller**](../controller/README.md) | Account and project scope, queued commands, persistent session history, data tables, and storage |
| [**Dashboard**](../dashboard/README.md) | Device enrollment, native catalogs, dockable workspace, and session controls |

## Architecture

```mermaid
flowchart LR
    UI["Dashboard"] <-->|"Session API"| C["Controller"]
    N["Windows or Linux Node<br/>Host or Kubernetes worker"] -->|"Outbound heartbeat and polling"| C
    C -->|"Commands in poll responses"| N
    N -->|"Acknowledgements and event replay"| C
    N <--> D["Private command state and outbox"]
    N <-->|"ACP v1"| A["ACP Harnesses"]
    N <-->|"Codex App Server"| B["Codex"]
    N <-->|"Pi RPC"| P["Pi"]
```

## Run separately

Run each example from `node/` in the repository. For the complete stack, see [local setup](../docs/quickstart.md).

With the Controller running and the first owner account initialized, open **Devices (设备)** in the Dashboard and create a one-time device enrollment token. For a live turn, install and sign in to a supported Harness in the environment that runs the Node. The first build or provider sign-in can take longer. [Controller quick start](../controller/README.md)

For new installs, use `FORKSELF_*`. Existing `AI_BUILDER_*` values still work if the corresponding new variable is unset. Keep the **same config, private state paths and mounted volumes** when upgrading. An empty new key takes priority over the old one. The Worker reuses `~/.ai-builder/node-state.json` when present. If both state files exist, explicitly select one with `FORKSELF_NODE_STATE`.

Node includes its own embedded storage. No separate database installation is required. On first launch with a legacy v1 or v2 JSON file, Node validates it, saves a private backup beside it and migrates it to a binary database at the same path. Keep the original filename even if it ends in `.json`. Protect both files as credentials.

The cache of acknowledged, repeatable inspection results is limited to 256 entries and 16 MiB of encoded results. Pending deliveries and records that prevent repeated side effects are outside this cache. Monitor free disk space as command history grows.

Stop Node before copying the state file and its companion directories for backup. Older binaries cannot read the new format. The migration backup predates any new work. Restoring it after commands have run can lose pending events and replay actions that already took effect.

Use `forkself` in managed sessions and scripts. The short alias `fs` comes after existing commands on PATH. Prefer the full command in automation. The Node also accepts `forkself-node fs`. The `aib` command and `forkself-node aib` remain aliases.

When a managed session opens or resumes, the first input asks the model to prefer `forkself session start` for new delegations. A model or Harness name selects the execution target. Explicit tool choices and existing external threads keep their own tools. Sessions started independently keep their host's delegation behavior.

Sessions and scripts receive `FORKSELF_*` runtime variables and matching legacy `AIB_*` aliases. The CLI keeps credentials and endpoints from each runtime together. Use `forkself://` for new resource links and `::forkself:progress ` followed by JSON for script progress. Existing `aib://` links and `::aib:progress` records remain supported.

Use `$forkself` for the built-in platform skill. Unmodified, managed `ai-builder` skill folders containing only `SKILL.md` are retired on provisioning. Custom files are left alone. Existing CLI credentials stay at `~/.aib/credentials.json`, and new logins use `~/.forkself/credentials.json`. If both files exist, move the unused one aside before using the CLI.

### Docker

The worker image packages Harnesses and generates its Node config. This local example builds a Codex-only Linux/amd64 worker and connects it to the `forkself-demo` network created by the Controller Docker example.

```sh
docker build --platform linux/amd64 -f Dockerfile.agent-worker \
  --build-arg INSTALL_CLAUDE=0 --build-arg INSTALL_ANTIGRAVITY=0 \
  --build-arg INSTALL_OPENCODE=0 --build-arg INSTALL_COPILOT=0 \
  --build-arg INSTALL_QWEN=0 --build-arg INSTALL_PI=0 \
  -t forkself-node-worker:local .
```

Paste the one-time token at the hidden prompt. In a second terminal, open `docker exec -it forkself-worker sh` and complete Codex sign-in as the worker user. The volumes retain the worker's identity, Harness home, and workspace.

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

After enrollment, reuse both volumes. On later starts, omit `--entrypoint /bin/sh` and the arguments after the image to use the default entrypoint and saved identity. The example's bridge uses plain HTTP for local development. Configure the worker with a trusted HTTPS Controller origin on shared networks.

When [publishing](../docs/ci.md) is enabled, stable releases also provide the following images.

| Published image | Platforms and purpose |
| --- | --- |
| `ghcr.io/yttydcs/forkself/node:stable` | Linux/amd64 and Linux/arm64 runtime base. Supply your own Harness installation, config, state, and workspace. |
| `ghcr.io/yttydcs/forkself/worker:stable` | Linux/amd64 worker with bundled Harnesses. With package access, pull it and use it as `worker_image` above. |

### From source on Linux

With Go 1.26+, Git, and Python 3, start an ordinary host process. The small config uses the built-in Harness profiles and resolves the workspace to an absolute path. For a Controller on another machine, change `controllerUrl` to its HTTPS origin.

```bash
umask 077
install -d -m 700 "$HOME/.forkself" "$HOME/forkself-workspace"
export FORKSELF_NODE_CONFIG="$HOME/.forkself/node.json"
export FORKSELF_NODE_STATE="$HOME/.forkself/node-state.json"

python3 - "$HOME/forkself-workspace" > "$FORKSELF_NODE_CONFIG" <<'PY'
import json
import sys
from pathlib import Path

json.dump({
    "controllerUrl": "http://127.0.0.1:24000",
    "name": "linux-workstation",
    "roots": [str(Path(sys.argv[1]).resolve())],
    "capacity": 2
}, sys.stdout)
PY

go build -o forkself-node ./cmd/node
read -rsp "Device enrollment token: " FORKSELF_ENROLLMENT_TOKEN
printf '\n'
export FORKSELF_ENROLLMENT_TOKEN
./forkself-node
```

<details>
<summary>Run from source on Windows with PowerShell</summary>

With Go 1.26+ and Git, run from the account that owns your Harness login. Store the config and state in that account's private profile directory.

```powershell
$privateDir = Join-Path $env:USERPROFILE '.forkself'
$workspace = Join-Path $env:USERPROFILE 'forkself-workspace'
New-Item -ItemType Directory -Path $privateDir, $workspace -Force | Out-Null
$env:FORKSELF_NODE_CONFIG = Join-Path $privateDir 'node.json'
$env:FORKSELF_NODE_STATE = Join-Path $privateDir 'node-state.json'

$config = @{
  controllerUrl = 'http://127.0.0.1:24000'
  name = 'windows-workstation'
  roots = @($workspace)
  capacity = 2
} | ConvertTo-Json
[IO.File]::WriteAllText($env:FORKSELF_NODE_CONFIG, $config)

go build -o forkself-node.exe ./cmd/node
$enrollment = Read-Host 'Device enrollment token' -AsSecureString
$env:FORKSELF_ENROLLMENT_TOKEN = [System.Net.NetworkCredential]::new('', $enrollment).Password
.\forkself-node.exe
```

</details>

Check that the device is online in the Dashboard. Select its workspace and a signed-in Harness, then start a conversation. On later launches, clear `FORKSELF_ENROLLMENT_TOKEN` and reuse the same private state file. See [release channels and OTA checksums](../docs/ci.md).

## Key engineering highlights

### Seven built-in profiles across three protocols

| Public protocol | Built-in Harnesses and launch commands |
| --- | --- |
| ACP v1 over stdio | Antigravity CLI (`agy acp`), Claude (`claude-agent-acp` adapter), OpenCode (`opencode acp`), GitHub Copilot CLI (`copilot --acp --stdio`), Qwen Code (`qwen --acp`) |
| Codex App Server over stdio | Codex (`codex app-server --listen stdio://`) |
| Pi RPC over stdio | Pi (`pi --mode rpc`) |

Antigravity’s built-in `agy acp` profile allows 90 seconds total for process startup, initialization, and session creation or resume. Set `startupTimeoutSeconds` to 1–180 on a local Harness profile to override its startup budget.

Configure additional ACP profiles with the local `harnesses` array. Discovery checks executable resolution. The native handshake determines supported models, settings, permissions, history, and resume. Agent integration is limited to documented subprocess and history APIs. [Example config](node-config.example.json) · [ACP v1 specification](https://agentclientprotocol.com/protocol/v1/initialization) · [Codex App Server](https://developers.openai.com/codex/app-server/) · [Pi RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)

- **Outage-tolerant sessions.** Commands are journaled before execution. Results and event batches are persisted in an outbox and retried with stable IDs. Active Harnesses continue during transient Controller outages while their owning Node process remains alive.
- **OS-native process ownership.** Windows creates owned Harnesses suspended and attaches a Job Object with `KILL_ON_JOB_CLOSE` before resuming them, including supported npm `.cmd` shims. Linux uses dedicated process groups for owned-process shutdown.
- **Kubernetes execution.** Worker images run as a non-root user and enroll as Nodes. Configured cluster devices support Controller-driven worker pod reconciliation and optional persistent workspaces, within the configured namespace and Kubernetes permissions.
- **One binary, two entry points.** Invoke `./forkself-node forkself --help` or install the binary under the name `forkself`. The CLI exposes scoped operations for sessions, memory, assets, tables, scripts, and devices according to the active identity.

## Security and operational guarantees

| Area | Contract |
| --- | --- |
| Launch boundary | Executable, arguments, and protocol come from trusted local profiles. Prompts travel over stdio. The Node resolves canonical working directories and verifies configured roots and exact project bindings before launch. |
| Isolation | A project editor runs a trusted Harness under the Node user's authority. Use separate OS accounts or containers and native Harness policies to isolate workloads. |
| Enrollment and transport | Use a one-time enrollment token and keep the resulting machine identity and state private. The Node connects outbound to a Controller origin without `/api/v1`. HTTPS is the default requirement outside loopback. |
| Native history and permissions | Public APIs and recorded profile, directory, and project bindings guard resume. Features such as ACP list/load, Pi enumeration, and permission prompts follow the negotiated adapter support. |
| Delivery and recovery | A transient failure retries with the same IDs. A crash mid-command leaves the outcome explicitly unknown. The Node drains the old outbox before confirming its new instance and polling for work. The Controller can resume an eligible native conversation once and ask the model to verify prior effects. It never replays the interrupted command. [Update during work](../docs/quickstart.md#update-a-node-during-work) Permanent Controller rejections stop the Node and retain queued outbox data. |
| OTA self-update | Binary updates enforce size limits, SHA-256 verification, and a 5-second `--version` self-test in a minimal isolated environment before atomic replacement. Optional offline Ed25519 signature verification runs before download: compile-time `ReleasePublicKeyHex` takes priority over `FORKSELF_OTA_PUBLIC_KEY`; `FORKSELF_REQUIRE_SIGNED_OTA=true` fails closed if no valid key is configured; heartbeats report `signedSelfUpdate: true` only when a valid verification key is actually active. |
| Subprocess credentials | `state.json` (including `nodeToken`) is restricted to owner-only permissions (`0600` on Unix, owner-only protected DACL on Windows). Harness, hosted script, Git and self-test processes filter inherited platform variables and never receive `nodeToken`. The Node injects scoped context and `FORKSELF_SESSION_TOKEN` (legacy alias `AIB_SESSION_TOKEN`) into managed sessions and scripts where needed. Diagnostic logs redact secrets. |

<details>
<summary>Native catalogs, resource sync, and runtime maintenance</summary>

- **Catalogs.** ACP catalog refresh is explicit, bounded, and cancellable. A zero-prompt refresh may leave an empty native history entry when the Harness lacks public session close. Codex requests indexed-only public listing and can validate a known native ID via public thread read. Pi resume requires a recorded binding. Pi exposes known-session messages through RPC. Catalog errors retain previously confirmed choices as stale.
- **Session options.** Model and native configuration choices are tied to the actual Harness and model. The Node validates option changes as a group and reports confirmed or unknown outcomes. An unconfirmed runtime configuration closes the owned handle. Omitting settings inherits the native session's choices.
- **Resource sync.** Supported user-scope targets use hash-guarded preview, apply, and rollback, with private backups and redacted result metadata. A restarted Node needs a new preview for unresolved former-instance operations. Sync preserves native auth and requires the Harness's normal reload behavior. [Native resource sync](RESOURCE_SYNC.md)
- **Private state.** The v2 Node store uses an exclusive lock and validates data before migration or startup. Version-1 migration creates a verified byte-identical backup. Run unattended under the OS account that owns Harness installation and sign-in. Stop the Node and preserve its current state before restoring an older matching backup and binary.
- **Builds.** See [component checks and release artifacts](../docs/ci.md).

</details>

## Develop

Run each example from `node/` in the repository. For the complete stack, see [local setup](../docs/quickstart.md).

```sh
go test ./...
go vet ./...
go run ./cmd/node forkself --help
```

[Controller API](../controller/README.md) · [Dashboard workspace](../dashboard/README.md)

## License

Licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE).

Commercial dual-licensing is available for organizations that require alternative licensing terms — contact [yttydcs@gmail.com](mailto:yttydcs@gmail.com).
