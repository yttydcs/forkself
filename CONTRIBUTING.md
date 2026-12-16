# Contributing

Open an issue in this repository with a small reproduction and the affected component versions. Remove credentials, real session IDs, private hostnames and customer data from examples. For cross-component changes, submit one pull request that includes the contract, implementation and tests.

## Build and test

Use Go 1.25+ for the Controller, Go 1.26+ for the Node, Node.js 22.12+ and npm for the Dashboard, and Python 3.11+ for release tooling. Both Go modules keep their existing import paths. Run these commands from the repository root.

```sh
go -C controller build ./cmd/controller
go -C controller vet ./...
go -C controller test ./...
go -C node build ./cmd/node
go -C node vet ./...
go -C node test ./...
npm --prefix dashboard ci
npm --prefix dashboard run lint
npm --prefix dashboard run test:run
npm --prefix dashboard run build
python3 -m unittest discover -s .github/scripts
```

To work on the browser with a local Controller, see [Dashboard development](dashboard/README.md#from-source). Keep local credentials and state outside the source tree. For a complete first run, see [local setup](docs/quickstart.md).

## Integration checks

Some tests require services. Use disposable PostgreSQL and Elasticsearch instances, with permission to create schemas and indices. Keep them isolated from production. Supply `AIB_TEST_POSTGRES_DSN` and `AIB_TEST_ES_URL` in the test environment. Set `AIB_TEST_REQUIRE_SERVICES=1` to fail if the services are missing.

The Node integration test compiles a Controller peer from this checkout. Run it with PostgreSQL configured.

```sh
go -C node test -count=1 -v ./internal/platform -run '^TestLogicalClusterRealRelayAutoscaleArchiveRecovery$'
```

The [CI workflow](.github/workflows/ci.yml) includes a full Linux integration run. [Release tooling](docs/ci.md) preserves the Node binary names and checksum format. Include test output and any skipped checks in your pull request.
