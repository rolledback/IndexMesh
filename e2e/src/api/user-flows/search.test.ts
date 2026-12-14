import { expect, test } from 'vitest';
import { expectError, expectFile, expectPage, expectStatus } from '../../helpers/assertions';
import { fixture, type Fixture } from '../../helpers/fixtures';
import { listen, raw } from '../../helpers/http';
import { indexer } from '../../helpers/indexer';
import { prowlarr } from '../../helpers/prowlarr';
import { instance, type Instance } from '../../helpers/server';
import { pair, routes } from '../../helpers/topology';
import { tunnelServer } from '../../helpers/wireguard';
import { elements, newznab, one, parseXml } from '../../helpers/xml';

test.each(routes)(
  'Prowlarr age and 64-bit size bounds are inclusive and forwarded intact: $name',
  async (route) => {
    const a = await instance();
    const owner = await instance();
    const idx = await indexer('harbor', 'aurora', 'ember');
    const p = await prowlarr(idx.entry(7, 'shared'));
    await owner.connect(p);
    await route.pair(a, owner, 7);

    // At the mock's fixed time, Harbor is one day old and 4 GiB, Aurora two days old, Ember four.
    const cases: [string, string[]][] = [
      ['t=search&extended=1&minage=1&minsize=1048576&maxsize=4294967296', ['harbor', 'aurora', 'ember']],
      ['t=search&minage=2&maxage=2', ['aurora']],
      ['t=tvsearch&cat=5000&minage=3', ['ember']],
      ['t=tvsearch&cat=5000&maxage=1', []],
      ['t=movie&imdbid=tt0123456&minsize=4294967296&maxsize=4294967296', ['harbor']],
      ['t=movie&imdbid=tt0123456&maxsize=4294967295', []],
      ['t=search&minsize=4294967297', []],
      ['t=search&q=Aurora&minage=0&maxage=0&minsize=0&maxsize=0', ['aurora']],
      ['t=search&minage=1&maxage=2147483647&minsize=4294967296&maxsize=9223372036854775807', ['harbor']],
    ];
    for (const [query, ids] of cases) {
      const params = new URLSearchParams(query);
      const op = params.get('t')!;
      const before = p.calls(op).length;
      expectPage(await a.query(query), ids);
      for (const calls of [p.calls(op), idx.calls(op)]) {
        expect(calls.length, query).toBe(before + 1);
        for (const [name, value] of params) expect(calls[before].params.getAll(name), query).toEqual([value]);
      }
    }
  },
);

function recent(count: number) {
  const newest = Date.parse('2026-03-11T00:00:00Z');
  return Array.from({ length: count }, (_, i) => ({
    ...fixture('aurora'),
    Date: new Date(newest - i * 1000).toISOString(),
    Title: `Recent-${String(i).padStart(3, '0')}`,
  }));
}

test.each(routes.slice(0, 2))('sequential and direct pages cross a source boundary: $name', async (route) => {
  const a = await instance();
  const owner = await instance();
  const idx = await indexer('ember');
  const first = recent(100);
  idx.releases.unshift(...first, first[99]);
  await owner.connect(await prowlarr(idx.entry(7, 'large catalog')));
  await route.pair(a, owner, 7);
  const query = (offset: number) => a.query(`t=tvsearch&cat=5000&extended=1&offset=${offset}`);
  const reply = await query(0);
  expectStatus(reply, 200);
  const channel = one(parseXml(reply.body), 'channel');
  expect(Number(one(channel, 'response', newznab).getAttribute('total'))).toBeGreaterThan(100);
  expect(elements(channel, 'item').map((item) => one(item, 'title').textContent)).toEqual(
    first.map((f) => f.Title),
  );
  idx.expectCalls('tvsearch', 1);
  const [last] = expectPage(await query(100), ['ember'], 100, 101);
  expectFile(await raw(last.link), 'ember');
  const offsets = () => idx.calls('tvsearch').map(({ params }) => params.get('offset'));
  expect(offsets()).toEqual(['0', '100']);
  const [again] = expectPage(await query(100), ['ember'], 100, 101);
  expect(again.guid).toBe(last.guid);
  expect(offsets()).toEqual(['0', '100', '0', '100']);
  for (const { params } of idx.calls('tvsearch')) {
    expect(params.get('limit')).toBe('100');
    expect(params.get('cat')).toBe('5000');
    expect(params.get('extended')).toBe('1');
  }
});

