# AI Builder · 编程协作工作台

**One project. Multiple machines. A shared record of what shipped.**

Run coding sessions across your own machines and bring their work together in one browser. The web app, backend and execution runtime now share one repository.

[简体中文](README.zh-CN.md) · [Get started](docs/quickstart.md) · [Development](CONTRIBUTING.md) · [Releases](docs/ci.md)

## Try a project

Open a project, choose a machine and start a conversation. To split a larger job between sessions, use the `$case-drive` skill.

> $case-drive Add offline mode to this app. Have one session implement the change and another test reconnects and conflicts. Send any failures back for repair, then ask the original tester to run those checks again.

The Case board shows tasks, owners, dependencies and reviews. You can limit concurrent sessions per Case, per project and across the platform. Keep using a single conversation for jobs that fit in one session.

## Run locally

Start in the root of the cloned repository. Docker Compose runs PostgreSQL, the Controller and the Dashboard. A Node on your own machine runs your coding tools in the directories you choose.

Follow the [local setup guide](docs/quickstart.md) to generate private settings, open the workspace, create your first account and register a Node. The example listens on loopback and keeps the database off the host network. Use an isolated project directory when trying new tools.

## What's in this repository?

| Component | Responsibility |
| --- | --- |
| [Dashboard](dashboard/README.md) | A React workspace for conversations, projects and Case boards |
| [Controller](controller/README.md) | The Go service for authorization, session coordination, persistent events and shared resources |
| [Node](node/README.md) | The Windows and Linux runtime, worker image and `aib` CLI for local coding tools |

The components build separately. [Official skills](https://github.com/yttydcs/ai-builder-skills) have their own update cycle. Open issues here even if you are unsure which component is responsible.

## Upgrading from AI Builder

The command `aib`, configuration keys, paths, Go module names and existing Node update settings are unchanged. Consolidating the repositories requires no data migration. Keep your existing credentials and storage settings when updating an installation. See [builds and releases](docs/ci.md) before switching the Node update source.

## License

[GNU Affero General Public License v3.0](LICENSE). See the [component licensing notes](controller/README.md#license) for commercial licensing.
