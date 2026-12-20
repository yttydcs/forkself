<div align="center">

# ForkSelf Dashboard

**English** · [简体中文](README.zh-CN.md)

**One control plane. Every coding agent. Every machine.**

[ForkSelf](../README.md) · [Local setup](../docs/quickstart.md)

[Controller](../controller/README.md) · [Dashboard](../dashboard/README.md) · [Node](../node/README.md)

</div>

**Every agent session, side by side.** A conversation-first React workspace where Codex, Claude Code, Antigravity, and other native coding-agent sessions from different machines dock next to each other — split, tab, pop out, or pick up on your phone. Live presence, data tables, storage explorer, script runner, and device resource sync are built in.

**中文简介** · 支持拖拽停靠、分屏、标签页与独立会话窗口的协作工作台。可管理多台设备上的原生编程 Agent，并在数据表中查看实时光标与编辑状态，移动端同样可用。

| Component | Responsibility |
| --- | --- |
| **Dashboard** | React 19, TypeScript 6, Vite 8, dockable workspace, live presence, and a static Nginx image |
| [**Controller**](../controller/README.md) | Accounts, project ACLs, session APIs, realtime updates, data tables, and shared storage |
| [**Node**](../node/README.md) | Native Harness execution on Windows, Linux, and Kubernetes worker environments |

## Architecture

```mermaid
flowchart LR
    B["Browser<br/>Dockable sessions, tables, and assets"]
    P["Same-origin edge<br/>Vite in development or reverse proxy in deployment"]
    S["Nginx<br/>Static Dashboard bundle"]
    C["Controller API"]
    N["Enrolled Nodes"]
    B <-->|"HTTP, cookies, and WebSocket"| P
    P -->|"Static assets in Docker"| S
    P -->|"API, WebDAV, and mirrors"| C
    N -->|"Outbound poll and results"| C
```

## Run separately

Run each example from `dashboard/` in the repository. For the complete stack, see [local setup](../docs/quickstart.md).

Start the Controller first and set its allowed and public browser origin to `http://127.0.0.1:24002`. The account screen and `/api/v1/healthz` work before you enroll a Node. The first build may take longer. [Controller quick start](../controller/README.md)

### Docker

