import { expect, test, vi } from 'vitest';
import { saved } from '../../helpers/api-client';
import { expectError, expectFile, expectPage, expectPrivate } from '../../helpers/assertions';
import { raw } from '../../helpers/http';
import { indexer } from '../../helpers/indexer';
import { prowlarr } from '../../helpers/prowlarr';
import { instance, type Instance } from '../../helpers/server';
import { forward, routes } from '../../helpers/topology';

test.each(routes)('search filters, downloads, empty matches and key rotation: $name', async (route) => {
  const a = await instance();
  const owner = await instance();
  const shared = await indexer('harbor', 'aurora', 'ember');
  const p = await prowlarr(shared.entry(7, 'shared'));
  await owner.connect(p);
  await route.pair(a, owner, 7);

  const tv = await a.query('t=tvsearch&extended=1&cat=5000,5040&tvdbid=7111&season=1&ep=02&limit=1');
  const [first] = expectPage(tv, ['aurora']);
  shared.expectCalls('tvsearch', 1);
  const params = shared.calls('tvsearch')[0].params;
  for (const [name, value] of Object.entries({
    extended: '1',
    cat: '5000,5040',
    tvdbid: '7111',
    season: '1',
    ep: '02',
    limit: '100',
    offset: '0',
  }))
    expect(params.getAll(name), name).toEqual([value]);
  expectFile(await raw(first.link), 'aurora');
  expectPage(await a.query('t=tvsearch&tvdbid=7111&season=1&ep=03'), []);
  const [movie] = expectPage(await a.query('t=movie&imdbid=tt0123456&tmdbid=8123&year=2025&cat=2000'), [
    'harbor',
  ]);
  expectFile(await raw(movie.link), 'harbor');
  expectPage(await a.query('t=search&q=Harbor+%26+Tide&o=xml'), ['harbor']);
  expectPage(await a.query('t=search&q=Harbor&cat=5000'), []);
  expectPage(await a.query('t=search&q=no%20matches'), []);

  const parts = new URL(first.link).pathname.split('/');
  expect(parts).toHaveLength(5);
  expect(parts[2]).toBe('download');
  expectError(await a.api(`t=get&id=${parts[3]}`, ''), 401, 100);
  expectFile(await a.query(`t=get&id=${parts[3]}`), 'aurora');
  await a.key('rotate');
  expectError(await raw(first.link), 401, 100);
  p.expectIDs('movie', 7);
  p.expectIDs('download', 7, 7, 7);
  shared.expectCalls('get', 3);
  expectPrivate(a.logs() + owner.logs(), p.key, shared.key, shared.url, first.link);
});

test('aggregation merges local and downstream sources before pagination and keeps the exact download route', async () => {
  const a = await instance();
  const b = await instance();
  const c = await instance();
  const d = await instance();
  const one = await indexer('ember', 'aurora');
  const two = await indexer('smaller', 'aurora');
  const downstream = await indexer('alternate', 'harbor');
  const other = await indexer('ember', 'harbor', 'private');
  await b.connect(await prowlarr(one.entry(7, 'one'), two.entry(8, 'two')));
  await c.connect(await prowlarr(downstream.entry(9, 'downstream')));
  await d.connect(await prowlarr(other.entry(10, 'other')));
  await c.share(b.peer('B', 9));
  await b.share(forward(a, c, 7, 8), c.peer('C'));
  await d.share(a.peer('A', 10));
  await a.share(b.peer('B'), d.peer('D'));

  const ids = ['private', 'harbor', 'aurora', 'alternate', 'smaller', 'ember'];
  const all = expectPage(await a.query('t=search'), ids);
  for (const [i, item] of all.entries()) expectFile(await raw(item.link), ids[i]);
  one.expectCalls('get', 2);
  two.expectCalls('get', 1);
  downstream.expectCalls('get', 2);
  other.expectCalls('get', 1);
  for (const [offset, limit] of [
    [0, 2],
    [2, 2],
    [4, 4],
    [5, 1],
    [6, 3],
    [12, 3],
  ]) {
    const reply = await a.query(`t=search&offset=${offset}&limit=${limit}`);
    const got = expectPage(reply, ids.slice(offset, offset + limit), offset, ids.length);
    for (const [i, item] of got.entries()) expect(item.guid).toBe(all[offset + i].guid);
  }
  for (const idx of [one, two, downstream, other]) {
    // Offsets 2 and 4 continue the first two-item page without restarting any source.
    idx.expectCalls('search', 5);
    for (const { params } of idx.calls('search')) {
      expect(params.get('offset')).toBe('0');
      expect(params.get('limit')).toBe('100');
    }
  }
  await a.share({ ...b.peer('B'), enabled: false }, d.peer('D'));
  expectError(await raw(all[2].link), 403, 102);
  expectFile(await raw(all[0].link), 'private');
  expectPage(await a.query('t=search'), ['private', 'harbor', 'ember']);
  await a.share(d.peer('D'));
  expectPage(await a.query('t=search'), ['private', 'harbor', 'ember']);
  one.expectCalls('search', 5);
  one.expectCalls('get', 2);
});

test.each([
  { name: 'both endpoints reachable', reachable: true },
  { name: 'only B reachable', reachable: false },
])('bidirectional traffic recovers after restart: $name', async ({ reachable }) => {
  const a = await instance('-timeout=2s');
  const b = await instance('-timeout=2s');
  await a.connect(await prowlarr((await indexer('ember')).entry(1, 'one')));
  await b.connect(await prowlarr((await indexer('aurora')).entry(2, 'two')));
  const fromA = a.peer('A', 2);
  if (!reachable) Object.assign(fromA, { reachable: false, host: '', wireguardPort: 0 });
  await b.share(fromA);
  saved(await a.updatePeers(reachable, b.peer('B', 1)));
  const probe = async (s: Instance, id: string) => {
    const result = await vi.waitFor(
      async () => {
        const reply = await s.query('t=search');
        expect(reply.status, `waiting for route to ${id}`).toBe(200);
        return reply;
      },
      { timeout: 12_000, interval: 150 },
    );
    expectPage(result, [id]);
  };
  // B must be able to search before A makes its first application request.
  await probe(b, 'ember');
  await probe(a, 'aurora');
  await a.restart();
  await probe(a, 'aurora');
  await probe(b, 'ember');
  expect((await b.settings()).peers[0].indexers).toEqual([2]);
});
