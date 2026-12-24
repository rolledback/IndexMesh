# End-to-end tests

Use Node.js 24, npm, Go 1.25+, OpenSSL with `req -addext`, and Make. From the repository root:

```sh
npm --prefix e2e ci
npm --prefix e2e run typecheck
npm --prefix e2e run format:check
make test
npm --prefix e2e exec -- playwright install chromium
make test-browser
```

Vitest builds the Go executable with atomic coverage across all first-party packages. Each installation gets a temporary configuration directory and ephemeral loopback ports. The tests use authenticated public HTTP APIs, a local HTTPS upgrade proxy, a temporary trust root, real WebSocket/inner TLS/Yamux connections and functional HTTP mocks. No live accounts, Docker or external indexers are required. Mock contracts are not a substitute for checking a production Prowlarr version.

`src/api/security` covers setup, authentication, storage and boundaries. `src/api/user-flows` exercises discovery, provisioning, search, downloads and recovery. `src/browser` drives the production UI with Playwright. Services and clients live under `src/helpers`; release fixtures are in `backend/testdata`.

`make test ARGS="src/api/user-flows/routing.test.ts"` runs a subset. Full runs write `summary.md`, `backend.coverprofile`, `backend.html` and Go counters under `coverage/api/` and `coverage/browser/`. `coverage/` reports their union for matching builds. Filtered runs leave full reports alone. Inspect functions with `go -C backend tool cover -func=../coverage/api/backend.coverprofile`.

## Interactive review

```sh
make web
npm --prefix e2e run review
```

The review fixture prints two temporary admin URLs. Sign into each using `temporary password`. Alice imports one Extended source from Bob, and Bob imports Alice's Basic feed. Change grants, refresh the receiving catalog and inspect Prowlarr's local and imported lists. Everything stays on loopback. The fixture exits and cleans up after 10 minutes; set `INDEXMESH_REVIEW_SECONDS` to 1–1800 to adjust.