test('merge across pages keeps a partially consumed source and skips an exhausted one', async () => {
  const a = await instance();
  const owner = await instance();
  const many = await indexer('aurora', 'ember');
  many.releases.unshift(...recent(99));
  const few = await indexer('private', 'alternate', 'ember');
  const done = await indexer('private');
  await owner.connect(await prowlarr(many.entry(1, 'many'), few.entry(2, 'few'), done.entry(3, 'done')));
  await pair(a, owner, 1, 2, 3);
  const first = await a.query('t=search');
  expectStatus(first, 200);
  const titles = elements(parseXml(first.body), 'item').map((item) => one(item, 'title').textContent);
  expect(titles).toEqual([fixture('private').Title, ...recent(99).map((r) => r.Title)]);
  const rest = expectPage(await a.query('t=search&offset=100'), ['aurora', 'alternate', 'ember'], 100, 103);
  for (const [i, id] of ['aurora', 'alternate', 'ember'].entries()) expectFile(await raw(rest[i].link), id);
  done.expectCalls('search', 1);
  many.expectCalls('get', 2);
  few.expectCalls('get', 1);
});

async function pagedRelay(a: Instance, results: Fixture[]) {
  const ip = '172.30.0.21';
  const calls: number[] = [];
  const relayState = { calls, wrongOffset: false, total: results.length };
  const relay = await listen(async (req, res) => {
    const params = new URL(req.url!, `http://${ip}`).searchParams;
    expect(params.get('limit')).toBe('100');
    const offset = Number(params.get('offset'));
    calls.push(offset);
    const items = results.slice(offset, offset + 100).map((f, index) => {
      return `<item><title>${f.Title}</title><pubDate>${new Date(f.Date).toUTCString()}</pubDate>
        <guid isPermaLink="true">http://${ip}/x/guid</guid><comments>http://${ip}/x/comments</comments>
        <link>http://${ip}:80/api?t=get&amp;id=token-${offset + index}</link><size>${f.Size}</size>
        <category>${f.Category}</category>
        ${f.TVDB ? `<newznab:attr name="tvdbid" value="${f.TVDB}"/>` : ''}
        ${f.IMDB ? `<newznab:attr name="imdb" value="${f.IMDB}"/>` : ''}
        <newznab:attr name="files" value="6"/></item>`;
    });
    res.end(`<rss xmlns:newznab="${newznab}"><channel>
      <newznab:response offset="${relayState.wrongOffset ? 0 : offset}" total="${relayState.total}"/>
      ${items.join('')}</channel></rss>`);
  });
  await a.share(await tunnelServer(a, relay, ip, 80));
  return relayState;
}

test('a merged relay returns all 2,417 releases in order without replaying pages', async () => {
  const a = await instance();
  const releases = recent(2417);
  const relay = await pagedRelay(a, releases);
  relay.total = 26_000_000;
  const titles: string[] = [];
  for (let offset = 0; offset < releases.length; offset += 100) {
    const reply = await a.query(`t=search&offset=${offset}`);
    expectStatus(reply, 200);
    const channel = one(parseXml(reply.body), 'channel');
    const meta = one(channel, 'response', newznab);
    expect(Number(meta.getAttribute('offset'))).toBe(offset);
    titles.push(...elements(channel, 'item').map((item) => one(item, 'title').textContent!));
    const total = Number(meta.getAttribute('total'));
    if (titles.length < releases.length) expect(total).toBeGreaterThan(titles.length);
    else expect(total).toBe(releases.length);
  }
  expect(titles).toEqual(releases.map((f) => f.Title));
  expect(relay.calls).toEqual(Array.from({ length: 25 }, (_, i) => i * 100));
});

test('a full peer page continues past an underestimated total until an empty page', async () => {
  const a = await instance();
  const relay = await pagedRelay(a, recent(200));
  relay.total = 100;
  expectPage(await a.query('t=search&offset=200'), [], 200, 200);
  expect(relay.calls).toEqual([0, 100, 200]);
});

test('probing past an exactly full merged page does not restart exhausted indexers', async () => {
  const a = await instance();
  const owner = await instance();
  const first = await indexer();
  first.releases.push(...recent(99));
  const second = await indexer('ember');
  await owner.connect(await prowlarr(first.entry(1, 'first'), second.entry(2, 'second')));
  await pair(a, owner, 1, 2);
  const page = await a.query('t=search');
  expectStatus(page, 200);
  expect(elements(parseXml(page.body), 'item')).toHaveLength(100);
  expectPage(await a.query('t=search&offset=100'), [], 100, 100);
  first.expectCalls('search', 1);
  second.expectCalls('search', 1);
});

