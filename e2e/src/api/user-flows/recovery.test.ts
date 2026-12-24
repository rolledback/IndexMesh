import { test, expect } from 'vitest';
import { indexer } from '../../helpers/indexer';
import { prowlarr } from '../../helpers/prowlarr';
import { pair, payload } from '../../helpers/server';
import { raw } from '../../helpers/http';
import { elements, parseXml } from '../../helpers/xml';
import { nzb } from '../../helpers/fixtures';
import { assertPage } from '../../helpers/assertions';

test('theme changes preserve live grants, issued links and pending import edits without synchronizing', async () => {
  const local = await indexer('ember'),
    remote = await indexer('aurora');
  const left = await prowlarr(local.entry(3, 'News')),
    right = await prowlarr(remote.entry(8, 'Series'));
  const { a, b, x, y, feeds, relay } = await pair(left, right);
  const id = feeds[0].id;
  x.peers[0].selected = [id];
  x.peers[0].options[id] = { name: 'Evening TV', tags: 'tv' };
  const imported = await a.save(x);
  y.peers[0].selected = ['basic'];
  await b.save(y);
  const [incoming] = assertPage(await raw(left.local() + 't=search'), 0, 'aurora');
  const [outgoing] = assertPage(await raw(right.local() + 't=search'), 0, 'ember');

  left.fail('entry', 'http');
  expect((await a.call('settings', { ...payload(imported), priority: 11 })).status).toBe(502);
  left.fail('entry');
  const before = await a.settings();
  expect(before.pending).toEqual({ [y.publicKey]: [id] });
  const calls = [left.requestCount, right.requestCount],
    attempts = relay.attempts();
  const light = await a.settings('theme', { theme: 'light', revision: before.revision });
  expect(light.revision).not.toBe(before.revision);
  expect(light).toEqual({
    ...before,
    theme: 'light',
    revision: expect.any(String),
    latency: { [y.publicKey]: expect.any(Number) },
  });
  expect(JSON.parse((await a.call('session', undefined, '')).body.toString())).toEqual({
    authenticated: false,
    setup: false,
    theme: 'light',
  });
  expect((await b.settings()).theme).toBe('dark');
  expect([left.requestCount, right.requestCount]).toEqual(calls);
  const entry = left.entries()[0].id;
  expect(left.managed.get(entry)).toMatchObject({ name: 'Evening TV', tags: [1], priority: 25 });
  expect((await raw(incoming.link)).body).toEqual(nzb('aurora'));
  expect((await raw(outgoing.link)).body).toEqual(nzb('ember'));
  expect(relay.attempts()).toBe(attempts);
  const retried = await a.settings('refresh', {});
  expect(retried.theme).toBe('light');
  expect(retried.pending).toEqual({});
  expect(left.managed.get(entry)).toMatchObject({ name: 'Evening TV', tags: [1], priority: 11 });
});

test('unrelated admin saves during discovery do not interrupt a valid peer query', async () => {
  const source = await indexer('aurora'),
    left = await prowlarr(source.entry(1, 'TV')),
    right = await prowlarr();
  const { a, b, y } = await pair(left, right);
  y.peers[0].selected = ['basic'];
  await b.save(y);
  const gate = left.hold('discovery');
  const searching = raw(right.local() + 't=search&q=Aurora');
  await gate.wait();
  await a.save({ ...(await a.settings()), priority: 42 });
  gate.release();
  assertPage(await searching, 0, 'aurora');
  expect((await a.settings()).priority).toBe(42);
});

test('rejected callback origin leaves confirmed downloads usable across restart and retry', async () => {
  const source = await indexer('aurora'),
    left = await prowlarr(),
    right = await prowlarr(source.entry(1, 'One'));
  const { a, x, y, feeds } = await pair(left, right);
  x.peers[0].selected = [feeds[0].id];
  const saved = await a.save(x),
    route = left.local();
  const rejected = await a.call('settings', { ...payload(saved), base: a.admin });
  expect(rejected.status).toBe(502);
  const check = async () => {
    expect((await a.settings()).pending[y.publicKey]).toEqual([feeds[0].id]);
    expect(left.local()).toBe(route);
    const [{ link }] = assertPage(await raw(route + 't=search'), 0, 'aurora');
    expect(new URL(link).origin).toBe(a.local);
    expect((await raw(link)).body).toEqual(nzb('aurora'));
  };
  await check();
  await a.stop();
  await a.start();
  await a.auth(false);
  await a.online(y.publicKey);
  await check();
  const retried = await a.save({ ...(await a.settings()), base: a.local });
  expect(retried.pending).toEqual({});
  expect(left.local()).toBe(route);
});

