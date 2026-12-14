# IndexMesh

Share selected Usenet indexers between trusted Prowlarr installations. Each operator manages real indexers **only in Prowlarr**. One Generic Newznab entry brings remote results back through IndexMesh without searching local indexers twice. Credentials and private download links stay with their owner.

## Run locally

From the repository root, with Go 1.25 or later, Node.js 24, npm and Make:

```sh
make dev
```

Open [local settings](http://127.0.0.1:8080) in a desktop browser with WebGL 2, a keyboard and a mouse. Select **Configure Settings**. Once Settings opens, the installation remembers that visit and opens the program directly next time, even in a different browser. No save is required. **Replay adventure** under **This instance** restarts the first visit without changing saved settings.

`make dev` installs the pinned frontend dependencies when needed and builds the site before starting the server. No root access, WireGuard installation, Docker or credentials are needed. Stop with Ctrl+C. Use `make web` to rebuild the browser files alone. Babylon.js and all assets are served locally.

The defaults are `./config`, `./frontend`, administration on `127.0.0.1:8080`, Prowlarr access on `127.0.0.1:9697`, WireGuard on UDP port `51820`, and a random private IPv4 address with TCP port `9698` inside the tunnel. For a second instance:

```sh
make dev ARGS="-config ../config-second -listen 127.0.0.1:8081 -newznab 127.0.0.1:9699 -wireguard-port 51821"
```

Flag paths are relative to `backend/`. `-static` selects the site directory. `-wireguard-port`, `-tunnel` and `-app-port` override pairing details and save them only after all listeners bind successfully. Tell peers if you change them. Each running instance needs its own configuration directory and host ports.

## Connect two instances

1. In each IndexMesh **Prowlarr connection**, enter the local Prowlarr base URL (usually `http://127.0.0.1:9696`, including any URL base) and **Prowlarr's API key** from Settings → General. Save, then **Test & refresh indexers**. Only enabled Usenet indexers are eligible. Leave the key blank on later edits to keep it. Changing servers requires a new key and clears indexer grants.
2. At least one operator must make their WireGuard UDP port reachable and check **My WireGuard port is reachable**. Forward that UDP port through the router if needed. Exchange the public keys, tunnel addresses, application ports, reachability and, for reachable endpoints, external hosts and UDP ports. Never exchange private or API keys.
3. Use **Add peer** at each end. Enter the other instance's details, not your own. On B's entry for A, select a discovered indexer to share with A. On A's entry for B, grant access separately if desired. For A to reach C through B, B must also allow A to forward to C, and C must share with B. Saving applies immediately; new sources are never granted automatically.
4. In Prowlarr A add **Generic Newznab** once. Set **Base URL** to `http://127.0.0.1:9697`, **API Path** (advanced) to **`/indexmesh/api`**, and **API Key** to **A's IndexMesh key** from **Reveal key**. Keep this path even if you rename the entry; it prevents recursion. Test and save. Repeat on B if it receives shares.

**Test connection** beside an enabled peer checks that peer's Newznab capabilities (`/api?t=caps`) over WireGuard and shows the round-trip time. It works without shared indexers and does not run a search.

**Prowlarr's connection test needs at least one release** from `t=search&extended=1`. A working tunnel and successful capability discovery are not enough. Make sure a peer has shared an enabled indexer with results before testing the entry.

## Docker

From the repository root, create or reuse the named volume and start with Docker Compose:

```sh
docker volume create indexmesh-config
docker compose up -d --build
```

Open [local settings](http://127.0.0.1:8080). Stop with `docker compose down`. Compose treats `indexmesh-config` as external, so it keeps the same identity as `docker run` and never creates a project-specific replacement. Stop the previous instance before switching methods.

Without Compose, use the same volume and stop with `docker stop indexmesh`:

```sh
docker build -t indexmesh:local .
docker run -d --name indexmesh -v indexmesh-config:/config \
  -p 127.0.0.1:8080:8080 -p 127.0.0.1:9697:9697 \
  -p 51820:51820/udp indexmesh:local
```

The non-root image uses user and group `10001:10001`. A fresh named volume inherits ownership. For a bind mount, give that user an empty directory with mode `0700`. No privileged mode, tunnel device, host routing or peer TCP port publishing is needed.

**Container networking:** `localhost` inside a container means that container, not the Docker host. Keep both HTTP ports private: administration has **no login**. Only WireGuard's UDP port needs to be reachable by peers.

- **Prowlarr on the host:** use `http://127.0.0.1:9697` in Prowlarr and `http://host.docker.internal:9696` in IndexMesh. On Linux Engine, add `extra_hosts: ["host.docker.internal:host-gateway"]` under the Compose service or `--add-host=host.docker.internal:host-gateway` to `docker run`. Prowlarr must listen on an address reachable from Docker.
- **Prowlarr in Docker:** join its trusted network with `docker network connect --alias indexmesh NETWORK "$(docker compose ps -q indexmesh)"` after container creation, or use `--network NETWORK` with `docker run`. Substitute your network and service names. Use `http://prowlarr:9696` in IndexMesh and `http://indexmesh:9697` in Prowlarr.

## Operation and limits

- Back up the entire configuration directory together. `settings.json` holds pairing details and grants; `secrets.json` holds unencrypted keys. Keep both private (`0600`). An empty directory initializes a new identity. Missing or corrupt installation files require restoring the backup, not regenerating keys. Regenerating the IndexMesh key invalidates the old key and signed links; update Prowlarr.
- Only XML capabilities, general, television and movie searches, and NZB retrieval are supported. Each hop merges at most 100 results per source. IndexMesh reports failures it can see, but cannot distinguish a genuine empty feed from an error Prowlarr has already converted to one. See [the protocol](SPEC.md) for filters, ordering and partial failures.
- Requests time out after 15 seconds by default (`-timeout`). Download references expire after 30 minutes (`-download-ttl`), eviction or restart at any hop. Search again for a fresh link. IndexMesh does not download articles.

## End-to-end tests

With Go 1.25 or later, Make and Node.js 24, run from the repository root:

```sh
npm --prefix e2e ci
make test
```

The [server tests](e2e/README.md) exercise real WireGuard tunnels with mock Prowlarr and indexer services, not a live Prowlarr release. Open `coverage/backend.html` for line-level results.

For browser testing, run `npm --prefix e2e exec -- playwright install chromium` once. `make test-browser` runs the Settings tests used in GitHub Actions. `make test-gameplay` runs the timing-dependent controls and adventure tests separately, outside CI.