test('a newer release on a later relay page stays on that page when jumping directly', async () => {
  const a = await instance();
  const relay = await pagedRelay(a, [...recent(100), fixture('ember'), fixture('private')]);
  const first = await a.query('t=search');
  expectStatus(first, 200);
  expect(elements(parseXml(first.body), 'item')).toHaveLength(100);
  const query = () => a.query('t=search&offset=100');
  expectPage(await query(), ['private', 'ember'], 100, 102);
  expectPage(await query(), ['private', 'ember'], 100, 102);
  expect(relay.calls).toEqual([0, 100, 0, 100]);
});

test('a duplicate before an out-of-order page preserves the same merge across two peers', async () => {
  const a = await instance();
  const owner = await instance();
  const idx = await indexer('aurora', 'ember');
  idx.releases.unshift(...recent(99));
  await owner.connect(await prowlarr(idx.entry(7, 'shared')));
  await owner.share(a.peer('caller', 7));

  const olderCopy = { ...fixture('aurora'), Date: '2026-03-07' };
  await pagedRelay(a, [...recent(99), olderCopy, fixture('private')]);
  await a.share(owner.peer('owner'), ...(await a.settings()).peers);
  const first = await a.query('t=search');
  expectStatus(first, 200);
  expect(elements(parseXml(first.body), 'item')).toHaveLength(100);
  const query = () => a.query('t=search&offset=100');
  expectPage(await query(), ['ember', 'private'], 100, 102);
  expectPage(await query(), ['ember', 'private'], 100, 102);
});

test('relay pages advance by raw count, deduplicate tokens and validate every offset', async () => {
  const a = await instance();
  const first = recent(99);
  const relay = await pagedRelay(a, [...first, first[98], first[98], fixture('ember')]);
  relay.wrongOffset = true;
  expectError(await a.query('t=search&offset=99'), 502, 900);
  relay.wrongOffset = false;
  relay.total = 2417;
  expectPage(await a.query('t=search&offset=99'), ['ember'], 99, 100);
  expect(relay.calls).toEqual([0, 100, 0, 100]);
});

test('small client pages preserve the snapshot until a fresh offset-zero query', async () => {
  const a = await instance();
  const releases = [fixture('aurora'), fixture('aurora'), fixture('ember')];
  const relay = await pagedRelay(a, releases);
  relay.total = 1;
  expectPage(await a.query('t=search&limit=1'), ['aurora'], 0, 2);
  releases.splice(0, 3, fixture('alternate'));
  expectPage(await a.query('t=search&limit=1&offset=1'), ['ember'], 1, 2);
  expect(relay.calls).toEqual([0]);
  expectPage(await a.query('t=search&limit=1'), ['alternate']);
  releases.length = 0;
  expectPage(await a.query('t=search'), []);
  expect(relay.calls).toEqual([0, 0, 0]);
});

test('a continuation cannot cross search filters or a change of peer settings', async () => {
  const a = await instance();
  const owner = await instance();
  const idx = await indexer('aurora', 'ember');
  await owner.connect(await prowlarr(idx.entry(7, 'shared')));
  await pair(a, owner, 7);
  expectPage(await a.query('t=search&limit=1'), ['aurora'], 0, 2);
  expectPage(await a.query('t=search&q=Aurora&offset=1'), [], 1, 1);
  idx.releases.splice(0, 2, fixture('private'), fixture('alternate'));
  await a.share(owner.peer('renamed'));
  const [newHit] = expectPage(await a.query('t=search&offset=1'), ['alternate'], 1, 2);
  expectFile(await raw(newHit.link), 'alternate');
  idx.expectCalls('search', 3);
});

test('a huge offset cannot force an unbounded scan of a large relay', async () => {
  const a = await instance();
  const { calls } = await pagedRelay(a, recent(3300));
  expectPage(await a.query('t=search&offset=2147483647'), [], 2147483647, 3200);
  expect(calls).toEqual(Array.from({ length: 32 }, (_, i) => i * 100));
});

test('a source without metadata that repeats a full page cannot loop on a deep offset', async () => {
  const a = await instance();
  const owner = await instance();
  const idx = await indexer();
  idx.releases.push(...recent(100), ...recent(100), ...recent(100));
  await owner.connect(await prowlarr(idx.entry(7, 'repeating')));
  await pair(a, owner, 7);
  expectPage(await a.query('t=search&offset=2147483647'), [], 2147483647, 100);
  idx.expectCalls('search', 2);
});
