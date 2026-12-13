# Server end-to-end tests

Use Node.js 24 with npm and Go 1.25 or later. From `e2e/`:

```sh
npm ci
npm run typecheck
npm run format:check
npm test
npm test -- --sequence.shuffle --sequence.seed 371
npm test -- src/api/security
npm test -- src/api/user-flows/routing.test.ts
npm test -- -t 'incompatible peer link'
npm exec -- vitest list --no-staticParse --json
```

From the repository root, `make test` runs the full suite. Pass Vitest arguments with `make test ARGS="src/api/security/permissions.test.ts"`.

`src/api/security` covers request validation, listener boundaries, grants, revocation and startup or storage failures. `src/api/user-flows` covers setup, discovery, search, downloads and recovery. Shared clients, fixtures, process controls, topologies and HTTP mocks live in `src/helpers`.

Vitest builds IndexMesh once and runs isolated installations over real userspace WireGuard. The catalog and NZB files live in `backend/testdata`. The separate `backend/testdata/bridge` executable only carries TCP bytes between loopback and test tunnels. No Docker, live services or browser are needed.

Full runs report backend statement coverage by package and overall, with no minimum percentage. The repository's `coverage/` directory contains `summary.md`, `backend.html` and `backend.coverprofile`. For function totals, run `go -C ../backend tool cover -func=../coverage/backend.coverprofile`. Filtered runs and test listing leave these reports untouched.
