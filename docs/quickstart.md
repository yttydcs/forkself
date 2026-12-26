# Run ForkSelf locally

[简体中文](quickstart.zh-CN.md)

Run these commands from the repository root. You'll need Docker with a version of Compose that supports [`up --wait`](https://docs.docker.com/reference/cli/docker/compose/up/). Compose starts PostgreSQL 16, the Controller and the Dashboard. Install Go 1.26 or newer when you're ready to connect a local Node.

Upgrading? Read [Existing installations](#existing-installations) first. The [official skills](#official-skills) are bundled with the Controller.

## 1. Start the Dashboard

Use Python 3 to create a private `.env` file once. The command stops if the file already exists. On Windows you can replace `python3` with `py -3`. Check for variables with the same names in your shell, as they take precedence over the file.

```sh
python3 -c "import os,secrets; os.umask(0o077); f=open('.env','x'); print('POSTGRES_PASSWORD='+secrets.token_hex(32), 'FORKSELF_ADMIN_TOKEN='+secrets.token_hex(32), sep='\n', file=f); f.close()"
```

Alternatively, copy [`.env.example`](../.env.example) to `.env` and use a password manager to generate two independent random 64-character hex strings. Keep the file private and backed up. The Controller uses the admin token to protect stored encryption keys. Editing the file won't update the password of an existing database.

```sh
docker compose config --quiet
docker compose up --build -d --wait
```

Open [http://127.0.0.1:24002](http://127.0.0.1:24002). Keep `127.0.0.1` in the URL because the Controller checks the browser origin and treats `localhost` as a different host.

1. Paste the value of `FORKSELF_ADMIN_TOKEN` from `.env` into the admin token field (现有管理令牌).
2. Enter a display name, email address and a separate password of 15–128 characters. Select **完成初始化并进入** to create your administrator account. Use your email and password for subsequent logins.

The Dashboard's Nginx server proxies API and WebSocket requests on the same origin. The Controller also listens on loopback port `24000` for Node connections. PostgreSQL has no published port. This local setup leaves the Elasticsearch-backed tables feature disabled.

## 2. Connect a local Node

In **Devices → Add device → Connect Node** (设备 → 添加设备 → 接入 Node 机器), select **接入物理 / 虚拟机**, enter `local-node` and click **生成接入令牌**. The one-time enrollment token expires after 15 minutes. Run the commands for your host OS and paste the token at the prompt. When the Node detects Codex, Antigravity or Pi, it tries to install the bundled `$forkself` skill in the corresponding user directory.

**Linux or macOS (Bash)**

```bash
node_dir="$HOME/.forkself"
mkdir -p -m 700 "$node_dir"
go -C node build -o "$node_dir/forkself-node" ./cmd/node
export FORKSELF_NODE_CONFIG="$PWD/deploy/node.local.json"
export FORKSELF_NODE_STATE="$node_dir/node-state.json"
(
  read -rsp 'Enrollment token: ' token
  echo
  FORKSELF_ENROLLMENT_TOKEN="$token" "$node_dir/forkself-node"
)
```

**Windows (PowerShell 7.1+)**

```powershell
$nodeDir = Join-Path $HOME '.forkself'
New-Item -ItemType Directory -Path $nodeDir -Force | Out-Null
go -C node build -o "$nodeDir/forkself-node.exe" ./cmd/node
$env:FORKSELF_NODE_CONFIG = (Resolve-Path './deploy/node.local.json').Path
$env:FORKSELF_NODE_STATE = "$nodeDir/node-state.json"
$env:FORKSELF_ENROLLMENT_TOKEN = Read-Host 'Enrollment token' -MaskInput
try {
    & "$nodeDir/forkself-node.exe"
} finally {
    Remove-Item Env:FORKSELF_ENROLLMENT_TOKEN
}
```

Keep the process running and check that `local-node` appears online in Devices. The [sample configuration](../deploy/node.local.json) creates a workspace under `~/.forkself/node-state.json.data/workspaces`. To use existing projects, copy the configuration outside the repository, set `roots` to an array of absolute paths to existing directories you want to allow, and point `FORKSELF_NODE_CONFIG` at your copy. Keep the state file containing machine credentials outside those directories.

Before starting a conversation, install and sign in to a supported agent such as Codex under the same OS account as the Node. The Node detects installed executables. An online status confirms connectivity to the Controller only.

## Official skills

The Controller includes `$case-drive`, `$kb-curator`, `$team-management`, `$continuous-work`, `$large-scale` and `$runtime-guardian`. Each account can turn individual workflows off across projects. Start Case management explicitly. Project skills load on demand. Only personal skills can be installed into a native client, including all bundled files. Turning off native sync leaves existing files in place.

With the bundled catalog, the Controller checks installed official skills on startup. It updates unmodified copies that have automatic updates enabled. Disabled skills stay disabled. You can turn off automatic updates for individual skills in the cloud skill library.

Personal skills keep their ownership even when they share an official slug. If the slug, name, description and full package match the current official version, you can choose to follow official updates in the skill details. This keeps the same ID and makes the skill a protected built-in that you can disable. Editing the copy pauses automatic updates.

Leave the source unset for offline use. Set `FORKSELF_OFFICIAL_SKILLS_REPO=off` to stop automatic provisioning. To check GitHub for updates, add this setting to `.env` and rerun the startup command.

```dotenv
FORKSELF_OFFICIAL_SKILLS_REPO=https://github.com/yttydcs/forkself-skills
```

In a supported session, ask the agent to run `forkself status` to check its project identity. From a regular terminal, use `forkself-node forkself --help` to browse the commands. Project access requires authentication.

See [Cross-machine delegation and file delivery](cross-machine.md) to start a session on another Node, compare directories and transfer selected files.

## Existing installations

1. Back up the original admin token, database and storage. Reuse the original Compose project name and volume mappings. The `aib` CLI still works. Update prompts from `$ai-builder` to `$forkself`. The Node retires only unmodified skills it can identify as managed. Review custom skills separately.
2. Stop the Node and back up its configuration, state file and data directory (the state path plus `.data` by default). Reuse the original paths, including `~/.ai-builder-local/state.json` on older local installations. Do not enroll the same device again. On first opening legacy JSON, the Node saves a private backup and converts the file in place to an embedded bbolt database. No separate installation is required. If you update a service command, use the actual path of the downloaded binary.
3. Optionally rename `AI_BUILDER_*` to `FORKSELF_*`. New keys take precedence, even when explicitly empty. Preview the changes, write a separate file and validate it.

```sh
python3 deploy/migrate_env.py .env
python3 deploy/migrate_env.py .env --output .env.forkself
docker compose --env-file .env.forkself config --quiet
```

The tool renames keys in single-line assignments without printing values or overwriting files. Resolve conflicting keys, multiline values and legacy variable references manually. Review paths and the skills URL, then use `--env-file .env.forkself` when starting Compose. Keep configuration files and backups private as they contain credentials.

Older Node binaries cannot read the new state format. Before rolling back, stop the Node, preserve the current data and reconcile any commands and pending events since migration. Restore the configuration, state and data directory that match the older binary. Restoring a stale backup can lose events or repeat operations.

## Update a Node during work

Update the Controller and Dashboard first. Upgrade older Nodes while idle. Configure your service manager to restart standalone Nodes after both clean and unexpected exits. If you run a Node in a terminal, restart it with the same configuration and state paths.

The idle setting in System Settings controls planned updates. Turn it off to allow updates during turns that support native resume. Running scripts, pending approvals and unconfirmed turns defer a normal update. New messages for running conversations queue during the switch.

When the Node exits, it stops the Harnesses it manages. After an update or unexpected restart, the Controller attempts to continue each eligible, confirmed turn once. It reopens the native conversation and asks the model to check existing results before continuing. It does not replay commands or approvals. Completed, canceled or repeatedly interrupted turns stay stopped. A network reconnect alone never triggers continuation. Cluster workers retain their existing archive and restore flow.

If the new Node fails to load its configuration or initialize local state, it can restore the previous executable after verifying the version and files. If it cannot start at all, check service logs and backups and follow the state compatibility precautions above before rolling back.

## Stop, restart and troubleshoot

- Stop the Node with Ctrl+C. Restart the compiled binary with the same configuration and state paths, leaving the enrollment token unset.
- Run `docker compose down` from the repository root to stop the services and keep the volumes. Run `docker compose up -d --wait` to start them again.
- If startup fails, check `docker compose ps -a` and `docker compose logs --tail=80`. The [authentication status endpoint](http://127.0.0.1:24002/api/v1/auth/status) should return JSON with `setupRequired` set to `true` on a fresh database. If it is unreachable, check [Controller health](http://127.0.0.1:24000/healthz).
