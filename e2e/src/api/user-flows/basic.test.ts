import { test, expect } from 'vitest';
import { pair } from '../../helpers/server';
import { indexer } from '../../helpers/indexer';
import { prowlarr } from '../../helpers/prowlarr';
import { elements, one, parseXml } from '../../helpers/xml';
import { raw } from '../../helpers/http';
import { fixture, nzb } from '../../helpers/fixtures';
import { assertPage, assertQuery } from '../../helpers/assertions';

test('unchanged Basic snapshots survive repeated and differently sized prefixes and deep pages', async () => {
  const source = await indexer('harbor', 'aurora', 'ember');
  const left = await prowlarr(source.entry(1, 'One')),
    right = await prowlarr();
  const { b, y } = await pair(left, right);
  y.peers[0].selected = ['basic'];
  await b.save(y);
  const page = (offset: number, limit = 1, flag = 0) =>
    raw(right.local() + `t=search&offset=${offset}&limit=${limit}&extended=${flag}`);
  for (let attempt = 0; attempt < 10; attempt++) {
    assertPage(await page(0), 0, 'harbor');
    assertPage(await page(1), 1, 'aurora');
  }
  const releases = Array.from({ length: 3201 }, (_, i) => ({
    ...fixture('ember'),
    Title: `Item${String(i).padStart(5, '0')}`,
  }));
  source.releases.splice(0, source.releases.length, ...releases);
  for (let size = 1; size < 8; size++)
    expect(elements(parseXml((await page(0, size, 1)).body), 'item')).toHaveLength(size);
  const titles = async (offset: number, limit: number) => {
    const r = await page(offset, limit, 1);
    expect(r.status).toBe(200);
    return elements(parseXml(r.body), 'item').map((i) => one(i, 'title').textContent);
  };
  expect(await titles(1, 1)).toEqual([releases[1].Title]);
  for (let offset = 0; offset < releases.length; offset += 100) {
    expect(await titles(offset, 100)).toEqual(releases.slice(offset, offset + 100).map((f) => f.Title));
  }
  expect(await titles(1, 1)).toEqual([releases[1].Title]);
});

test('same title with distinct sizes, age bounds and scoped filters survive both modes', async () => {
  const first = await indexer('aurora', 'alternate', 'smaller', 'ember', 'harbor'),
    second = await indexer('aurora', 'alternate', 'smaller', 'ember', 'harbor');
  const left = await prowlarr(first.entry(5, 'One')),
    right = await prowlarr(second.entry(8, 'Two'));
  const { a, b, x, y, feeds } = await pair(left, right);
  x.peers[0].selected = [feeds[0].id];
  y.peers[0].selected = ['basic'];
  await a.save(x);
  await b.save(y);
  const filters = {
    t: 'tvsearch',
    q: 'Aurora',
    cat: '5000',
    tvdbid: '7111',
    season: '1',
    ep: '2',
    extended: '1',
    minage: '2',
    maxage: '2',
    minsize: '104857601',
    maxsize: '104857602',
  };
  for (const [client, provider, id, basic] of [
    [left, right, 8, false],
    [right, left, 5, true],
  ] as const) {
    const params = { ...filters, limit: '2', offset: '0' };
    const result = await raw(client.local() + new URLSearchParams(params));
    const items = assertPage(result, 0, 'aurora', 'alternate');
    assertQuery(provider, id, { ...params, limit: basic ? '100' : '2' });
    for (const [i, release] of ['aurora', 'alternate'].entries())
      expect((await raw(items[i].link)).body).toEqual(nzb(release));
    const wrong = { ...params, ep: '3' };
    assertPage(await raw(client.local() + new URLSearchParams(wrong)), 0);
    assertQuery(provider, id, { ...wrong, limit: basic ? '100' : '2' });
  }
});

