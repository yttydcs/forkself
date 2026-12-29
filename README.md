# ForkSelf · 分身

**“Claude, if anything comes up, just talk to Codex.”**

ForkSelf is an open-source, self-hosted workspace where coding agents can work together on the same project. Manage them from one browser tab, even when they run on different machines.

Say Codex adds a save feature to your game. Claude Code tests it and finds that loading a save empties the player’s inventory. It can send the steps to reproduce the bug straight to Codex, then load the same save again to verify the fix.

[简体中文](README.zh-CN.md) · [Get started](docs/quickstart.md) · [Development](CONTRIBUTING.md) · [Releases](docs/ci.md)

## Try a project

For small changes, start a chat in your project. Try a [built-in skill](docs/quickstart.md#official-skills) to get a few sessions working together.

> `$case-drive` Add a Continue button to the game. Have one session build it and another test it. If I quit on level 3 with 1 HP and two potions in my bag, that's exactly where I want to pick up.

The Case board shows who's working on what, which tasks depend on others and which fixes need another look. You can limit concurrent sessions per Case, per project and across the workspace.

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
| [Node](node/README.md) | The Windows and Linux runtime, worker image and `forkself` CLI for local coding tools |

The components build separately. [Official skills](https://github.com/yttydcs/forkself-skills) have their own update cycle. File [issues](https://github.com/yttydcs/forkself/issues) here even if you are unsure which component is responsible.

## Upgrading from AI Builder

The Node provides the `forkself` CLI and `$forkself` skill. In managed sessions you can also use `fs` unless another command already uses that name. The old `aib` command and `AI_BUILDER_*` settings still work. New settings use `FORKSELF_*` and take precedence. Follow the [upgrade steps](docs/quickstart.md#existing-installations) before changing a Node's configuration. See [builds and releases](docs/ci.md) before switching the update source.

Keep your existing `.env`, storage settings and backups. Compose may derive a different project name from the new checkout directory and create empty volumes. Check the original project with `docker compose ls`, set `COMPOSE_PROJECT_NAME` to its actual name (and `POSTGRES_DB=ai_builder` in `.env` if the existing PostgreSQL volume initialized that database name) and compare the volume mappings with the existing installation before starting. If a previously configured installation asks you to create the first administrator again, stop and check the database connection and volumes.

## License

[GNU Affero General Public License v3.0](LICENSE). See the [component licensing notes](controller/README.md#license) for commercial licensing.