test('empty validation rejects just that entry; bad callback edits leave working grabs intact', async () => {
  const empty = await indexer(),
    healthy = await indexer('aurora');
  const left = await prowlarr(),
    right = await prowlarr(empty.entry(1, 'Empty'), healthy.entry(2, 'Healthy'));
  const { a, x, feeds } = await pair(left, right);
  x.peers[0].selected = feeds.map((f) => f.id);
  expect((await a.call('settings', payload(x))).status).toBe(502);
  expect(left.entries().map((e) => e.name)).toEqual(['Healthy (IndexMesh - Bob)']);
  const route = left.local(),
    id = left.entries()[0].id,
    s = await a.settings();
  const before = left.calls('entry').length;
  const invalid = await a.call('settings', { ...payload(s), base: s.base + '/newznab' });
  expect(invalid.status).toBe(400);
  expect((await a.settings()).base).toBe(s.base);
  expect(left.calls('entry')).toHaveLength(before);
  const link = elements(parseXml((await raw(route + 't=search')).body), 'link')[0].textContent!;
  expect((await raw(link)).body).toEqual(nzb('aurora'));
  const searched = healthy.calls('search').length;
  empty.releases.push(...healthy.releases);
  await a.settings('refresh', {});
  expect(left.entries()).toHaveLength(2);
  expect(left.entries().find((e) => e.id === id)!.name).toBe('Healthy (IndexMesh - Bob)');
  expect(left.local()).toBe(route);
  healthy.expectCalls('search', searched);
});

test('provisioning failures retain one desired binding without claiming success or guessing ownership', async () => {
  const i = await indexer('aurora'),
    left = await prowlarr(),
    right = await prowlarr(i.entry(1, 'One'));
  const { a, x, feeds } = await pair(left, right);
  x.peers[0].selected = [feeds[0].id];
  x.peers[0].options[feeds[0].id] = { tags: 'first' };
  left.fail('tag', 'http');
  expect((await a.call('settings', payload(x))).status).toBe(502);
  left.fail('tag');
  const schema = left.schema,
    profiles = left.profiles;
  const retry = () => a.call('refresh', {});
  left.schema = [];
  expect((await retry()).status).toBe(502);
  left.schema = [{ implementation: 'Newznab', fields: [] }];
  expect((await retry()).status).toBe(502);
  left.schema = schema;
  left.profiles = [];
  expect((await retry()).status).toBe(502);
  left.profiles = profiles;
  i.fail('caps', 'http');
  expect((await retry()).status).toBe(502);
  expect(left.entries()).toEqual([]);
  i.fail('caps');
  expect((await retry()).status).toBe(200);
  expect(left.entries()).toHaveLength(1);
  const e = left.entries()[0];
  left.put({ ...e, id: 52, name: 'Copy', discovery: undefined });
  expect((await retry()).status).toBe(502);
  expect(left.entries()).toHaveLength(1);
  left.remove(52);
  const other = await prowlarr();
  expect(
    (await a.call('settings', { ...payload(await a.settings(), other.key), url: other.url })).status,
  ).toBe(400);
  expect(other.calls('discovery')).toHaveLength(0);
  const s = await a.settings();
  s.peers[0].selected = [];
  await a.save(s);
  expect(left.entries()).toHaveLength(0);
  expect(left.tags).toHaveLength(1);
});

test('lost create response, tags, renames, user fields, inherited priority, retry and removal', async () => {
  const real = await indexer('harbor'),
    other = await indexer('ember'),
    left = await prowlarr(other.entry(5, 'Untouched')),
    source = real.entry(7, 'Movies'),
    right = await prowlarr(source);
  const { a, b, x, y, feeds } = await pair(left, right),
    id = feeds[0].id;
  x.peers[0].selected = [id];
  x.peers[0].options[id] = { tags: 'tv, movies,tv', priority: 5 };
  left.loseResponse = true;
  expect((await a.call('settings', payload(x))).status).toBe(502);
  expect(left.entries()).toHaveLength(1);
  const entry = left.entries()[0],
    route = left.local();
  expect(entry.key).not.toBe(left.key);
  entry.discovery!.downloadClientId = 123;
  let settings = await a.settings('refresh', {});
  expect(settings.local.map((f) => f.name)).toEqual(['Untouched']);
  expect(left.tags.map((t) => t.label)).toEqual(['tv', 'movies']);
  expect(left.entries()).toHaveLength(1);
  settings.peers[0].name = 'Renamed';
  settings.priority = 45;
  await a.save(settings);
  expect(left.managed.get(entry.id)).toMatchObject({
    name: 'Movies (IndexMesh - Renamed)',
    priority: 5,
    tags: [1, 2],
    downloadClientId: 123,
  });
  source.name = 'Cinema';
  settings = await a.settings('catalog', { key: y.publicKey });
  expect(settings.catalog[y.publicKey]).toEqual([{ name: 'Cinema', id }]);
  expect(left.local()).toBe(route);
  expect(left.entries()[0].name).toBe('Cinema (IndexMesh - Renamed)');
  settings.peers[0].options = {};
  await a.save(settings);
  expect(left.managed.get(entry.id)).toMatchObject({ priority: 45, tags: [] });
  let toggle = await a.settings();
  toggle.peers[0].enabled = false;
  toggle = await a.save(toggle);
  expect(left.entries()).toHaveLength(0);
  expect((await raw(route + 't=caps')).status).toBe(404);
  toggle.peers[0].enabled = true;
  await a.save(toggle);
  expect(left.local()).toBe(route);
  expect((await raw(route + 't=caps')).status).toBe(200);
  const before = await a.settings();
  left.fail('entry', 'http');
  before.peers = [];
  expect((await a.call('settings', payload(before))).status).toBe(502);
  expect((await raw(route + 't=caps')).status).toBe(404);
  expect(left.entries()).toHaveLength(1);
  left.fail('entry');
  await a.settings('refresh', {});
  expect(left.entries()).toHaveLength(0);
  const after = await b.settings();
  expect(after.peers[0].shared).toEqual([id]);
  expect((await a.settings()).local.map((f) => f.name)).toEqual(['Untouched']);
});

