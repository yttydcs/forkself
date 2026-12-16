# 编程协作工作台 · AI Builder

**多台机器，多路会话，一起交付一个项目。**

在浏览器里打开一个项目，把不同机器上的编程会话放到一起，分工、复查、交付。这里是 AI Builder 的统一代码仓库。

[English](README.md) · [本机启动](docs/quickstart.zh-CN.md) · [参与开发](CONTRIBUTING.md) · [构建与发布](docs/ci.md)

## 从一次对话开始

打开项目，选一台设备，开始对话。小改动在当前会话里就能完成。遇到需要多人分工的工作，可以在输入框使用 `$case-drive`。

> $case-drive 给应用加离线模式。安排一个会话实现，另一个会话测试断网重连和数据冲突。发现问题就退回修复，修好后交给原测试会话复查。

在 Case 看板里查看任务、负责人、依赖和复查进度。账号或机器资源有限时，可以分别设置单个 Case、单个项目和全局的会话并发上限。

## 在自己的机器上运行

从仓库根目录开始。Docker Compose 负责启动 PostgreSQL、Controller 和 Dashboard。本机 Node 在你选定的目录执行编程任务。

按[本机启动指南](docs/quickstart.zh-CN.md)生成私有配置，打开工作台，创建首个账号并接入 Node。示例仅监听本机地址，数据库不向宿主机开放端口。首次体验建议使用独立的试验目录。

## 代码导航

| 组件 | 职责 |
| --- | --- |
| [Dashboard](dashboard/README.zh-CN.md) | React 工作台，管理对话、项目和 Case 看板 |
| [Controller](controller/README.zh-CN.md) | Go 服务，负责权限、会话调度、事件持久化和共享资源 |
| [Node](node/README.zh-CN.md) | Windows 与 Linux 执行端、Worker 镜像和 `aib` 命令行工具 |

三个组件可以独立构建。[官方技能](https://github.com/yttydcs/ai-builder-skills)仍然单独维护。使用中遇到问题，直接在主仓库的 Issues 反馈，无需先判断属于哪个组件。

## 已经在用 AI Builder？

`aib` 命令、环境变量、数据路径、Go 模块名和已有 Node 的更新设置保持不变。合仓本身无需迁移数据。升级时请沿用原有的凭据和存储配置，切换 Node 更新源前先阅读[发布说明](docs/ci.md)。

## 许可

[GNU AGPL v3.0](LICENSE) · [商业授权说明](controller/README.zh-CN.md#开源协议)
