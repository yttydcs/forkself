# ForkSelf Repository Guide for Agents

ForkSelf is a multi-machine, conversation-first Agent collaboration and information workspace (`controller/`, `node/`, `dashboard/`). Companion official skills live in [`yttydcs/forkself-skills`](https://github.com/yttydcs/forkself-skills).

## Project Context & Knowledge Base

- **ForkSelf-managed sessions**: When `FORKSELF_SESSION_TOKEN` is present in the environment, read and follow the `$forkself` skill first (`forkself status`, then `forkself memory tree` / `forkself memory search` / `forkself memory read <id>`) to load living architecture, UI, security, performance, and deployment conventions from the project Knowledge Base. Update canonical pages in place (`$kb-curator`) when structural contracts or user-corrected rules change.
- **Standalone local sessions**: Inspect current source code, [`CONTRIBUTING.md`](CONTRIBUTING.md), [`docs/`](docs/), and component tests directly. Always verify remembered behavior against the current tree.

## Architecture & Compatibility Invariants

- **Monorepo modules**:
  - `controller/` (`github.com/yttydcs/forkself/controller`): Go control plane, PostgreSQL/Elasticsearch persistence, Knowledge Base, Data Tables, Storage/WebDAV, Hosted Scripts, Messaging, Cases, and Remote Relay. Respect the package DAG enforced by `go -C controller test ./internal/architecture/...`.
  - `node/` (`github.com/yttydcs/forkself/node`): Go agent runtime daemon and `forkself` (`fs`) CLI across Windows, Linux, and Kubernetes Worker Pods.
  - `dashboard/`: React + TypeScript + Vite single-page workbench (6 primary navigation areas, OKLCH token theme, split-pane tabs).
- **Persistence compatibility**: Do not rename existing PostgreSQL `aib_*` schema identifiers or alter existing HKDF/AEAD cryptographic domain strings (`ai-builder-*-v1*`, `fleet-operations-v1`, `forkself-workspace-delivery-v1:`); persisted state and encrypted blobs rely on them across upgrades.
- **Public repository hygiene**: Never commit private IP addresses, internal hostnames, real credentials, personal access tokens, private keys, or customer data anywhere in code, tests, comments, or commit messages (use `example.test` for test fixtures).

## Verification Gates

Run checks proportional to the touched components from the repository root:

```sh
# Controller
go -C controller vet ./...
go -C controller test ./...

# Node & forkself CLI
go -C node vet ./...
go -C node test ./...

# Dashboard
npm --prefix dashboard run typecheck
npm --prefix dashboard run lint
npm --prefix dashboard run test:run
npm --prefix dashboard run build -- --outDir dist-verify

# Release & embedded skill parity checks
python3 -m unittest discover -s .github/scripts
```

- Validate external inputs at API/CLI boundaries and report explicit errors rather than silent fallbacks.
- Build frontend assets into an isolated output directory (`--outDir`) rather than wiping a live served `dist/` directory.
- Distinguish unit tests, mocked UI tests, disposable PostgreSQL/Elasticsearch service tests (`AIB_TEST_POSTGRES_DSN`, `AIB_TEST_ES_URL`), and live browser/runtime verification when reporting evidence.
