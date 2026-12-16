# Builds, releases and deployment

[Product CI](../.github/workflows/ci.yml) runs on pull requests, pushes to `main` and pushed version tags. A manual run can check `controller`, `dashboard`, `node` or `all` without publishing. Use Python 3.11+ to run `python -m unittest discover -s .github/scripts` locally.

A component change runs its Linux and Windows checks and builds its artifacts. Shared code and workflow changes check all components. Controller integration uses PostgreSQL and Elasticsearch. Either Go component also triggers a real Controller and Node relay test with PostgreSQL. Actions retains binaries, static bundles and integration logs for 14 days.

## Publishing

Publication is off by default. Protect `main` and version tags, grant Actions package and release access, then set repository variable `FORKSELF_PUBLISH=true` to enable publication on push. Check the first run manually before enabling publishing in a new repository.

| Trigger | Published artifacts |
| --- | --- |
| `main` | Changed component images tagged `dev-<run>-<short-sha>` and `dev`. Node builds also publish a GitHub prerelease with the three Node binaries and `SHA256SUMS`. |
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
