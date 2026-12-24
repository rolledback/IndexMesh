import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { instance, pair, payload, peer, proxy } from '../../helpers/server';
import { indexer } from '../../helpers/indexer';
import { prowlarr } from '../../helpers/prowlarr';
import { raw } from '../../helpers/http';
import { parseXml } from '../../helpers/xml';

test('local credentials and paths, operation-specific parameters, bounds; invalid inputs never search', async () => {
  const source = await indexer('aurora'),
    left = await prowlarr(),
    right = await prowlarr(source.entry(4, 'TV'));
  const { a, x, feeds } = await pair(left, right);
  x.peers[0].selected = [feeds[0].id];
  await a.save(x);
  const url = left.local(),
    base = url.split('?')[0],
    count = right.calls('discovery').length;
  for (const suffix of ['', '?apikey=' + left.key, '?apikey=' + right.key])
    expect((await raw(base + suffix)).status).toBe(401);
  for (const path of [
    base + '/',
    base.replace('/api', '/%61pi'),
    a.local + '/api',
    a.local + '/indexmesh/api',
  ])
    expect((await raw(path + '?t=caps')).status).toBe(404);
  for (const method of ['POST', 'HEAD', 'DELETE']) {
    const r = await raw(url + 't=search', { method });
    expect(r.status).toBe(405);
    expect(r.headers.allow).toBe('GET');
    expect(r.body.length).toBe(0);
  }
  expect((await raw(url + 't=search', { body: 'data', headers: { 'Content-Length': 4 } })).status).toBe(400);
  for (const [code, queries] of [
    ['200', ['', 't=get', 't=get&id=']],
    ['202', ['t=book', 't=searcher']],
    [
      '201',
      [
        't=caps&indexer=',
        't=search&indexer=' + randomUUID(),
        't=indexers',
        't=search&apikey=x',
        't=search&o=json',
        't=search&q=%xx',
        't=get&id=' + 'x'.repeat(2049),
        't=movie&t=tvsearch',
        't=caps&limit=1',
        't=get&id=x&cat=5',
        't=search&offset=-1',
        't=search&limit=101',
        't=search&cat=1,,2',
        't=search&cat=xx',
        't=movie&ep=2',
        't=search&year=2026',
        't=search&minage=2147483648',
        't=search&maxsize=9223372036854775808',
        't=search&extended=yes',
        't=search&foo=x',
        't=search&q=x&q=y',
        't=search&id=x',
      ],
    ],
  ] as const) {
    for (const q of queries) {
      const r = await raw(url + q);
      expect(r.status, q).toBe(400);
      expect(parseXml(r.body).getAttribute('code'), q).toBe(code);
    }
  }
  expect((await raw(url + 't=get&id=expired')).status).toBe(404);
  expect(right.calls('discovery')).toHaveLength(count);
  const before = source.calls('search').length;
  const r = await raw(
    url +
      't=search&q=Aurora&extended=0&o=xml&cat=5000,5040&minage=2&maxage=2&minsize=104857601&maxsize=9223372036854775807',
    { headers: { Host: 'somewhere.invalid' } },
  );
  expect(r.body.toString()).toContain(a.local);
  expect(r.body.toString()).not.toContain('somewhere.invalid');
  source.expectCalls('search', before + 1);
  expect(source.calls('search').at(-1)!.params.get('maxsize')).toBe('9223372036854775807');
});

