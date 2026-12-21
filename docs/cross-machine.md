# Cross-machine delegation and file delivery

[简体中文](cross-machine.zh-CN.md) · [Quick start](quickstart.md)

Run these commands inside a ForkSelf project session. Replace the sample machine, session, workspace and delivery IDs with values from your project.

Upgrade the Controller and dashboard first, then the participating Nodes and cluster images. Automatic directories, explicit checkout and file exchange require Nodes that advertise `workspaceExchange`. Older Nodes can still open ordinary sessions in manually attached directories. Cluster requests for automatic replicas wait for a compatible worker.

## Choose a target

```sh
forkself workspace info --format json
forkself session targets --inspect codex --format json
forkself session start --machine machine_linux --harness codex --prompt "Check the Linux test environment and report the available tools first."
```

Child sessions inherit the project's current logical workspace (`logicalWorkspaceId`). Each physical replica has its own `workspaceId`, machine and directory. Replicas can contain different files. Existing replicas retain their local changes.

- `session targets` shows machines, harnesses, capacity and workspaces. A target with `canCreate` supports an empty replica on first use. Listing targets creates nothing. Session and file commands accept a machine ID or unique name for `--machine`. Use IDs for duplicate names.
- If the project owner is its only member and owns a workspace-capable target, delegation can register a project location and create an empty replica under an allowed root. Shared projects need a directory binding on the target machine first.
- When several directories match, use `session start --workspace ws_...` to choose a physical replica. To select a logical workspace, use `--machine` together with `--workspace lws_...`.
- The parent watches child events by default. If `queued: true` appears in the response, follow the hint and end the current turn to release capacity.

**First use does not clone Git repositories or copy files.** A remote session can inspect its environment, check out code or receive just the files it needs.

## Session hibernation and workspace recovery

- **Persistent volume (PVC).** Each session archive contains native history and resume metadata. The replacement worker mounts the same volume and uses the latest files, even when resuming from an older archive that also contains workspace files. The 16 MiB workspace file limit does not apply to files on the volume. Back up the volume separately.
- **Platform archives (ephemeral storage).** The platform includes workspace files in the archive to recover them after the container exits. Regular workspace files have a combined limit of 16 MiB before compression. Only archives containing a workspace are eligible for a rebuild.
- Native-only archives allow up to 64 MiB compressed. Archives that include a workspace allow up to 32 MiB compressed. The combined extracted contents in either mode must fit within 64 MiB. A single native history file can use the remaining extracted budget after metadata and other files. Large histories can still prevent hibernation. If an archive fails, keep the worker until you have verified backups of the native history and workspace.

Back up the database and retain existing workers before upgrading. Each session picks up the new policy on its next open. Before replacing a volume, migrate the data and verify its bindings. If workspaces or native-only archives still depend on the old storage, use a new cluster for the new volume.

## Check out code explicitly

Run `forkself workspace checkout` in the target's empty main workspace to initialize the project's configured repository manifest and default branches. The command refuses missing manifests, nonempty directories, existing checkouts and isolated session worktrees. Existing manual bindings and managed checkout settings remain in effect.

For a review, specify the repository, branch and commit. Have the target fetch and verify that commit with Git. A default-branch checkout excludes uncommitted edits on other machines. For a local branch workspace, use `forkself workspace fork --name "Independent review"`.

## Compare files in bulk

```sh
forkself files list assets --machine machine_linux
forkself files diff assets --machine machine_linux
forkself files diff assets --machine machine_linux --details --changed-only --format json
```

Use one path relative to the session's workspace root. Directories are recursive. Use `.` for the whole workspace. Live comparison requires both Nodes' storage relays to be online. You can select the peer replica with `--workspace ws_...`. Each Node computes SHA-256 locally and sends a manifest. Modification times do not determine which copy changed.

| Status | Meaning |
| --- | --- |
| `equal` | Identical content |
| `localOnly` / `remoteOnly` | Present on one side with no shared baseline |
| `localChanged` / `remoteChanged` | Only one copy differs from the last confirmed common hash |
| `conflict` | Both changed, or one file disappeared after a baseline was recorded |
| `unknown` | Different contents with no common baseline |

