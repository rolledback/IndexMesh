import { expect, onTestFinished, test, vi } from 'vitest';
import { saved, type Peer } from '../../helpers/api-client';
import { expectError, expectPrivate, expectStatus } from '../../helpers/assertions';
import { catalog } from '../../helpers/fixtures';
import { raw } from '../../helpers/http';
import { meshEntry, prowlarr } from '../../helpers/prowlarr';
import { installation, instance } from '../../helpers/server';
import { tunnelClient } from '../../helpers/wireguard';
import { elements, one, parseXml } from '../../helpers/xml';

test('stale, invalid and cross-origin settings writes leave the last saved state untouched', async () => {
  const a = await instance();
  const b = await instance();
  const p = b.peer('B');
  const { revision } = await a.settings();
  const before = await a.share(p);
  const key = await a.key();
  expectStatus(await a.adminCall('PUT', 'peers', { revision, reachable: true, peers: [] }), 409, 'reload');
  expectStatus(
    await a.adminCall('PUT', 'prowlarr', { revision, url: 'http://localhost:9696', key: 'stale' }),
    409,
    'reload',
  );
  expectStatus(await a.adminCall('PUT', 'prowlarr', { key: 'missing-base' }), 400, 'base URL');
  expectStatus(await a.setProwlarr(' ', 'empty-base'), 400, 'base URL');
  expectStatus(await a.updatePeers(true, p, p), 400, 'unique');
  expectStatus(await a.updatePeers(true, a.peer('self')), 400, 'own');
  const invalid: [Partial<Peer>, string][] = [
    [{ name: ' ' }, 'name'],
    [{ publicKey: 'invalid' }, 'public key'],
    [{ publicKey: Buffer.alloc(32).toString('base64') }, 'public key'],
    [{ tunnelAddress: before.tunnelAddress }, 'unique private'],
    [{ tunnelAddress: '192.0.2.1' }, 'private'],
    [{ appPort: 0 }, 'port'],
    [{ wireguardPort: 65536 }, 'port'],
    [{ host: '' }, 'host'],
    [{ host: '127.0.0.1:51820' }, 'cannot resolve'],
    [{ reachable: false }, 'at least one'],
    [{ forward: [p.publicKey] }, 'different'],
    [{ indexers: [7] }, 'available'],
  ];
  for (const [fields, message] of invalid) {
    expectStatus(await a.updatePeers(false, { ...p, ...fields }), 400, message);
  }
  for (const header of [{ Origin: 'https://other.example' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    expectStatus(
      await raw(a.admin + '/admin/key/rotate', {
        method: 'POST',
        headers: { ...header, 'Content-Type': 'application/json' },
      }),
      403,
    );
  }
  expectStatus(await raw(a.admin + '/admin/key/reveal', { method: 'POST' }), 415, 'application/json');
  expectStatus(await a.adminCall('PUT', 'peers', { wrong: 1 }), 400, 'peer list');
  expect(await a.settings()).toEqual(before);
  expect((await a.key()) === key).toBe(true);
});

function adminHost(host: string | undefined) {
  vi.stubEnv('INDEXMESH_ADMIN_HOST', host);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
}

test('administration accepts localhost but refuses an external Host without disclosing settings', async () => {
  adminHost(undefined);
  const s = await instance();
  const get = (host: string) => raw(`${s.admin}/admin/settings`, { headers: { Host: host } });
  const state = saved(await get('localhost'));
  const denied = await get('outside.example');
  expectStatus(denied, 403, 'localhost');
  expectPrivate(denied.body, state.publicKey, state.revision);
});

test('a URL instead of an admin hostname fails at startup with configuration guidance', async () => {
  adminHost('http://nas.home.arpa:8088');
  const s = await installation();
  await s.rejectStartup([], 'INDEXMESH_ADMIN_HOST');
});

test.each([
  ['192.168.1.20', '192.168.1.20:8088'],
  ['NAS.home.arpa', 'nas.home.arpa:8088'],
])('only the admin listener accepts the additional host %s', async (configured, host) => {
  adminHost(configured);
  const s = await instance();
  const headers = { host };
  const state = await s.settings();
  expectStatus(await raw(s.admin + '/', { headers }), 200, 'Configure Settings');
  expect(saved(await raw(s.admin + '/admin/settings', { headers }))).toEqual(state);
  expectStatus(await raw(s.admin + '/admin/settings', { headers: { host: configured + '.other' } }), 403);

  const write = (origin: string) =>
    raw(s.admin + '/admin/desktop', {
      method: 'POST',
      headers: { host, origin, 'Content-Type': 'application/json' },
    });
  expectStatus(await write('http://other.example'), 403);
  expectStatus(await write(`http://${host}`), 200, '"opened":true');
  expectStatus(await raw(s.admin + '/health'), 200, 'ok');

  const peer = await tunnelClient(s, '172.30.0.11');
  await s.share(peer.peer);
  expectStatus(await peer.get('/api?t=caps'), 200, '<caps>');
  for (const path of ['/', '/game.js', '/admin/desktop', '/admin/settings']) {
    expectStatus(await peer.get(path, headers), 404);
    expectStatus(await raw(s.local + path, { headers }), 404);
  }
});

test('Generic Newznab advertises supported searches, authenticates data and rejects invalid parameters', async () => {
  const s = await instance();
  const p = await prowlarr(await meshEntry(s, 5));
  await s.connect(p);
  const caps = await p.query(5, 't=caps');
  expectStatus(caps, 200);
  const root = parseXml(caps.body);
  expect(root.tagName).toBe('caps');
  expect(one(root, 'limits').getAttribute('max')).toBe('100');
  const categories = elements(root, 'subcat').map((cat) => Number(cat.getAttribute('id')));
  for (const f of catalog) expect(categories).toContain(f.Category);
  expect(elements(root, 'category').map((cat) => cat.getAttribute('id'))).toContain('5000');
  const searching = one(root, 'searching');
  for (const op of ['search', 'tv-search', 'movie-search']) {
    const node = one(searching, op);
    expect(node.getAttribute('available')).toBe('yes');
    const params = node.getAttribute('supportedParams')?.split(',');
    expect(params).toEqual(expect.arrayContaining(['q', 'cat', 'minage', 'maxage', 'minsize', 'maxsize']));
    if (op === 'tv-search') expect(params).toEqual(expect.arrayContaining(['season', 'ep']));
    if (op === 'movie-search') expect(params).toContain('imdbid');
  }
  expectPrivate(caps.body, 'music-search', 'book-search', p.key);
  expectStatus(await s.api('t=caps', ''), 200, '<caps>');
  expectError(await s.api('t=search', ''), 401, 100);
  expectError(await s.api('t=get&id=opaque', ''), 401, 100);
  expectError(await s.api('t=search', p.key), 401, 100);
  const old = await s.key();
  const key = await s.key('rotate');
  expectError(await s.api('t=search', old), 401, 100);
  expectError(await s.api('t=search&apikey=' + key, ''), 503, 900);
  expectError(await s.query('t=get&id=unknown'), 404, 300);
  expectError(await s.query(''), 400, 200);
  expectError(await s.query('t=get'), 400, 200);
  expectError(await s.query('t=book'), 400, 202);
  for (const query of [
    't=search&t=movie',
    't=search&limit=0',
    't=search&limit=101',
    't=search&offset=-1',
    't=search&cat=5000,bad',
    't=search&o=json',
    't=tvsearch&season=abc',
    't=movie&imdbid=x',
    't=search&indexerid=7',
    't=get&id=http%3A%2F%2Fexample.invalid',
    't=search&q=%zz',
    't=search&minage=-1',
    't=search&maxage=2147483648',
    't=movie&minage=2147483648',
    't=tvsearch&maxage=1.5',
    't=search&minsize=-1',
    't=movie&maxsize=9223372036854775808',
    't=search&minsize=9223372036854775808',
    't=search&maxsize=',
    't=search&minsize=1&minsize=2',
    't=search&minbytes=10',
    't=get&id=opaque&minage=1',
    't=caps&minsize=0',
  ]) {
    const reply = await s.query(query);
    expect(reply.status, query).toBe(400);
    expectError(reply, 400, 201);
  }
  for (const path of ['/', '/app.js', '/admin/settings', '/admin/key/reveal', '/api?t=caps']) {
    expectStatus(await raw(s.local + path), 404);
  }
  expectStatus(await raw(s.admin + '/indexmesh/api?t=caps'), 404);
  p.expectIDs('search');
});
