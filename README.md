# ForkSelf · 分身

**One person. A whole crew.**

ForkSelf is a self-hosted workspace for coding agents. Run sessions on your own machines, split work across models and bring changes back for review in one browser. Previously called AI Builder.

[简体中文](README.zh-CN.md) · [Get started](docs/quickstart.md) · [Development](CONTRIBUTING.md) · [Releases](docs/ci.md)

## Try a project

Open a project, choose a machine and start a conversation. To split a larger job between sessions, use the `$case-drive` skill.

> $case-drive Add offline mode to this app. Have one session implement the change and another test reconnects and conflicts. Send any failures back for repair, then ask the original tester to run those checks again.

The Case board shows tasks, owners, dependencies and reviews. You can limit concurrent sessions per Case, per project and across the platform. Keep using a single conversation for jobs that fit in one session.

## Run locally

Already running AI Builder? [Check your volume configuration](#upgrading-from-ai-builder) before starting from a new directory.

Clone the repository once. Docker Compose runs PostgreSQL, the Controller and the Dashboard. A Node on your own machine runs your coding tools in the directories you choose.

```sh
git clone https://github.com/yttydcs/forkself.git
cd forkself
```

Follow the [local setup guide](docs/quickstart.md) to generate private settings, open the workspace, create your first account and register a Node. The example listens on loopback and keeps the database off the host network. Use an isolated project directory when trying new tools.

## What's in this repository?

| Component | Responsibility |
| --- | --- |
| [Dashboard](dashboard/README.md) | A React workspace for conversations, projects and Case boards |
| [Controller](controller/README.md) | The Go service for authorization, session coordination, persistent events and shared resources |
| [Node](node/README.md) | The Windows and Linux runtime, worker image and `aib` CLI for local coding tools |

The components build separately. [Official skills](https://github.com/yttydcs/ai-builder-skills) have their own update cycle. File [issues](https://github.com/yttydcs/forkself/issues) here even if you are unsure which component is responsible.

## Upgrading from AI Builder

The command `aib`, configuration keys, paths, Go module names and existing Node update settings are unchanged. See [builds and releases](docs/ci.md) before switching the Node update source.

Keep your existing `.env`, storage settings and backups. Compose may derive a different project name from the new checkout directory and create empty volumes. Check the original project with `docker compose ls`, set `COMPOSE_PROJECT_NAME` to its actual name and compare the volume mappings with the existing installation before starting. If a previously configured installation asks you to create the first administrator again, stop and check the database connection and volumes.

## License

[GNU Affero General Public License v3.0](LICENSE). See the [component licensing notes](controller/README.md#license) for commercial licensing.