For example, to check whether the Linux test session has the character art that the Windows artist published as v3, run `forkself files diff assets --against delivery_123 --details` with the ID from the publication receipt. Check the expected paths, `summary.equal`, `summary.total` and `excluded`. Two matching live copies could both still be on v2. An empty result, exclusions or differences without a baseline cannot establish freshness.

Local always means the session running the command. Use `--details` for paths, statuses and hashes, and `--changed-only` to omit equal files from the details. Use `--offset` and `--limit` on list and diff for pagination (default 500 entries, maximum 1,000). Each side scans up to 8,000 files with a 1.5 MiB manifest limit. Select a smaller directory when necessary. Links, private metadata and some sensitive paths are excluded. Check `excluded` and review the manifest before sending, especially in directories that might contain credentials.

## Transfer files on demand

```sh
forkself files push assets --machine machine_linux --changed-only
forkself files pull reports --machine machine_linux --details
```

`push` writes from the current replica to its peer. `pull` writes in the opposite direction. Transfers preserve relative paths, copy only safe changes and leave destination-only files in place. A transfer records the common hash for files confirmed to match. Read-only comparisons leave the baseline unchanged.

When an existing destination has changed or there is no safe baseline, the command reports skipped files and exits with a nonzero status. Files already transferred stay in place. Compare again and decide how to resolve the conflict. For a single file present on both sides, pass the **destination's** expected hash to authorize replacement. The transfer refuses a destination whose hash has changed again.

```sh
forkself files diff assets/icon.png --machine machine_linux --details
forkself files push assets/icon.png --machine machine_linux --expect-sha256 "$REMOTE_SHA256"
```

## Deliver a file to the current conversation

When the user needs a file, run one command per file and check that it succeeds. The attachment appears in chat and the conversation's outputs across devices. If an expected attachment is missing, use the same command for that file.

```sh
forkself file deliver charts/timing.png
forkself file deliver results.md --name "Test report.md"
forkself file deliver bundle.zip
```

After a successful turn, the Node also tries to attach files explicitly linked in the final Markdown reply, such as `[Report](results.md)` or `![Chart](charts/timing.png)`. It ignores bare paths, code examples, block quotes and earlier messages. Prefer relative paths to keep private directories out of replies. Absolute paths and `file:///` links follow the same rules.

- Only regular files created or updated this turn under the session's working directory qualify. Antigravity can also use its current native session's output directory. Hidden files, sensitive paths, symbolic links and paths containing `..` are excluded.
- Supported formats are PNG, JPEG, WebP, GIF, PDF, ZIP, DOCX, XLSX, PPTX and UTF-8 MD, TXT, CSV and TSV. The Node checks up to 16 distinct paths and 64 MiB total per turn. It skips automatic delivery for replies over 256 KiB.

In the workspace, clicking a previewable attachment opens a pane to the right of the conversation. Other attachments from the same session reuse that pane in the current tab. Narrow screens show one pane at a time. Close the preview to return to the conversation.

Viewers can zoom into supported images and read UTF-8 text up to 1 MiB. Short Markdown reports also offer a formatted view. Links and images in reports appear as text without fetching their targets. ZIP previews list names and sizes for the first 100 entries without extracting them. All files can be downloaded. The default per-file limit is 16 MiB, subject to server configuration and account quotas.

Project sessions save project assets accessible to members with asset access. Personal sessions save personal assets. People viewing a shared conversation can access attachments within the share's history. Static snapshots exclude later deliveries. Check the audience and remove secrets before linking or delivering files.

## Send a temporary delivery or publish project assets

```sh
forkself files send reports --to session_reviewer --name "Linux test report"
forkself files publish assets --name "Character art v3"
```

`send` stores files for seven days and notifies another session owned by the same user in this project. `publish` saves project assets. Deliveries are limited to 256 regular files and 64 MiB combined, subject to account quotas and asset size limits. The recipient can use the delivery ID to inspect and fetch the files.

```sh
forkself files inbox --format json
forkself files list --against delivery_123
forkself files diff reports --against delivery_123 --details
forkself files pull reports --against delivery_123
```

Only an explicit pull writes delivery contents into the recipient's directory. Deliveries retain source paths. Comparing a historical delivery leaves the baseline between two live replicas unchanged. The existing `forkself file` commands manage individual assets and storage volumes.
