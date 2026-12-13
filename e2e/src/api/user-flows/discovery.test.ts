import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { saved } from '../../helpers/api-client';
import { expectError, expectPage, expectPrivate, expectStatus } from '../../helpers/assertions';
import { indexer } from '../../helpers/indexer';
import { meshEntry, prowlarr } from '../../helpers/prowlarr';
import { instance } from '../../helpers/server';
import { pair } from '../../helpers/topology';

test('discovery excludes self by endpoint and removes only stale grants across registry changes', async () => {
  const a = await instance();
  const b = await instance();
  const ordinary = await indexer('aurora');
  const other = await indexer('harbor');
  const p = await prowlarr(
    ordinary.entry(7, 'IndexMesh'),
    await meshEntry(a, 9),
    { ...ordinary.entry(3, 'disabled'), enabled: false },
    { ...other.entry(4, 'torrent'), protocol: 'torrent' },
  );
  expectStatus(await a.refresh(), 400, 'configure Prowlarr');
  saved(await a.setProwlarr(p.url, 'not-the-key'));
  expectStatus(await a.refresh(), 502, 'rejected');
  saved(await a.setProwlarr(p.url, p.key));
  const reply = await a.refresh();
  expect(saved(reply).indexers).toEqual([{ id: 7, name: 'IndexMesh' }]);
  for (const data of [reply.body, a.logs(), readFileSync(join(a.dir, 'settings.json'))]) {
    expectPrivate(
      data,
      ordinary.key,
      other.key,
      p.key,
      ordinary.url,
      other.url,
      await a.key(),
      '"fields"',
      '"privateData"',
    );
  }
  expectStatus(await a.updatePeers(true, b.peer('B', 9)), 400, 'available');
  expectStatus(await a.updatePeers(true, b.peer('B', 7, 7)), 400, 'duplicate sharing grants');
  const grant = b.peer('B', 7);
  await a.share(grant);
  p.put(other.entry(11, 'new'));
  p.put(ordinary.entry(7, 'renamed'));
  const state = saved(await a.refresh());
  expect(state.indexers).toEqual([
    { id: 7, name: 'renamed' },
    { id: 11, name: 'new' },
  ]);
  expect(state.peers[0].indexers).toEqual([7]);
  p.fail('discovery', 'error');
  expectStatus(await a.refresh(), 502, 'cannot load');
  expect((await a.settings()).peers[0].indexers).toEqual([7]);
  p.fail('discovery');
  p.remove(7);
  const removed = saved(await a.refresh());
  expect(removed.peers[0].indexers ?? []).toEqual([]);
  expect(removed.indexers).toEqual([{ id: 11, name: 'new' }]);
  await a.restart();
  p.put(ordinary.entry(7, 'returned'));
  expect(saved(await a.refresh()).peers[0].indexers ?? []).toEqual([]);
  await a.share(grant);
  p.put(other.entry(7, 'replaced'));
  expect(saved(await a.refresh()).peers[0].indexers ?? []).toEqual([]);
  await a.share(grant);
  const next = await prowlarr(ordinary.entry(7, 'other installation'));
  expect((await a.connect(next)).peers[0].indexers ?? []).toEqual([]);
  for (const call of p.calls('discovery').slice(1)) {
    expect(call.headers['x-api-key'] === p.key).toBe(true);
    expect(call.headers.via).toBeUndefined();
    expect(call.params.has('apikey')).toBe(false);
  }
  p.expectIDs('search');
  ordinary.expectCalls('search', 0);
});

test('provider URL fallback works while inconsistent discovery blocks use without deleting grants', async () => {
  const a = await instance();
  const owner = await instance();
  const idx = await indexer('aurora');
  const src = idx.entry(7, 'named provider');
  src.discovery = { fields: null, indexerUrls: [idx.url] };
  const p = await prowlarr(src, { ...idx.entry(8, 'missing endpoint'), discovery: { fields: null } });
  expect((await owner.connect(p)).indexers).toEqual([{ id: 7, name: src.name }]);
  await pair(a, owner, 7);
  expectPage(await a.query('t=search'), ['aurora']);

  for (const discovery of [{ id: 7 }, { fields: [{ name: 'baseUrl', value: [idx.url] }] }]) {
    p.put({ ...idx.entry(8, 'inconsistent'), discovery });
    expectStatus(await owner.refresh(), 502, 'cannot load');
    expectError(await a.query('t=search'), 502, 900);
  }
  idx.expectCalls('search', 1);
  p.remove(8);
  p.fail('discovery', 'http');
  expectStatus(await owner.refresh(), 502, 'cannot load');
  p.fail('discovery');
  expectPage(await a.query('t=search'), ['aurora']);
  p.expectIDs('search', 7, 7);
});

test('delayed discovery cannot replace the new Prowlarr or its selection', async () => {
  const a = await instance();
  const owner = await instance();
  const old = await indexer('private');
  const current = await indexer('aurora');
  const first = await prowlarr(old.entry(7, 'old'));
  const second = await prowlarr(current.entry(7, 'current'));
  await owner.connect(first);
  const gate = first.hold('discovery');
  const pending = owner.refresh();
  await gate.wait();
  await owner.connect(second);
  await pair(a, owner, 7);
  gate.release();
  expectStatus(await pending, 409, 'reload');
  const state = await owner.settings();
  expect(state.prowlarrUrl).toBe(second.url);
  expect(state.indexers).toEqual([{ id: 7, name: 'current' }]);
  expect(state.peers[0].indexers).toEqual([7]);
  expectPage(await a.query('t=search'), ['aurora']);
  old.expectCalls('search', 0);
  current.expectCalls('search', 1);
});
