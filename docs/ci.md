# Builds, releases and deployment

[Product CI](../.github/workflows/ci.yml) runs on pull requests, pushes to `main` and pushed version tags. A manual run can check `controller`, `dashboard`, `node` or `all` without publishing. Use Python 3.11+ to run `python -m unittest discover -s .github/scripts` locally.

A component change runs its Linux and Windows checks and builds its artifacts. Shared code and workflow changes check all components. Controller integration uses PostgreSQL and Elasticsearch. Either Go component also triggers a real Controller and Node relay test with PostgreSQL. Actions retains binaries, static bundles and integration logs for 14 days.

## Session faults and load

The normal test suites include deterministic failures at the Harness, Node, Controller and Case boundaries. The subprocess peers use the Go test executable. They require no model accounts. Large cohorts are opt-in.

Run from `node/` with a POSIX shell. Each cohort holds all turns at a barrier, then injects failures, duplicate commands, changed payloads, stalled turns and interrupts. The test checks per-session replies, failure classification, progress before quota exhaustion, command results and worker cleanup.

```sh
go test -count=1 -run '^Test(HarnessFaultBarrier|StoreRejectedWriteIsNotVisible|ACPFault.*|CodexFault.*|PiFault.*)$' ./internal/platform
for n in 10 100 1000 10000 100000
do
  FORKSELF_TEST_TURNS=$n go test -v -count=1 -timeout=5m -run '^TestHarnessConcurrency$' ./internal/platform || exit 1
done
FORKSELF_TEST_SNAPSHOTS=disk FORKSELF_TEST_TURNS=100 go test -v -count=1 -run '^TestHarnessConcurrency$' ./internal/platform
FORKSELF_TEST_STORE_HISTORY=1 go test -v -count=1 -run '^TestStoreHistoryCost$' ./internal/platform
```

The load test uses pre-opened sessions, an in-process Harness and at most 100 sessions per logical Node. It keeps the real workers and outbox in memory. Disk mode persists snapshots and supports 10 or 100 turns. Allow several GiB of free memory for 100,000 turns.

The separate history test imports legacy JSON with 0, 1,000, 10,000 and 100,000 delivered message results. It measures ten new commands per fixture, immediately acknowledges every result and reopens the store to check replay of the oldest command. It reports estimated database page writes per command, file growth, and migration and reopen times separately. Page writes exclude fixture setup and migration. They cannot measure physical disk writes.

Run from `controller/` with `AIB_TEST_POSTGRES_DSN` pointing at a disposable PostgreSQL test database. The fixture creates and removes a dedicated schema. Start small on a shared development machine.

```sh
export AIB_TEST_REQUIRE_SERVICES=1
go test -count=1 -run '^Test(WorkReviewReplayAndLateApproval|Inbox.*DoesNotStarveOtherCase|BatchInboxBudgetParityPG|SessionsPGTurn.*|SessionsPGPermission.*|SessionsPGOverlappingDeviceApprovals|AppPostgresDeviceApprovalRestart)$' ./internal/app ./internal/control ./internal/control/sessions
AIB_TEST_INBOX_SCALE=10000 go test -v -count=1 -timeout=20m -run '^TestInboxScalePG$' ./internal/control
AIB_TEST_DISPATCH_SESSIONS=10000 go test -v -count=1 -timeout=20m -run '^TestAppPostgresInboxPages$' ./internal/app
AIB_TEST_INFLIGHT=1000 go test -v -count=1 -timeout=30m -run '^TestInboxInFlightPG$' ./internal/control
AIB_TEST_INFLIGHT=1000 AIB_TEST_INFLIGHT_ROUNDS=120 go test -v -count=1 -timeout=30m -run '^TestInboxInFlightPG$' ./internal/control
```

| Test | Quantity measured | Required outcome |
| --- | --- | --- |
| `TestInboxScalePG` | Queued sessions up to the configured size, in one limited Case, separate Cases, and one unlimited Case | Compare a fixed sample of 32 candidates with previous releases, honor budgets and FIFO order, deduplicate deliveries and reconcile board totals |
| `TestAppPostgresInboxPages` | A burst of queued notices for independent sessions, using the production page dispatcher | Respect the gather window, drain full pages while making progress, and create one command per session. The elapsed time covers selection through command creation, excluding the gather wait and Node execution |
| `TestInboxInFlightPG` | Simultaneous Controller slots in one unlimited Case, up to 100,000 | Four submitters bypass polling. Hold every slot before settlement. Inject 10% failures, replay 20% of event batches and receipts, end with one outcome per session, zero pending envelopes and zero slots |