test('only conflicting continuations fail, not independent offsets, recovery or changes beyond the requested page', async () => {
  const i = await indexer('harbor', 'aurora', 'ember'),
    left = await prowlarr(i.entry(1, 'TV')),
    right = await prowlarr();
  const { b, y } = await pair(left, right);
  y.peers[0].selected = ['basic'];
  await b.save(y);
  const page = (offset: number, filter: string) =>
    raw(right.local() + `t=search&limit=1&offset=${offset}&${filter}`);
  const read = async (offset: number, filter: string) => {
    const res = await page(offset, filter);
    expect(res.status).toBe(200);
    return elements(parseXml(res.body), 'item').map((item) => one(item, 'title').textContent);
  };
  expect(await read(2, 'extended=1')).toEqual([fixture('ember').Title]);
  i.fail('search', 'error');
  expect((await page(0, 'cat=5000')).status).toBe(502);
  i.fail('search');
  expect(await read(0, 'cat=5000')).toEqual([fixture('aurora').Title]);
  expect(await read(1, 'cat=5000')).toEqual([fixture('ember').Title]);
  const original = i.releases.splice(0);
  expect(await read(0, 'q=E')).toEqual([]);
  i.releases.push(...original);
  expect(await read(0, 'q=E')).toHaveLength(1);
  expect(await read(1, 'q=E')).toHaveLength(1);
  const first = await read(0, 'extended=0');
  i.releases.pop();
  expect(await read(0, 'extended=0')).toEqual(first);
  for (const r of await Promise.all([read(1, 'extended=0'), read(1, 'extended=0')]))
    expect(r).toEqual([fixture('aurora').Title]);
  const conflict = await page(2, 'extended=0');
  expect(conflict.status).toBe(502);
  expect(parseXml(conflict.body).getAttribute('code')).toBe('900');
  expect(await read(1, 'extended=0')).toEqual([fixture('aurora').Title]);
});

test('Basic capabilities follow granted sources and honor lower paging limits even during partial failure', async () => {
  const tv = await indexer('aurora', 'ember'),
    movies = await indexer('harbor'),
    left = await prowlarr(tv.entry(1, 'TV'), movies.entry(2, 'Movies')),
    right = await prowlarr();
  tv.caps = tv.caps.replace('default="100" max="100"', 'default="1" max="1"');
  movies.caps =
    '<caps><searching><search available="yes" supportedParams="q"/><movie-search available="yes" supportedParams="q,imdbid,unknown"/></searching><categories><category id="2000" name="Movies"/></categories></caps>';
  const { a, b, x, y } = await pair(left, right);
  y.peers[0].selected = ['basic'];
  await b.save(y);
  const caps = async () => parseXml((await raw(right.local() + 't=caps')).body);
  const both = await caps();
  expect(elements(both, 'category').map((e) => e.getAttribute('id'))).toEqual(['5000', '2000']);
  expect(one(both, 'limits').getAttribute('max')).toBe('1');
  expect(elements(both, 'movie-search')[0].getAttribute('supportedParams')).toBe('q,imdbid');
  movies.fail('caps', 'http');
  expect(elements(await caps(), 'category').map((e) => e.getAttribute('id'))).toEqual(['5000']);
  const page = async (offset: number) =>
    elements(parseXml((await raw(right.local() + 't=search&q=&offset=' + offset)).body), 'item');
  expect(await page(0)).toHaveLength(1);
  expect(one((await page(1))[0], 'title').textContent).toBe(fixture('ember').Title);
  expect(tv.calls('search').at(-1)!.params.get('limit')).toBe('1');
  tv.fail('caps', 'http');
  expect((await raw(right.local() + 't=caps')).status).toBe(502);
  tv.fail('caps');
  movies.fail('caps');
  const s = await a.settings();
  s.peers[0].shared = [x.local[0].id];
  await a.save(s);
  const before = movies.calls('caps').length;
  expect(elements(await caps(), 'movie-search')).toHaveLength(0);
  expect(movies.calls('caps')).toHaveLength(before);
});
