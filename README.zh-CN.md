# 分身 · ForkSelf

**“Claude，有什么问题你直接找 Codex。”**

ForkSelf（分身）是一个开源、可自托管的 AI 编程工作台。打开浏览器，你就能让跑在不同机器上的编程助手一起做项目。

比如，Codex 给游戏加了存档功能，Claude Code 一测，发现读档后背包空了。它可以直接把复现步骤发给 Codex。等 Codex 修好，Claude Code 就在原来的会话里用同一份存档再测一遍。

[English](README.md) · [本机启动](docs/quickstart.zh-CN.md) · [参与开发](CONTRIBUTING.md) · [构建与发布](docs/ci.md)

## 从一次对话开始

小改动直接在项目里聊就行。想让几个会话一起做，可以用[内置技能](docs/quickstart.zh-CN.md#官方技能)这样开头。

> `$case-drive` 给游戏加个「继续游戏」按钮。让一个会话实现，另一个会话测试。我打到第三关，只剩 1 点血，背包里还有两瓶药。退出再进，这些都得原样保留。

打开 Case 看板，就能看到谁在做什么、哪一步卡住了、哪些修复还在等复查。你也可以为单个 Case、项目或整个工作台设置会话并发上限。

## 在自己的机器上运行

已经部署过 AI Builder 的用户，请先[核对存储卷配置](#已经在用-ai-builder)，再从新目录启动。

克隆一次仓库即可获得完整源码。Docker Compose 负责启动 PostgreSQL、Controller 和 Dashboard。本机 Node 在你选定的目录执行编程任务。

```sh
git clone https://github.com/yttydcs/forkself.git
cd forkself
```

按[本机启动指南](docs/quickstart.zh-CN.md)生成私有配置，打开工作台，创建首个账号并接入 Node。示例仅监听本机地址，数据库不向宿主机开放端口。首次体验建议使用独立的试验目录。

## 代码导航

| 组件 | 职责 |
| --- | --- |
| [Dashboard](dashboard/README.zh-CN.md) | React 工作台，管理对话、项目和 Case 看板 |
| [Controller](controller/README.zh-CN.md) | Go 服务，负责权限、会话调度、事件持久化和共享资源 |
| [Node](node/README.zh-CN.md) | Windows 与 Linux 执行端、Worker 镜像和 `forkself` 命令行工具 |

三个组件可以独立构建。[官方技能](https://github.com/yttydcs/forkself-skills)仍然单独维护。使用中遇到问题，直接在[这里反馈](https://github.com/yttydcs/forkself/issues)，无需先判断属于哪个组件。

## 已经在用 AI Builder？

Node 提供 `forkself` 命令和 `$forkself` 技能。托管会话内可用简写 `fs`，机器上已有同名命令时请用 `forkself`。原有 `aib` 命令和 `AI_BUILDER_*` 配置仍可用，新配置 `FORKSELF_*` 优先。调整设备配置前请看[已有安装的升级步骤](docs/quickstart.zh-CN.md#已有安装)，切换 Node 更新源前请看[发布说明](docs/ci.md)。

保留原来的 `.env`、存储配置和备份。更换目录后，Compose 可能根据新目录名创建项目并挂载空卷。启动前用 `docker compose ls` 查看原项目名，将 `COMPOSE_PROJECT_NAME` 设为原项目的实际名称（若原 PostgreSQL 数据卷使用旧默认库名，请在 `.env` 中补充 `POSTGRES_DB=ai_builder`），并核对新旧配置的存储卷映射。如果已经初始化过的工作台再次要求创建首个管理员，请先停下来检查数据库连接和存储卷。

## 许可

[GNU AGPL v3.0](LICENSE) · [商业授权说明](controller/README.zh-CN.md#开源协议)