test('invalid configuration cannot grant or persist; testing a different Prowlarr cannot leak the saved key', async () => {
  const a = await instance(),
    i = await indexer(),
    real = i.entry(1, 'Real'),
    prowl = await prowlarr(
      real,
      { ...real, id: 2, enabled: false },
      { ...real, id: 3, protocol: 'torrent' },
      { ...real, id: 4, path: '/indexmesh/api' },
      { ...real, id: 5, path: '/indexmesh/r/api' },
      { ...real, id: 6, url: i.url + '/indexmesh/r', path: '/api' },
    );
  expect((await a.call('refresh', {})).status).toBe(400);
  const s = await a.configure(prowl, 'wss://localhost/indexmesh');
  expect(s.local.map((f) => f.name)).toEqual(['Real']);
  expect(JSON.stringify(s)).not.toContain(prowl.key);
  const other = await prowlarr();
  const config = payload(s),
    bob = peer(randomBytes(32).toString('base64'));
  for (const change of [
    { priority: 51 },
    { priority: 0 },
    { name: 'Old instance name' },
    { theme: 'light' },
    { peers: [{ ...bob, name: ' ' }] },
    { url: other.url },
    { base: 'http://user@localhost' },
    { base: 'https://host:68999' },
    { endpoint: 'ws://localhost/indexmesh' },
    { endpoint: 'wss://host/indexmesh?bad' },
    { endpoint: 'wss://host:70000/peers' },
    { peers: [{ ...bob, from: 'Basic', options: { basic: { tags: 'not_allowed' } } }] },
    { unknown: 'x' },
    { peers: [bob, bob] },
    { peers: [peer(s.publicKey)] },
    { peers: [peer('invalid')] },
    { peers: [{ ...bob, from: 'Both' }] },
    { peers: [{ ...bob, endpoint: 'http://localhost' }] },
    { peers: [{ ...bob, shared: [s.local[0].id] }] },
    { peers: [{ ...bob, to: 'Basic', shared: [randomUUID()] }] },
    { peers: [{ ...bob, from: 'Extended', selected: [randomUUID()] }] },
    { peers: [{ ...bob, from: 'Basic', options: { basic: { priority: 51 } } }] },
    { peers: [{ ...bob, from: 'Basic', options: { basic: { tags: 'a,b?' } } }] },
  ])
    expect((await a.call('settings', { ...config, ...change })).status).toBe(400);
  expect((await a.call('test', { ...config, url: other.url })).status).toBe(400);
  expect(other.calls('discovery')).toHaveLength(0);
  expect((await a.call('test', { ...config, apiKey: 'wrong' })).status).toBe(502);
  expect((await a.call('test', { ...config, url: other.url, apiKey: other.key })).status).toBe(200);
  expect(await a.settings()).toEqual(s);
  const state = await a.save({ ...s, peers: [bob] });
  expect((await a.call('ping', { key: bob.key })).status).toBe(502);
  expect((await a.call('catalog', { key: bob.key })).status).toBe(400);
  expect((await a.call('ping', { key: 'missing' })).status).toBe(400);
  expect((await a.call('catalog', { bad: true })).status).toBe(400);
  expect((await a.call('settings', config)).status).toBe(409);
  prowl.put({ ...real, discovery: { fields: [{ name: 'baseUrl', value: [] }] } });
  expect((await a.call('refresh', {})).status).toBe(502);
  prowl.put({ ...real, discovery: { id: 2 } });
  expect((await a.call('refresh', {})).status).toBe(502);
  expect((await a.settings()).revision).toEqual(state.revision);
});

test('endpoint authentication is distinct from pinning and pairing alone grants nothing', async () => {
  const a = await instance(),
    b = await instance(),
    relay = await proxy(a);
  const x = await a.settings(),
    y = await b.settings(),
    wrong = peer(randomBytes(32).toString('base64'), relay.endpoint);
  x.endpoint = relay.endpoint;
  x.peers = [peer(y.publicKey)];
  await a.save(x);
  let s = await b.save({ ...y, peers: [wrong] });
  await expect
    .poll(async () => (await b.call('ping', { key: wrong.key })).body.toString())
    .toContain('mismatch');
  expect(relay.attempts()).toBe(1);
  s.peers = [{ ...peer(x.publicKey, relay.endpoint), from: 'Extended' }];
  s = await b.save(s);
  await b.online(x.publicKey);
  expect((await b.call('ping', { key: x.publicKey })).status).toBe(200);
  expect((await b.call('catalog', { key: x.publicKey })).status).toBe(502);
  s.peers[0].enabled = false;
  await b.save(s);
  await expect.poll(async () => (await a.settings()).latency[y.publicKey]).toBe(0);
  expect((await b.call('ping', { key: x.publicKey })).status).toBe(400);
});