This runs the Dashboard's Nginx image behind Caddy on the Controller example's `forkself-demo` network. Caddy forwards the API, WebDAV, and mirror routes at the browser origin and handles WebSocket upgrades. The images serve UI and API on separate internal addresses. [Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

```sh
docker build -t forkself-dashboard:local .
```


```sh
dashboard_image=forkself-dashboard:local
docker run -d --name forkself-dashboard --network forkself-demo "$dashboard_image"

cat > Caddyfile <<'CADDY'
:24002 {
    @controller path /api /api/* /dav /dav/* /mirrors /mirrors/*
    reverse_proxy @controller forkself-controller:24000
    reverse_proxy forkself-dashboard:24002
}
CADDY

docker run -d --name forkself-proxy --network forkself-demo \
  -p 127.0.0.1:24002:24002 \
  --mount "type=bind,src=$PWD/Caddyfile,dst=/etc/caddy/Caddyfile,readonly" \
  caddy:2-alpine

curl --fail http://127.0.0.1:24002/api/v1/healthz
curl --fail http://127.0.0.1:24002/version.json
```

### From source

Use Node.js 22.12+ and npm. If you use this route after the Docker example, stop `forkself-proxy` first so Vite can bind port 24002.

```sh
npm ci
FORKSELF_CONTROLLER_URL=http://127.0.0.1:24000 npm run dev -- --strictPort
```

In PowerShell, set `$env:FORKSELF_CONTROLLER_URL = 'http://127.0.0.1:24000'` before running `npm run dev -- --strictPort`. This variable is the Controller's root origin and drives Vite's same-origin proxy. Older installations may still use `AI_BUILDER_CONTROLLER_URL`. If both variables are set, `FORKSELF_CONTROLLER_URL` takes precedence, including an empty value to disable the proxy.

Open `http://127.0.0.1:24002`. Choose first-account setup, enter the Controller owner proof token, and set your email identifier, display name, and password. Then enroll a Node, open **New conversation (新对话)**, and pick a machine, directory, and Harness. [Node quick start](../node/README.md)

## Key engineering highlights

- **Canvas workspace.** Drag sessions and workspace panes into tabs or edge splits, swap panes, and detach views. Keyboard and menu actions cover docking operations. An independent session popout can close while its native session remains active. Mobile uses a bottom navigation rail and resource drawers.
- **Resume on another device.** Each signed-in account can keep up to 1,000 tabs with up to 100 panes per tab. The Controller saves tab order, open resource references, split ratios and the last selection. Open windows sync layout changes while keeping their own focus. Unsent text and attachments stay in the current window. Independent popouts have a separate layout.
- **Realtime collaboration.** Session viewers can share a reading position. Data tables display live cursors and cell focus, with presence traffic throttled separately from mutations. Eligible scalar edits patch loaded rows through WebSocket updates. The Dashboard can reconcile changes that require a refreshed view.
- **Native agent UI.** Browse machine-specific Harnesses, workspaces, and histories. Model choices and settings come from the native catalog. Streaming transcripts group Pi, ACP, and Codex tool events into cards with status and expandable detail. Read indicators track the last persisted result seen in a focused conversation.
- **Explicit recovery.** Failed starts retain diagnostics and unsent draft text. Restart opens a new workspace with the original context and waits for the user's send action. Catalog refresh is explicit, cancellable where supported, and can show the last confirmed results when refresh fails.
- **Versioned resources.** Manage account-private assets, Skills, and MCP settings. Device sync surfaces offline, unsupported, conflict, and written states. Preview, apply, and rollback are tied to cloud versions and native hashes.

## Security and operational guarantees

| Area | Contract |
| --- | --- |
| Account sign-in | First account creation requires existing owner proof. Later accounts join by single-use invitation. The client strips invitation fragments promptly. Account sessions use HttpOnly cookies and the client keeps CSRF proof in memory. |
| Browser storage | Credentials, prompts, and drafts stay out of browser storage. Nonsecret UI preferences and account-scoped read cursors may use local storage. Session storage may hold a presence identifier and pending layout changes for same-window reloads. |
| Authorization | The Controller authorizes each read and action. Shared machines and directories are scoped to the selected project. Viewers receive read-only controls, and project owners manage membership and invitations. Native execution uses the Node account's OS permissions. |
| Same-origin deployment | The browser defaults to relative `/api/v1`. Route `/api`, `/dav`, and `/mirrors` at the Dashboard origin and forward WebSocket upgrades. Use HTTPS for non-loopback deployment and set the Controller's exact public browser origin. |
| Native sync | File delivery status confirms the native write or an equivalent existing version. Native reload, provider sign-in, and MCP connectivity remain managed by each Harness. |

<details>
<summary>Client behavior, health checks, and release channels</summary>

- **Account boundaries.** The UI clears account-scoped working data on identity change. Unsent drafts stay mounted during ordinary workspace navigation. Closing an unsent new draft requires confirmation. Read acknowledgement requires the visible, focused conversation with the right result sequence loaded.
- **Personal assets.** The library stores file and configuration bodies on the Controller. Image preview follows the Controller's supported image policy. Configuration edits use version checks, and native configuration auto-sync is an explicit per-resource policy.
- **Catalog correctness.** Search and pins use the Node-confirmed Harness identity and settings specific to the selected model. Missing models can remain pinned but are unavailable to select. An ACP refresh can create an empty native history entry. An unknown runtime configuration requires explicit review before restarting.
- **Health and metadata.** In the image, `/healthz` checks Nginx and `/version.json` provides the Dashboard build version, channel, commit, and build time. Check `/api/v1/healthz` through the browser-facing proxy to reach the Controller.
- **Builds.** See [component checks and release artifacts](../docs/ci.md).

</details>

## Develop

Run each example from `dashboard/` in the repository. For the complete stack, see [local setup](../docs/quickstart.md).

```sh
npm ci
npm run typecheck
npm run lint
npm run test:run
npm run build
```

The production build writes to `dist/`. Serve the bundle behind the same-origin routes above. [Controller backend](../controller/README.md) · [Node execution runtime](../node/README.md)

## License

Licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE).

Commercial dual-licensing is available for organizations that require alternative licensing terms — contact [yttydcs@gmail.com](mailto:yttydcs@gmail.com).
