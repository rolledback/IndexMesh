import { expect, test } from 'vitest';
import { saved } from '../../helpers/api-client';
import {
  expectError,
  expectFeed,
  expectFile,
  expectPage,
  expectPrivate,
  expectStatus,
} from '../../helpers/assertions';
import { raw } from '../../helpers/http';
import { indexer } from '../../helpers/indexer';
import { meshEntry, prowlarr } from '../../helpers/prowlarr';
import { instance } from '../../helpers/server';
import { forward, pair, sharedSource } from '../../helpers/topology';

test('after restart an operator can retain a disabled grant but cannot expand it before refresh', async () => {
  const a = await instance();
  const b = await instance();
  const c = await instance();
  await b.connect(await prowlarr((await indexer('aurora')).entry(7, 'original')));
  const access = { ...a.peer('A', 7), enabled: false };
  await b.share(access);
  await b.restart();
  access.name = 'renamed while disabled';
  await b.share(access);
  expectStatus(await b.updatePeers(true, access, c.peer('C', 7)), 400, 'refresh');
  expect((await b.settings()).peers).toHaveLength(1);
  await b.share({ ...access, enabled: true });
  await a.share(b.peer('B'));
  expectPage(await a.query('t=search'), ['aurora']);
});

test('disabling the caller during discovery prevents the pending indexer search', async () => {
  const a = await instance('-timeout=2s');
  const owner = await instance();
  const idx = await indexer('aurora');
  const p = await prowlarr(idx.entry(7, 'shared'));
  await owner.connect(p);
  await pair(a, owner, 7);
  const gate = p.hold('discovery');
  const pending = a.query('t=search');
  await gate.wait();
  await owner.share({ ...a.peer('caller', 7), enabled: false });
  gate.release();
  // Removing the tunnel means the rejection cannot travel back to the caller.
  expectError(await pending, 502, 900);
  p.expectIDs('search');
  idx.expectCalls('search', 0);
});

test.each(['disabled', 'torrent', 'removed', 'other endpoint', 'renamed IndexMesh'])(
  'revalidates old references and searches at use when a source changes: %s',
  async (change) => {
    const { a, owner, idx, p } = await sharedSource();
    const replacement = await indexer('private');
    const [hit] = expectPage(await a.query('t=search'), ['aurora']);
    const src = idx.entry(7, 'original');
    switch (change) {
      case 'disabled':
        p.put({ ...src, enabled: false });
        break;
      case 'torrent':
        p.put({ ...src, protocol: 'torrent' });
        break;
      case 'removed':
        p.remove(7);
        break;
      case 'other endpoint':
        p.put(replacement.entry(7, 'original'));
        break;
      case 'renamed IndexMesh':
        p.put(await meshEntry(owner, 7));
        break;
    }
    if (change === 'other endpoint' || change === 'disabled') {
      expectError(await raw(hit.link), 403, 102);
    }
    expectError(await a.query('t=search'), 403, 102);
    expectError(await raw(hit.link), 403, 102);
    expect((await owner.settings()).peers[0].indexers ?? []).toEqual([]);
    p.expectIDs('search', 7);
    p.expectIDs('download');
    idx.expectCalls('search', 1);
    idx.expectCalls('get', 0);
    replacement.expectCalls('search', 0);
    p.put(src);
    saved(await owner.refresh());
    expectError(await a.query('t=search'), 403, 102);
    await owner.share(a.peer('A', 7));
    expectPage(await a.query('t=search'), ['aurora']);
  },
);

test('Prowlarr setup and download across two hops honor revocation at either hop independently', async () => {
  const a = await instance();
  const b = await instance();
  const c = await instance();
  const d = await instance();
  const own = await indexer('private');
  const shared = await indexer('aurora');
  const hidden = await indexer('ember');
  const pa = await prowlarr(own.entry(1, 'own'), await meshEntry(a, 10));
  const pb = await prowlarr(await meshEntry(b, 20));
  const pc = await prowlarr(shared.entry(7, 'shared'), hidden.entry(8, 'other'), await meshEntry(c, 30));
  await a.connect(pa);
  await b.connect(pb);
  await c.connect(pc);
  await a.share(b.peer('B'));
  await b.share(a.peer('A'), c.peer('C'));
  await c.share(b.peer('B', 7), d.peer('D', 8));
  await d.share(c.peer('C'));
  const search = () => pa.query(10, 't=search&extended=1');
  expectError(await search(), 403, 102);
  pc.expectIDs('search');
  await b.share(forward(a, c), c.peer('C'));
  const reply = await search();
  const [selected] = expectFeed(reply, ['aurora']);
  expectPrivate(reply.body, pc.url, pc.key, shared.url, shared.key, await b.key(), await c.key());
  expect(selected.link.startsWith(`${pa.url}/10/download?`)).toBe(true);
  async function follow() {
    const redirect = await raw(selected.link);
    expectStatus(redirect, 301);
    const target = redirect.headers.location;
    if (!target?.startsWith(`${a.local}/indexmesh/download/`)) throw new Error('Local redirect escaped A');
    return raw(target);
  }
  expectFile(await follow(), 'aurora');
  pa.expectIDs('search', 10, 10);
  pb.expectIDs('search');
  pb.expectIDs('download');
  pc.expectIDs('search', 7);
  pc.expectIDs('download', 7);
  expect(pc.calls('search')[0].params.get('extended')).toBe('1');
  expect(pc.calls('search')[0].params.has('q')).toBe(false);
  own.expectCalls('search', 0);
  hidden.expectCalls('search', 0);
  shared.expectCalls('search', 1);
  shared.expectCalls('get', 1);

  await b.share(a.peer('A'), c.peer('C'));
  expectError(await follow(), 403, 102);
  expectError(await search(), 403, 102);
  await b.share(forward(a, c), c.peer('C'));
  await c.share(b.peer('B'), d.peer('D', 8));
  expectError(await follow(), 403, 102);
  expectError(await search(), 403, 102);
  const [independent] = expectPage(await d.query('t=search'), ['ember']);
  expectFile(await raw(independent.link), 'ember');
  pc.expectIDs('search', 7, 8);
  pc.expectIDs('download', 7, 8);
  shared.expectCalls('search', 1);
  shared.expectCalls('get', 1);
  hidden.expectCalls('search', 1);
  hidden.expectCalls('get', 1);
  own.expectCalls('search', 0);
  await b.share(forward(a, c));
  expect((await b.settings()).peers[0].forward ?? []).toHaveLength(0);
  await b.share(a.peer('A'), c.peer('C'));
  expectError(await search(), 403, 102);
  expectPrivate(a.logs() + b.logs() + c.logs(), pa.key, pb.key, pc.key, shared.key, hidden.key, shared.url);
});
