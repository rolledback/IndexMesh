# End-to-end tests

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

From the repository root, `make test` runs the full API suite. Pass Vitest arguments with `make test ARGS="src/api/security/permissions.test.ts"`.

`src/api/security` covers request validation, listener boundaries, grants, revocation and startup or storage failures. `src/api/user-flows` covers setup, discovery, search, downloads and recovery. Shared clients, fixtures, process controls, topologies and HTTP mocks live in `src/helpers`.

Vitest builds IndexMesh once and runs isolated installations over real userspace WireGuard. The catalog and NZB files live in `backend/testdata`. The separate `backend/testdata/bridge` executable only carries TCP bytes between loopback and test tunnels. No Docker, live services or browser are needed.

Full runs report backend statement coverage by package and overall, with no minimum percentage. The repository's `coverage/` directory contains `summary.md`, `backend.html` and `backend.coverprofile`. For function totals, run `go -C ../backend tool cover -func=../coverage/backend.coverprofile`. Filtered runs and test listing leave these reports untouched.

CI keeps API and Settings browser counters separately for the combined coverage report. The standalone server report remains API-only.

## Browser and gameplay

After `npm ci` in `e2e/`, run `npm exec -- playwright install chromium`. Both commands below build the production frontend and run Playwright against temporary installations. Run them from the repository root.

- `make test-browser` runs `src/browser` in GitHub Actions and locally. It covers Settings, peer connections, saves, validation and replay.
- `make test-gameplay` runs `src/gameplay` manually. It covers movement controls, the first visit, both retries and repeat access after a restart. The routes depend on precise input timing, so GitHub Actions does not run them.

For interactive inspection, use `make debug ARGS="-config $(mktemp -d)"` from the repository root. Only this build serves the inspection bundle. During first access, `window.adventure` exposes `inspect()`, `visit(phase)`, `teleport({x, z, yaw})` and `flags({keys, coffee})`. `await window.resetTestCompletion()` uses the same reset as **Replay adventure**, then reloads. Use only a disposable configuration directory.
