<div align="center">

# AI Builder Dashboard

[English](README.md) · **简体中文**

**一个控制面，统一调度你所有机器上的所有编码 Agent。**

[![CI](https://img.shields.io/github/actions/workflow/status/yttydcs/ai-builder-dashboard/ci.yml?branch=main&label=CI&logo=githubactions)](https://github.com/yttydcs/ai-builder-dashboard/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/yttydcs/ai-builder-dashboard?sort=date&logo=github)](https://github.com/yttydcs/ai-builder-dashboard/releases/latest) [![TypeScript 6](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)](package.json) [![GHCR](https://img.shields.io/badge/GHCR-dashboard-2496ED?logo=docker&logoColor=white)](https://github.com/yttydcs/ai-builder-dashboard/releases/tag/v0.0.0) [![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)

[**Controller**](https://github.com/yttydcs/ai-builder-controller/blob/main/README.zh-CN.md) · [**Node**](https://github.com/yttydcs/ai-builder-node/blob/main/README.zh-CN.md) · [**Dashboard**](https://github.com/yttydcs/ai-builder-dashboard/blob/main/README.zh-CN.md) · [**为什么做 AI Builder？**](https://github.com/yttydcs/ai-builder-controller/blob/main/README.zh-CN.md#为什么做-ai-builder)

</div>

**对话优先的多机、多 Agent 协作工作台（React 19 + TypeScript + Vite 8）。** 把不同机器上的 Codex、Claude Code、Antigravity 等原生编程 Agent 会话放到同一块可拖拽分屏画布中并排运行，支持标签页、独立弹出窗口、移动端继续对话，内置实时在线态、千万级数据表格、统一存储浏览器、脚本控制台与设备配置同步。

| 模块 | 核心职责 |
| --- | --- |
| **Dashboard** | React 19 + TypeScript 6 + Vite 8 协作工作台、实时在线态与轻量 Nginx 静态容器镜像 |
| [**Controller**](https://github.com/yttydcs/ai-builder-controller/blob/main/README.zh-CN.md) | 账号与项目权限、会话 API、实时事件推送、数据表与统一存储 |
| [**Node**](https://github.com/yttydcs/ai-builder-node/blob/main/README.zh-CN.md) | Windows / Linux / Kubernetes Worker 原生 Agent 执行端 |

## 前端架构

```mermaid
flowchart LR
    B["浏览器 / 移动端<br/>拖拽停靠会话、数据表与资源"]
    P["同源接入层<br/>开发期 Vite / 生产反代"]
    S["Nginx<br/>Dashboard 静态资源"]
    C["Controller API"]
    N["已注册 Nodes"]
    B <-->|"HTTP、Cookie 与 WebSocket"| P
    P -->|"Docker 静态资源"| S
    P -->|"API、WebDAV 与镜像站"| C
    N -->|"主动轮询与结果回传"| C
```

## 60 秒快速启动

请先启动 [Controller](https://github.com/yttydcs/ai-builder-controller/blob/main/README.zh-CN.md#60-秒快速启动) 并将 `AI_BUILDER_PUBLIC_ORIGIN` / `AI_BUILDER_ALLOWED_ORIGINS` 设为 `http://127.0.0.1:24002`。

### Docker 启动

```sh
git clone --depth 1 --branch v0.0.0 https://github.com/yttydcs/ai-builder-dashboard.git
cd ai-builder-dashboard
docker build -t ai-builder-dashboard:local .
docker run -d --name ai-builder-dashboard --network ai-builder-demo ai-builder-dashboard:local
```

使用 Caddy（或任意反向代理）在 `:24002` 同源转发 `/api/*`、`/dav/*`、`/mirrors/*` 到 `ai-builder-controller:24000`，其余路由转发到 `ai-builder-dashboard:24002` 即可通过 `http://127.0.0.1:24002` 访问。

### 本地源码开发（Node.js 22+）

```sh
npm ci
AI_BUILDER_CONTROLLER_URL=http://127.0.0.1:24000 npm run dev
```

打开 Vite 输出的地址（默认 `http://127.0.0.1:24002`）。

## 核心功能亮点

- **拖拽停靠多面板工作区**：支持边缘分屏、标签重排、独立会话弹出窗口（`?popout=session`，关闭弹窗不终止远端 Agent）、完整键盘与菜单操作，以及移动端底部导航与抽屉适配。
- **原生 Agent 深度体验**：支持 `$` 补全 Codex / 云端 Skills、`/` 补全 ACP/Pi 命令、按模型实时切换推理强度/模式、工具调用输入输出折叠卡片与启动失败草稿一键恢复。
- **多维数据表格与实时协同**：面向千万级数据表优化的网格视图、实时在线光标与编辑态展示、WebSocket 免二次查询标量原地更新。
- **统一存储与配置中心**：支持文件上传、安全图片预览、WebDAV 与镜像站浏览；支持个人 Skills/MCP 加密托管与跨设备自动/手动预览同步、备份与回滚。
- **安全边界清晰**：仅使用 `HttpOnly` Cookie + 内存 CSRF 令牌，绝不把密码或令牌写入 `localStorage`、`sessionStorage` 或 URL。

## 开发与验证

```sh
npm run typecheck
npm run lint
npm run test:run
npm run build
```

生产构建产物输出到 `dist/`，容器镜像同时内置 `/healthz` 与 `/version.json`。

## 开源协议

本项目基于 **GNU Affero General Public License v3.0 ([AGPL-3.0](LICENSE))** 开源。

如需商业双授权，请联系 **yttydcs@gmail.com**。
