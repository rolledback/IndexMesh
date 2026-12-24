import { expect, test } from 'vitest';
import { indexer } from '../../helpers/indexer';
import { prowlarr } from '../../helpers/prowlarr';
import { instance, pair, peer } from '../../helpers/server';
import { raw } from '../../helpers/http';
import { nzb } from '../../helpers/fixtures';
import { elements, one, parseXml, newznab } from '../../helpers/xml';
import { assertPage, assertQuery } from '../../helpers/assertions';

test('daily and prefixed TV filters select only the requested episode in both modes', async () => {
  const alice = await indexer('aurora', 'daily', 'ember'),
    bob = await indexer('aurora', 'daily', 'ember'),
    other = await indexer('daily');
  const left = await prowlarr(alice.entry(3, 'Local TV')),
    right = await prowlarr(bob.entry(8, 'Remote TV'), other.entry(9, 'Other TV'));
  const { a, b, x, y, feeds } = await pair(left, right);
  x.peers[0].selected = [feeds[0].id];
  y.peers[0].selected = ['basic'];
  await a.save(x);
  await b.save(y);
  for (const [client, provider, id, basic] of [
    [left, right, 8, false],
    [right, left, 3, true],
  ] as const) {
    const search = async (season: string, ep: string, tvdbid: string, ...hits: string[]) => {
      const params = { t: 'tvsearch', season, ep, tvdbid, offset: '0', limit: '10' };
      const response = await raw(client.local() + new URLSearchParams(params));
      const items = assertPage(response, 0, ...hits);
      assertQuery(provider, id, {
        ...params,
        season: season === 'S01' ? '1' : season,
        limit: basic ? '100' : '10',
      });
      if (hits.length) expect((await raw(items[0].link)).body).toEqual(nzb(hits[0]));
    };
    await search('2026', '03/10', '5118', 'daily');
    await search('2026', '03/11', '5118');
    await search('S01', '2', '7111', 'aurora');
    await search('S01', '3', '7111');
  }
  other.expectCalls('tvsearch', 0);
  other.expectCalls('get', 0);
});

test('one dialer, two directions, single-source routing, exact bytes and immediate revocation', async () => {
  const local = await indexer('ember'),
    geek = await indexer('aurora', 'harbor'),
    slug = await indexer('smaller'),
    hidden = await indexer('private');
  const left = await prowlarr(local.entry(9, 'Local')),
    right = await prowlarr(
      geek.entry(1, 'NZBGeek'),
      slug.entry(2, 'DrunkenSlug'),
      hidden.entry(3, 'Private'),
    );
  const { a, b, x, y, feeds, relay } = await pair(left, right);
  expect(feeds.map((f) => f.name)).toEqual(['NZBGeek', 'DrunkenSlug']);
  x.peers[0].selected = [feeds[0].id];
  y.peers[0].selected = ['basic'];
  await Promise.all([a.save(x), b.save(y)]);
  expect(relay.attempts()).toBe(1);
  expect(left.entries().map((e) => e.name)).toEqual(['NZBGeek (IndexMesh - Bob)']);
  expect(right.entries()[0].name).toBe('Combined feed (IndexMesh - Alice)');
  const [tv, movie, reverse] = await Promise.all([
    raw(left.local() + 't=tvsearch&cat=5000&season=1&ep=2&tvdbid=7111&minsize=200&extended=1'),
    raw(left.local() + 't=movie&imdbid=tt0123456&tmdbid=8123&year=2025'),
    raw(right.local() + 't=search&q=ember'),
  ]);
  assertPage(reverse, 0, 'ember');
  assertQuery(left, 9, { t: 'search', q: 'ember', offset: '0', limit: '100' });
  assertPage(movie, 0, 'harbor');
  assertQuery(right, 1, { t: 'movie', imdbid: 'tt0123456', tmdbid: '8123', year: '2025' });
  const [{ link }] = assertPage(tv, 0, 'aurora');
  assertQuery(right, 1, {
    t: 'tvsearch',
    cat: '5000',
    season: '1',
    ep: '2',
    tvdbid: '7111',
    minsize: '200',
    extended: '1',
  });
  expect(link.startsWith(a.local + left.entries()[0].path + '?')).toBe(true);
  for (const secret of [
    geek.url,
    geek.key,
    right.key,
    right.url,
    left.key,
    left.entries()[0].key,
    'peer.invalid',
    'private-provider-error',
  ])
    expect(tv.body.toString()).not.toContain(secret);
  expect((await raw(link)).body).toEqual(nzb('aurora'));
  const proxied = await left.query(left.entries()[0].id, 't=search&q=Aurora');
  const grab = await raw(elements(parseXml(proxied.body), 'link')[0].textContent!);
  expect(grab.status).toBe(301);
  expect((await raw(grab.headers.location!)).body).toEqual(nzb('aurora'));
  expect(geek.calls('tvsearch')[0].params.has('indexer')).toBe(false);
  geek.expectCalls('get', 2);
  slug.expectCalls('search', 0);
  hidden.expectCalls('search', 0);
  right.expectIDs('tvsearch', 1);
  right.expectIDs('download', 1, 1);
  const s = await b.settings();
  s.peers[0].shared = [];
  await b.save(s);
  expect((await raw(link)).status).toBe(403);
  expect((await raw(left.local() + 't=search')).status).toBe(403);
  expect((await raw(right.local() + 't=search')).status).toBe(200);
  const after = await a.settings('catalog', { key: y.publicKey });
  expect(after.catalog[y.publicKey]).toEqual([]);
  expect(left.entries()).toEqual([]);
  expect((await raw(link)).status).toBe(404);
  geek.expectCalls('get', 2);
});