With multiple rounds, the same sessions, history, connection pool and Case persist. An immediate test consumer drains the durable message outbox in transactions of at most 128 rows after each round. This excludes subscription matching, polling delays and external notification delivery. The round count defaults to one, with a limit of one million total turns. Adjust the timeout to match the machine and workload.

For a sustained run, sample host available memory, process working sets, CPU, database size, WAL position, connection usage, and free disk throughout the test. Exclude monitoring connections and capture peaks before fixture cleanup. Watch for rising latency or persistent occupancy across rounds. These tests isolate individual bottlenecks. A cohort size alone cannot predict model throughput, physical cluster capacity or end-to-end latency.

## Publishing

Publication is off by default. Protect `main` and version tags, grant Actions package and release access, then set repository variable `FORKSELF_PUBLISH=true` to enable publication on push. Check the first run manually before enabling publishing in a new repository.

| Trigger | Published artifacts |
| --- | --- |
| `main` | Any product change builds Controller, dashboard, Node and worker images from one full commit, tagged `dev-<run>-<short-sha>` and `dev`. A GitHub prerelease contains the three Node binaries and `SHA256SUMS`. Documentation-only changes skip publication. |
| `vMAJOR.MINOR.PATCH` | All components share the tag. Images also receive `stable`. One GitHub Release contains six Go binaries, the Dashboard tarball and a single verified `SHA256SUMS`. |

Each release uses a new tag. Existing GitHub release assets are never replaced. Configure the Controller's Node release source as `https://api.github.com/repos/<owner>/<repository>/releases` to follow this repository. Review the rollout mode before changing an existing installation's source. Publishing never invokes the production deployment workflow.

Images use `ghcr.io/<owner>/<repository>/{controller,dashboard,node,worker}`. The first three target Linux amd64 and arm64. The Node worker is built for Linux amd64 on publishing runs. To mirror to ACR, configure all four repository secrets `ACR_REGISTRY`, `ACR_NAMESPACE`, `ACR_USERNAME` and `ACR_PASSWORD`. The ACR repository names are `forkself-controller`, `forkself-dashboard`, `forkself-node` and `forkself-node-worker`.

## Upgrading a release pipeline

- The Go module paths are `github.com/yttydcs/forkself/controller` and `github.com/yttydcs/forkself/node`. Update custom link flags and import paths. Release bundles contain `forkself-node-<platform>`, `forkself-controller-<platform>` and `forkself-dashboard-dist.tar.gz`.
- Upgrade the Controller before pointing existing Nodes at a release with the new names. It accepts both generations of file names as well as bare platform names. Keep the configured source until a complete release and checksums are available. The OTA signature format has not changed.
- Existing `AIB_PUBLISH`, `AIB_RELEASE_CARDS` and `AIB_PRODUCTION_DEPLOY` variables remain fallbacks when the corresponding new repository variable is unset. Set the new variable explicitly to `false` to disable an old opt-in. Review ACR permissions and the release bot's image mapping before enabling publication. Set `DEPLOY_COMPOSE_DIR` to the existing installation path, e.g. `/opt/ai-builder`, before any deployment.

## Production

[Deploy service](../.github/workflows/deploy-prod.yml) is manual and limited to `main`. Before setting repository variable `FORKSELF_PRODUCTION_DEPLOY=true`, configure required reviewers and a main-only branch rule on the `production` environment.

- Set environment secrets `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY` and `DEPLOY_KNOWN_HOSTS`. Pin the verified SSH host key there. Optional secrets are `DEPLOY_PORT`, `DEPLOY_HEALTH_URL` for Controller and `DEPLOY_DASHBOARD_HEALTH_URL` for Dashboard.
- The remote Compose project must use `CONTROLLER_IMAGE` and `DASHBOARD_IMAGE` from `compose.env` with one unquoted reference per key. Set `DEPLOY_COMPOSE_DIR` to override `/opt/forkself`. The local development Compose file builds from source and is separate. The host needs Docker Compose, Bash and curl. Use a host authenticated to ACR or an amd64 host with zstd for GHCR transfer.
- Select the service and its version tag. A failed switch or health probe attempts to restore the previous image. For manual rollback select `rollback` and leave the tag empty.
- Optional Feishu cards use a separate approval path through an operator-managed release bot. With ACR configured, set `FEISHU_RELEASE_APP_ID`, `FEISHU_RELEASE_APP_SECRET` and `FEISHU_RELEASE_RECEIVE_ID` as repository secrets and `FORKSELF_RELEASE_CARDS=true` as a repository variable. Stable builds request approval for Controller and Dashboard. Set `FEISHU_SEND_DEV_APPROVAL_CARD=true` to include development builds. Configure approvers on the bot itself and avoid concurrent changes from both deployment paths.
