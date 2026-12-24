# IndexMesh v2

Share selected Usenet indexers between two trusted Prowlarr installations. Each operator keeps upstream accounts and credentials in their own Prowlarr. IndexMesh creates a Generic Newznab entry for each imported feed. Prowlarr handles downstream application sync.

**Upgrading from v1 resets IndexMesh.** The first successful v2 startup in a recognized v1 directory replaces its settings, identity, keys and grants. There is no automatic backup or migration. Stop v1 and make your own copy first if needed. Remove the old manual entry in Prowlarr. An incomplete or unreadable installation must be restored, not treated as a fresh install.

## Start

Use Go 1.25+, Node.js 24, npm and Make. From the repository root:

```sh
make dev
```

This builds the frontend, serves it from disk and uses `./config`. For a disposable run without touching that directory:

```sh
make dev ARGS="-config $(mktemp -d) -listen 127.0.0.1:0 -newznab 127.0.0.1:0 -peer 127.0.0.1:0"
```

The log prints the actual listeners. Paths passed through Make are relative to `backend/`. Use a separate private directory per instance. `settings.json` contains secrets; keep it and `.initialized` together and outside the web root.

| Default listener | Purpose | Who needs access |
| --- | --- | --- |
| `127.0.0.1:8080` (`-listen`) | Administration and `/health` | Operator only |
| `127.0.0.1:9697` (`-newznab`) | Managed callbacks and downloads | Local Prowlarr and clients following its download redirects |
| `127.0.0.1:9698` (`-peer`) | WebSocket upgrade at `/indexmesh` | HTTPS reverse proxy only |

Keep admin private, especially during setup: **the first visitor sets the password**. Open [administration](http://127.0.0.1:8080), create and confirm your password. For LAN use, bind the intended private address and set `INDEXMESH_ADMIN_HOST` to one trusted hostname or IP without a port. Use HTTPS outside loopback and have the trusted proxy set `X-Forwarded-Proto: https` and preserve the Host header. Lock signs out this session; changing the password invalidates other sessions.

**Settings → Theme** defaults to Dark. Choosing Dark or Light saves immediately for this instance, including the sign-in screen in other browsers.

For Docker, create a **new** external volume with `docker volume create indexmesh-config` only if that name is unused, then `docker compose up --build -d`. The image runs as `10001:10001`, stores state in `/config` and checks `/health`. Compose binds loopback ports. For separate containers use a private Docker network and service addresses reachable by the relevant clients, not container-local `localhost`.

## Pair and import

1. On both instances, set **Prowlarr URL**, its API key and **IndexMesh URL for Prowlarr** (the reachable Newznab origin, not the admin URL or a specific API path). Test, then apply. Leave the API key blank on later edits to retain it. Remove imports before switching servers; a new server requires a new key and fresh grants.
2. On the reachable side, configure HTTPS as below and save its `wss://host/indexmesh` address under **Settings**. Exchange pairing details and verify the public keys through a trusted channel. The other side may leave its public endpoint blank.
3. Add each other under **Peers**. Choose exactly one dialer. Match each **Receive** mode to the other side's **Share** mode. Off, Basic and Extended are independent in each direction; there is no negotiation or fallback. **Test connection** measures an authenticated round trip, not an indexer search.
4. On the provider, check only the local sources to share and apply. On the recipient, refresh Extended to see individual indexers or select Basic's **Combined feed**. Select imports and apply. Nothing is imported merely by granting access. A default name is `NZBGeek (IndexMesh - Bob)`; override name, tags or priority with `···`. The default priority is 25, range 1–50.

Prowlarr tests caps and may reject a working but empty search. Check connectivity, callback origin (no path) and available matches if validation fails. **Prowlarr → Imported** marks unconfirmed changes as pending. **Retry sync** reconciles saved routes without matching entries by name. Previously confirmed entries keep their last working callback until the replacement succeeds. Peer refresh updates remote names and removes withdrawn selections. Disabling a peer stops access and removes its entries but retains selections for re-enabling. Removing a peer discards its grants and selections. Revocation blocks previously issued download links; re-granting does not revive them.

## Public WebSocket endpoint

Expose only the exact upgrade path on an existing HTTPS server with a trusted certificate. The default is `/indexmesh`; if you choose another path, preserve it through the proxy and use it in both pairing addresses. Example nginx location inside a TLS virtual host listening on 443:

```nginx
location = /indexmesh {
    proxy_pass http://127.0.0.1:9698;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 90s;
    proxy_send_timeout 90s;
}
```

Do not publish the admin or callback listener. Avoid redirects, login challenges and compression. If proxying over HTTPS, enable upstream certificate and hostname verification. The dialer uses system roots or a specified `-ca /path/to/roots.pem` bundle. A second, mutually authenticated TLS 1.3 connection runs inside the WebSocket. See [protocol notes](SPEC.md).

## Development

`make web` builds the production bundle. Run `go -C backend test -race ./...`, `go -C backend vet ./...`, `bash backend/scripts/check-dead-code.sh`, and `npm --prefix frontend run format:check`. See [end-to-end testing](e2e/README.md) for `make test`, `make test-browser`, coverage and a disposable two-peer setup.
