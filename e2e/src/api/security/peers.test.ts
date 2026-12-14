import { expect, test } from 'vitest';
import { expectError, expectFile, expectPage, expectPrivate, expectStatus } from '../../helpers/assertions';
import { fixture, nzb } from '../../helpers/fixtures';
import { listen, raw } from '../../helpers/http';
import { indexer } from '../../helpers/indexer';
import { meshEntry, prowlarr } from '../../helpers/prowlarr';
import { instance } from '../../helpers/server';
import { observe, tunnelClient, tunnelServer, viaID } from '../../helpers/wireguard';
import { newznab } from '../../helpers/xml';

test('peer listener authenticates the tunnel, isolates administration, and preserves Via on searches and downloads', async () => {
  const a = await instance();
  const b = await instance();
  const c = await instance();
  const idx = await indexer('aurora');
  const p = await prowlarr(idx.entry(7, 'shared'));
  const pb = await prowlarr(await meshEntry(b, 10));
  await c.connect(p);
  await b.connect(pb);
  const probe = await tunnelClient(b, '172.30.0.11');
  const { toOwner: toC, fromCaller: fromB, seen } = await observe(b, c);
  await c.share({ ...fromB, indexers: [7] });
  const fromA = { ...a.peer('A'), forward: [toC.publicKey] };
  await b.share(fromA, probe.peer, toC);
  await a.share(b.peer('B'));

  for (const path of [
    '/',
    '/admin/settings',
    '/admin/key/reveal',
    '/styles.css',
    '/health',
    '/indexmesh/api?t=caps',
  ]) {
    expectStatus(await probe.get(path), 404);
  }
  expectStatus(await probe.get('/api?t=caps'), 200, '<caps>');
  const spoof = { 'X-Peer-Key': fromA.publicKey, 'X-Api-Key': await b.key() };
  expectError(await probe.get('/api?t=search', spoof), 403, 102);
  expectError(await probe.get('/api?t=search&indexerid=7'), 400, 201);
  expectError(await probe.get('/api?t=search', { Via: 'malformed' }), 400, 201);
  idx.expectCalls('search', 0);

  const idA = viaID(fromA);
  const idB = viaID(b.peer('B'));
  const [local] = expectPage(await a.query('t=search&q=Aurora'), ['aurora']);
  expectFile(await raw(local.link), 'aurora');
  const access = { ...probe.peer, forward: [toC.publicKey] };
  await b.share(fromA, access, toC);
  const headers = { Via: ['1.0 relay', `1.1 ${viaID(probe.peer)}`], 'X-Api-Key': 'not-for-forwarding' };
  const reply = await probe.get('/api?t=search&q=Aurora&apikey=not-for-forwarding', headers);
  const [item] = expectPage(reply, ['aurora']);
  expect(item.link.startsWith(`${probe.base}/api?t=get&id=`)).toBe(true);
  expectPrivate(
    reply.body,
    idx.key,
    idx.url,
    p.key,
    p.url,
    pb.key,
    toC.tunnelAddress,
    await b.key(),
    await c.key(),
  );
  const path = item.link.slice(probe.base.length);
  expectFile(await probe.get(path, headers), 'aurora');
  const other = await tunnelClient(b, '172.30.0.12');
  await b.share(fromA, access, toC, { ...other.peer, forward: access.forward });
  expectError(await other.get(path, headers), 403, 102);

  for (const op of ['search', 'get']) {
    const calls = seen.calls(op);
    expect(calls.length, op).toBe(2);
    expect(calls.map((c) => c.headers.via)).toEqual([
      `1.1 ${idA}, 1.1 ${idB}`,
      `${headers.Via.join(', ')}, 1.1 ${idB}`,
    ]);
    for (const call of calls) {
      expect(call.headers['x-api-key']).toBeUndefined();
      expect(call.params.has('apikey')).toBe(false);
      expectPrivate(
        JSON.stringify(call.headers) + call.params,
        p.key,
        pb.key,
        idx.key,
        await a.key(),
        await b.key(),
        'not-for-forwarding',
      );
    }
  }
  const downstreamID = seen.calls('get')[1].params.get('id');
  expect(downstreamID).toBeTruthy();
  expect(item.link.includes(downstreamID!)).toBe(false);
  const hops = Array.from({ length: 16 }, (_, i) => `1.1 relay${i}`);
  expectStatus(await probe.get('/api?t=caps', { Via: hops.slice(0, 15) }), 200, '<caps>');
  for (const Via of [hops, `1.1 ${idB.toUpperCase()}`, `1.1 ${viaID(toC)}`, `1.1 ${viaID(c.peer('C'))}`]) {
    expectError(await probe.get('/api?t=search', { Via }), 508, 900);
    expectError(await probe.get(path, { Via }), 508, 900);
  }
  // Only C's own loop makes it across the relay. B rejects the other chains before sending.
  expect(seen.calls('search').length).toBe(3);
  expect(seen.calls('get').length).toBe(3);
  p.expectIDs('search', 7, 7);
  p.expectIDs('download', 7, 7);
  idx.expectCalls('search', 2);
  idx.expectCalls('get', 2);
  pb.expectIDs('search');
});

