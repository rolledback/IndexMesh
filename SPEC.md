# IndexMesh Protocol

IndexMesh lets trusted, self-hosted peers share selected Usenet indexers over WireGuard. Each instance uses its own Prowlarr. See [README.md](README.md) for setup.

## Architecture

Prowlarr searches its local indexers normally. Its single Generic Newznab entry connects to the local IndexMesh, which searches enabled peers **only**. An incoming peer search can use explicitly shared local Prowlarr indexers and explicitly permitted downstream peers. Neither the Prowlarr listener nor the tunnel serves the administration site.

## Connection information

Exchange the standard base64 WireGuard public key, unique private IPv4 tunnel address, tunnel application port and expected reachability. Reachable peers also supply their external WireGuard host (IP address or domain) and UDP port. Each public key has a single, exclusive `/32` allowed address. The authenticated source address, never an identity header, selects the requesting peer.

## WireGuard connectivity

At least one peer in a given peer-to-peer pairing must have a reachable WireGuard endpoint. If only one is reachable, the other peer establishes and maintains the tunnel; otherwise either can initiate. Both peers can make application requests through the established tunnel. Application ports stay private.

Use the standard WireGuard handshake. Only the unreachable side of a one-sided pairing enables `PersistentKeepalive` at the [recommended 25-second interval](https://www.wireguard.com/quickstart/). Both incoming and outgoing peer HTTP connections use the userspace network stack without host-network fallback.

## Application protocol

Local applications and peers use [Newznab](https://newznab.readthedocs.io/en/latest/misc/api.html) HTTP GET requests and XML responses:

- Local Prowlarr: `/indexmesh/api`. `t=caps` is public. Data operations require this instance's IndexMesh key in `apikey` or `X-Api-Key`.
- Peers: `/api` on the configured tunnel address and port. No application key is forwarded. The local Prowlarr API key is sent only to that Prowlarr.
- `t=search`, `t=tvsearch` and `t=movie` accept `q`, comma-separated `cat`, `extended`, `offset` and `limit`. Television and movie searches accept `imdbid`, `tmdbid`, `traktid` and `year`; television also accepts `tvdbid`, `tvmazeid`, `rid`, `season` and `ep`. `t=get` requires an opaque `id`. Unknown, duplicate and invalid parameters are rejected.
- All three search types forward `minage` and `maxage` (nonnegative signed 32-bit days) and `minsize` and `maxsize` (nonnegative signed 64-bit bytes) unchanged to the owner's Prowlarr. Positive bounds are inclusive. Zero or an omitted bound imposes no restriction.

Peer searches and downloads preserve HTTP [`Via`](https://www.rfc-editor.org/rfc/rfc9110.html#section-7.6.3). Each sender appends `1.1 <64 lowercase hex digits of its WireGuard public key>`. Reject incoming chains containing this instance or at least 16 entries. Skip the immediate caller and previously visited peers. Create fresh requests without `Via` for local Prowlarr and indexer downloads.

## Access

Grants default to none. Forwarding grants refer to peer public keys. Indexer grants use Prowlarr IDs pinned to a digest of provider and endpoint metadata. Changing Prowlarr clears them. Discovery (`GET /api/v1/indexer`) runs on refresh and before using a shared local source. Only enabled Usenet providers with an identifiable endpoint qualify; the reserved `/indexmesh/api` route is excluded regardless of display name or host. Successful discovery removes missing, ineligible and repurposed grants. Failed discovery blocks local source access without changing grants.

## Merging results

Query at most eight sources concurrently per instance. Prowlarr searches use only `GET /{id}/api` with `X-Api-Key`. Start each source at `offset=0&limit=100`. Fetch additional pages only until that source has enough distinct releases to cover the requested window, runs out, or reaches 32 pages. All pages share the same search deadline. Advance each source by its raw item count, not the number of unique matches.

Stop on a short or empty page. Never use a peer's `total` to decide whether to continue: it may count duplicates or be a large overestimate or underestimate. A full final page can require one extra request to discover the end. Require a matching offset and a nonnegative total when `newznab:response` is present. For individual Prowlarr indexers, honor explicit totals and reject inconsistent counts. Without metadata (as with Prowlarr), also stop on a repeated full page, ignoring changing download tokens. For an overfull legacy response retain only the first 100 and stop: its next offset is ambiguous.

Sort each source page newest publication first, then exact trimmed title and byte size ascending. Merge by comparing the next item from each source, preserving page boundaries within each source. A newer item on a later upstream page cannot displace an earlier result during a direct jump. This favors consistent paging over strict global date order when a source is out of order.

Equal titles and sizes identify duplicates; keep the first. Exact ties favor local indexers in ascending ID order, then configured peer order. The stable non-permalink GUID hashes the title and size. Apply the requested offset and limit (default and maximum 100 items) **after** merging. Rebuild metadata from public release fields and numeric attributes, replacing links and enclosures at every hop.

`newznab:response` reports the requested offset and the known unique count plus one if an upstream page may remain. This is a continuation hint, not a sum of provider totals. At exhaustion the count is exact within the search window. An offset at or past the end returns no items.

Offset zero always starts a fresh search. For consecutive pages, keep consumed GUIDs, source positions and unreturned releases in local memory for up to ten minutes from the initial request (32 searches, estimated 16 MiB payload budget). Scope this state to the caller, `Via` chain, filters and settings revision. This avoids resetting a relay's snapshot when the caller asks for smaller pages or multiple sources overlap. A jump, expiry or eviction rebuilds the prefix. As with any offset-based feed, stable ordering across requests depends on the upstream snapshot.

## Downloads

Each instance remembers up to 8,192 random references in memory, oldest evicted first. They expire after 30 minutes by default or on restart. Each binds the requesting identity to one specific next peer and reference, or to the originating Prowlarr source and private download URL. Recheck the caller, grants and enabled state at each hop. Never accept a client-provided destination.

Peer links use `http://<tunnel-address>:<application-port>/api?t=get&id=...`. The port may be omitted only for HTTP port 80. An opaque ID may contain up to 2,048 bytes after URL decoding. Only the ID is retained; downloads always use the configured peer endpoint.

Prowlarr follows enclosures verbatim, so local enclosures use `/indexmesh/download/{id}/{proof}` with an HMAC-SHA256 proof over `download:{id}` using the local IndexMesh key, encoded as unpadded base64url. This authorizes only the selected download, does not disclose the key and stops working on rotation. Treat these signed links as private.

Only the owner contacts its Prowlarr's scoped download URL. It follows Usenet redirects there, without copying any authentication, referrer or mesh headers. Other hops accept no redirects. Stream only the NZB bytes, with fresh response headers.

## Failures

Return Newznab `<error>` documents: `100` for invalid local credentials, `102` for denied access, `200`/`201` for missing/invalid parameters, `202` for unsupported operations and `300` for missing or expired references. Code `900` distinguishes upstream failure (HTTP 502), no enabled peers (HTTP 503) and a forwarding loop (HTTP 508).

Malformed feeds, timeouts and upstream errors (including HTTP 200 error documents) are failures. Log failed sources locally without private URLs or credentials. If some sources fail, return available matches; if no matches remain on the requested page, return an error rather than signaling the end of the search. IndexMesh cannot detect a failure that Prowlarr itself converts into a valid empty feed.
