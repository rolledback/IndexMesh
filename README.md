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

To diagnose a peer that passes **Test connection** but fails in Prowlarr, use the trusted administration listener. `GET /admin/settings` lists saved peers and their public keys. Send `POST /admin/peers/test` with `Content-Type: application/json` and `{"publicKey":"<peer public key>","search":true}`. This runs one real Prowlarr-style search against that peer and can consume indexer quota. It returns `latencyMs` and the number of validated results (`results`), or a sanitized error. It does not return titles, links or tokens, download files, or require a Prowlarr or IndexMesh API key. Omitting `search` keeps the capabilities-only check.

**Prowlarr's connection test needs at least one release** from `t=search&extended=1`. A working tunnel and successful capability discovery are not enough. Make sure a peer has shared an enabled indexer with results before testing the entry.

## Docker

### Run a published image

After the first release, use `ghcr.io/rolledback/indexmesh:latest` or pin an exact version such as `:0.0.1` (no `v`). For a private package, sign in to `ghcr.io` with an account that has package read access. No checkout or local build is required. Save this as `compose.yaml`:

```yaml
services:
  indexmesh:
    image: ghcr.io/rolledback/indexmesh:latest
    restart: unless-stopped
    ports:
      - "127.0.0.1:8080:8080"
      - "127.0.0.1:9697:9697"
      - "51820:51820/udp"
    volumes:
      - indexmesh-config:/config

volumes:
  indexmesh-config:
    external: true
```

Run `docker volume create indexmesh-config` once, then `docker compose up -d`. To update, run `docker compose pull` followed by `docker compose up -d`. The image runs its own `/health` check on the local administration listener.

### Build from source

The repository's `compose.yaml` builds locally. From the repository root:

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

### Optional LAN administration

By default, the adventure and Settings accept only `localhost` and loopback addresses. To open them at `http://192.168.1.20:8088`, set `INDEXMESH_ADMIN_HOST=192.168.1.20` in the service's `environment` and replace the admin port mapping with `"192.168.1.20:8088:8080"`. Substitute your server's LAN address. For a native installation, set the same variable and use `-listen 192.168.1.20:8088`.

The variable allows one additional browser hostname or IP, without a scheme or port. It checks the HTTP `Host`, **not the client's address**. Restrict the admin port to trusted LAN or VPN clients using your firewall; never forward it publicly. IndexMesh's own WireGuard tunnel and the Newznab listener do not serve the UI or admin API.

## Operation and limits

- Back up the entire configuration directory together. `settings.json` holds pairing details and grants; `secrets.json` holds unencrypted keys. Keep both private (`0600`). An empty directory initializes a new identity. Missing or corrupt installation files require restoring the backup, not regenerating keys. Regenerating the IndexMesh key invalidates the old key and signed links; update Prowlarr.
- Only XML capabilities, general, television and movie searches, and NZB retrieval are supported. IndexMesh fetches additional pages as needed, up to 32 pages per source per hop. Each response contains at most 100 unique releases. Deep jumps can consume more indexer quota than sequential paging. See [the protocol](SPEC.md) for ordering, totals and limits.
- IndexMesh reports failures it can see, but cannot distinguish a genuine empty feed from an error Prowlarr has already converted to one.
- Requests time out after 15 seconds by default (`-timeout`). Download references expire after 30 minutes (`-download-ttl`), eviction or restart at any hop. Search again for a fresh link. IndexMesh does not download articles.

## End-to-end tests

With Go 1.25 or later, Make and Node.js 24, run from the repository root:

```sh
npm --prefix e2e ci
make test
```

The [server tests](e2e/README.md) exercise real WireGuard tunnels with mock Prowlarr and indexer services, not a live Prowlarr release. Open `coverage/backend.html` for line-level results.

For browser testing, run `npm --prefix e2e exec -- playwright install chromium` once. `make test-browser` runs the Settings tests used in GitHub Actions. `make test-gameplay` runs the timing-dependent controls and adventure tests separately, outside CI.

## CI and releases

Pull requests run the relevant **Backend CI**, **Frontend CI** and **E2E Tests** workflows based on changed paths. **Full CI** runs all three on every push to `main`, then reports unit, end-to-end and combined Go coverage without a percentage gate. The E2E workflow also builds the Docker image without publishing it. Run `bash backend/scripts/check-dead-code.sh` locally for the backend dead-code check.

Publishing is manual. After CI passes, select **Actions → Build and Release Docker Image → Run workflow** on `main`. One version is calculated from commit subjects since the previous `vX.Y.Z` tag: `(MAJOR)` takes precedence over `(MINOR)`, otherwise the patch increments. The first ordinary release is `v0.0.1`.

The workflow pushes one Linux amd64/arm64 image to GHCR with `X.Y.Z`, `X.Y`, `X`, `sha-<short SHA>` and, on the default branch only, `latest`. It then creates the Git tag and matching GitHub release with a linked list of commits since the previous version, or the entire history on the first release. It uses GitHub Actions' built-in token. Publishing does not restart running installations.