test('registry failures retain grants; replacement, removal, and ID reuse cannot inherit them', async () => {
  const source = await indexer('harbor'),
    replacement = await indexer('private'),
    left = await prowlarr(),
    right = await prowlarr(source.entry(7, 'Old'));
  const { a, b, x, y, feeds } = await pair(left, right);
  x.peers[0].selected = [feeds[0].id];
  await a.save(x);
  const search = () => raw(left.local() + 't=search');
  const link = elements(parseXml((await search()).body), 'link')[0].textContent!;
  for (const problem of ['malformed', 'http', 'redirect'] as const) {
    right.fail('discovery', problem);
    expect((await search()).status).toBe(502);
    expect((await raw(link)).status).toBe(502);
    expect((await b.settings()).peers[0].shared).toEqual([feeds[0].id]);
  }
  right.fail('discovery');
  expect((await search()).status).toBe(200);
  right.put(replacement.entry(7, 'Old'));
  expect((await raw(link)).status).toBe(403);
  expect((await search()).status).toBe(403);
  const s = await b.settings();
  expect(s.peers[0].shared).toEqual([]);
  expect(s.local[0].id).not.toBe(feeds[0].id);
  replacement.expectCalls('search', 0);
  replacement.expectCalls('get', 0);
  right.remove(7);
  await b.settings('refresh', {});
  right.put(source.entry(7, 'Old'));
  const rediscovered = await b.settings('refresh', {});
  expect(rediscovered.local[0].id).not.toBe(feeds[0].id);
  await a.settings('catalog', { key: y.publicKey });
  expect(left.entries()).toHaveLength(0);
});

test('reconnect after proxy loss, independent stream cancellation, revocation and persisted restart', async () => {
  const upstream = await indexer('aurora'),
    left = await prowlarr(),
    right = await prowlarr(upstream.entry(1, 'A'));
  const { a, b, x, y, feeds, relay } = await pair(left, right);
  x.peers[0].selected = [feeds[0].id];
  await a.save(x);
  const route = left.local();
  const count = relay.attempts();
  relay.drop();
  await expect.poll(relay.attempts, { timeout: 5000 }).toBeGreaterThan(count);
  await a.online(y.publicKey);
  upstream.fail('search', 'timeout');
  const gate = upstream.hold('search'),
    cancel = new AbortController();
  const waiting = raw(route + 't=search', { signal: cancel.signal }).catch((e) => e);
  await gate.wait();
  gate.release();
  expect((await raw(route + 't=caps')).status).toBe(200);
  cancel.abort();
  await waiting;
  await expect.poll(() => upstream.canceled, { timeout: 2000 }).toBe(1);
  upstream.fail('search');
  const link = elements(parseXml((await raw(route + 't=search')).body), 'link')[0].textContent!;
  upstream.fail('get', 'timeout');
  const hold = upstream.hold('get');
  const grabbing = raw(link);
  await hold.wait();
  hold.release();
  const revoked = await b.settings();
  revoked.peers[0].shared = [];
  await b.save(revoked);
  expect((await grabbing).status).toBe(502);
  await expect.poll(() => upstream.canceled).toBe(2);
  upstream.fail('get');
  const next = await b.settings();
  next.peers[0].shared = [feeds[0].id];
  await b.save(next);
  expect((await raw(link)).status).toBe(403);
  await b.stop();
  await expect.poll(async () => (await a.settings()).latency[y.publicKey]).toBe(0);
  expect((await raw(route + 't=caps')).status).toBe(503);
  await b.start();
  await b.auth(false);
  await a.online(y.publicKey);
  expect((await b.settings()).local).toEqual(feeds);
  await a.stop();
  await a.start();
  await a.auth(false);
  await a.online(y.publicKey);
  expect((await raw(route + 't=search')).status).toBe(200);
  expect((await raw(link)).status).toBe(404);
  expect(left.entries()).toHaveLength(1);
});