test.each([
  'different destination',
  'missing reference',
  'missing nondefault port',
  'extra parameter',
  'wrong scheme',
] as const)('rejects an incompatible peer link and recovers: %s', async (problem) => {
  const a = await instance();
  const owner = await instance();
  const idx = await indexer('aurora');
  const p = await prowlarr(idx.entry(7, 'shared'));
  await owner.connect(p);
  const relay = await observe(a, owner);
  await owner.share({ ...relay.fromCaller, indexers: [7] });
  await a.share(relay.toOwner);
  const { tunnelAddress, appPort } = relay.toOwner;
  const endpoint = `${tunnelAddress}:${appPort}/api`;
  const links = {
    'different destination': `${idx.url}/api?t=get&id=aurora`,
    'missing reference': `http://${endpoint}?t=get&id=`,
    'missing nondefault port': `http://${tunnelAddress}/api?t=get&id=aurora`,
    'extra parameter': `http://${endpoint}?t=get&id=aurora&apikey=private-query`,
    'wrong scheme': `https://${endpoint}?t=get&id=aurora`,
  };
  relay.replaceNextLink(links[problem]);
  const denied = await a.query('t=search');
  expectError(denied, 502, 900);
  expectPrivate(denied.body, 'Aurora');
  expectPrivate(a.logs(), 'private-query', tunnelAddress, 'aurora');
  expect(relay.pending).toBe(false);
  expect(relay.seen.calls('get').length).toBe(0);
  p.expectIDs('download');
  idx.expectCalls('get', 0);

  const [hit] = expectPage(await a.query('t=search'), ['aurora']);
  expectFile(await raw(hit.link), 'aurora');
  p.expectIDs('search', 7, 7);
  p.expectIDs('download', 7);
  idx.expectCalls('search', 2);
  idx.expectCalls('get', 1);
});

test('an HTTP relay can omit port 80 and return long opaque IDs without exposing them', async () => {
  const a = await instance();
  const ip = '172.30.0.20';
  const release = fixture('aurora');
  const gets: string[] = [];
  let port = '';
  let id = 'opaque-_'.repeat(25);
  let count = 400;
  const relay = await listen(async (req, res) => {
    const url = new URL(req.url!, `http://${ip}`);
    expect(url.pathname).toBe('/api');
    expect(req.headers['x-api-key']).toBeUndefined();
    if (url.searchParams.get('t') === 'get') {
      gets.push(url.searchParams.get('id')!);
      res.writeHead(200, { 'Content-Type': 'application/x-nzb' }).end(nzb('aurora'));
      return;
    }
    expect(Object.fromEntries(url.searchParams)).toEqual({
      t: 'search',
      extended: '1',
      offset: '0',
      limit: '100',
    });
    const link = `http://${ip}${port}/api?t=get&amp;id=${encodeURIComponent(id)}`;
    const item = `<item><title>${release.Title}</title>
      <link>${link}</link><pubDate>${new Date(release.Date).toUTCString()}</pubDate>
      <enclosure url="${link}" length="${release.Size}" type="application/x-nzb"/>
      <newznab:attr name="size" value="${release.Size}"/><newznab:attr name="category" value="${release.Category}"/>
      <newznab:attr name="tvdbid" value="${release.TVDB}"/><newznab:attr name="files" value="6"/>
      </item>`;
    // Some relays merge a page per indexer. The public feed deduplicates after reading the first 100.
    res.writeHead(200, { 'Content-Type': 'application/rss+xml' }).end(
      `<rss version="2.0" xmlns:newznab="${newznab}"><channel><title>relay</title>
      <newznab:response offset="0" total="2417"/>${item.repeat(count)}</channel></rss>`,
    );
  });
  const peer = await tunnelServer(a, relay, ip, 80);
  await a.share(peer);
  const check = () => a.adminCall('POST', 'peers/test', { publicKey: peer.publicKey, search: true });
  const search = () => a.query('t=search&extended=1');
  const accepted = async () => {
    const reply = await search();
    const [hit] = expectPage(reply, ['aurora']);
    expectPrivate(reply.body, id, ip);
    expectFile(await raw(hit.link), 'aurora');
    expect(gets.at(-1) === id).toBe(true);
  };
  await accepted();
  const ok = await check();
  expectStatus(ok, 200);
  expect(JSON.parse(ok.body.toString()).results).toBe(100);
  expectPrivate(ok.body, id, release.Title, ip);

  count = 1;
  port = ':80';
  id = 'x+'.repeat(1024);
  await accepted();
  expect(gets).toHaveLength(2);

  id = 'secret-id-'.padEnd(2049, 'x');
  const rejected = await search();
  expectError(rejected, 502, 900);
  expectPrivate(rejected.body, '2048', 'secret-id-');
  const tooLong = await check();
  expectStatus(tooLong, 502, '2048');
  expectPrivate(tooLong.body, 'secret-id-', release.Title, ip);
  port = ':81';
  id = 'private-reference';
  expectError(await search(), 502, 900);
  const wrongPort = await check();
  expectStatus(wrongPort, 502, 'endpoint');
  expectPrivate(wrongPort.body, id, release.Title, ip);
  expect(gets).toHaveLength(2);
  await expect
    .poll(() => a.logs().includes('result 1: invalid download reference: download ID exceeds 2048'))
    .toBe(true);
  await expect.poll(() => a.logs().includes('result 1: download endpoint')).toBe(true);
  expectPrivate(a.logs(), 'secret-id-', id, release.Title, ip);
});