test('Basic counts raw pages before merging, maintains offsets and rejects ambiguous continuations', async () => {
  const first = await indexer('aurora', 'ember'),
    second = await indexer('aurora', 'harbor');
  const left = await prowlarr(first.entry(1, 'One'), second.entry(2, 'Two')),
    right = await prowlarr();
  const { b, y } = await pair(left, right);
  y.peers[0].selected = ['basic'];
  await b.save(y);
  const page = async (offset: number, q = '') =>
    raw(right.local() + `t=search&offset=${offset}&limit=1&q=${q}`);
  const titles = (body: Buffer) => elements(parseXml(body), 'item').map((i) => one(i, 'title').textContent);
  const [movie] = assertPage(await page(0), 0, 'harbor');
  for (const r of await Promise.all([page(1), page(1)])) {
    const [series] = assertPage(r, 1, 'aurora');
    expect(series.guid).not.toBe(movie.guid);
    expect((await raw(series.link)).body).toEqual(nzb('aurora'));
  }
  assertPage(await page(2), 2, 'ember');
  assertPage(await page(3), 3);
  expect((await page(2, 'new')).status).toBe(200);
  second.fail('search', 'error');
  expect(titles((await page(0, 'a')).body)[0]).toContain('Aurora');
  expect((await page(1, 'a')).status).toBe(502);
  second.fail('search');
  expect(titles((await page(0, 'a')).body)[0]).toContain('Harbor');
  expect((await page(1, 'a')).status).toBe(502);
  expect(
    one(one(parseXml((await page(0, 'absent')).body), 'channel'), 'response', newznab).getAttribute('total'),
  ).toBe('0');
});

test('a third peer with the same indexer label is isolated and imports are not re-shared', async () => {
  const geek = await indexer('aurora'),
    second = await indexer('ember'),
    left = await prowlarr(),
    right = await prowlarr(geek.entry(1, 'Same'));
  const { a, b, x, y, feeds, relay } = await pair(left, right);
  const third = await instance(),
    registry = await prowlarr(second.entry(1, 'Same'));
  const z = await third.configure(registry);
  x.peers.push({ ...peer(z.publicKey, '', 'Carol'), from: 'Extended', to: 'Extended' });
  await a.save(x);
  z.peers = [
    {
      ...peer(x.publicKey, relay.endpoint, 'Alice'),
      from: 'Extended',
      to: 'Extended',
      shared: [z.local[0].id],
    },
  ];
  await third.save(z);
  await a.online(z.publicKey);
  const saved = await a.settings('catalog', { key: z.publicKey });
  saved.peers[0].selected = [feeds[0].id];
  saved.peers[1].selected = [z.local[0].id];
  await a.save(saved);
  expect(left.entries().map((e) => e.name)).toEqual(['Same (IndexMesh - Bob)', 'Same (IndexMesh - Carol)']);
  const before = second.calls('search').length;
  const first = await raw(left.local() + 't=search&q=Aurora');
  const [release] = assertPage(first, 0, 'aurora');
  second.expectCalls('search', before);
  const link = new URL(release.link);
  link.pathname = left.entries()[1].path;
  expect((await raw(link.href)).status).toBe(403);
  expect((await a.settings('refresh', {})).local).toEqual([]);
  expect((await third.settings('catalog', { key: x.publicKey })).catalog[x.publicKey]).toEqual([]);
  await b.stop();
  await expect.poll(async () => (await a.settings()).latency[y.publicKey]).toBe(0);
  expect((await raw(left.local() + 't=search')).status).toBe(503);
  assertPage(await raw(left.local(1) + 't=search'), 0, 'ember');
  second.expectCalls('search', before + 1);
  second.expectCalls('get', 0);
});

test('simultaneous searches respect stream budgets, abort on disconnect and never replay', async () => {
  const i = await indexer('aurora'),
    left = await prowlarr(),
    right = await prowlarr(i.entry(1, 'One'));
  const { a, x, y, feeds, relay } = await pair(left, right);
  x.peers[0].selected = [feeds[0].id];
  await a.save(x);
  const search = (q: string) => raw(left.local() + 't=search&q=' + q);
  const baseline = i.calls('search').length;
  const queries = () =>
    i
      .calls('search')
      .slice(baseline)
      .map((call) => call.params.get('q'));
  const hold = i.hold('search');
  const requests = Array.from({ length: 17 }, async (_, n) => {
    const q = `batch-${n}`;
    return { q, reply: await search(q) };
  });
  const [rejected] = await Promise.all([Promise.race(requests), hold.wait()]);
  expect(rejected.reply.status).toBe(503);
  expect(parseXml(rejected.reply.body).getAttribute('code')).toBe('900');
  hold.release();
  const admitted = (await Promise.all(requests)).filter(({ reply }) => reply.status === 200);
  expect(admitted).toHaveLength(16);
  for (const { reply } of admitted) assertPage(reply, 0);
  const successful = admitted.map(({ q }) => q).sort();
  expect(queries().sort()).toEqual(successful);

  const blocked = i.hold('search');
  const interrupted = search('interrupted');
  await blocked.wait();
  const before = relay.attempts();
  relay.drop();
  expect([502, 503]).toContain((await interrupted).status);
  blocked.release();
  await expect.poll(relay.attempts, { timeout: 5000 }).toBeGreaterThan(before);
  await a.online(y.publicKey);
  assertPage(await search('Aurora'), 0, 'aurora');
  expect(queries().sort()).toEqual([...successful, 'interrupted', 'Aurora'].sort());
});
