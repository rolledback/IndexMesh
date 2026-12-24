import { expect, test } from 'vitest';
import { indexer } from '../../helpers/indexer';
import { prowlarr } from '../../helpers/prowlarr';
import { pair } from '../../helpers/server';
import { raw, InterruptedStream } from '../../helpers/http';
import { elements, parseXml, one, setLink, newznab } from '../../helpers/xml';
import { nzb } from '../../helpers/fixtures';
import { assertPage, assertQuery } from '../../helpers/assertions';

test('Extended keeps duplicates and offsets; errors and incomplete streams are not successful empty responses', async () => {
  const i = await indexer('aurora', 'aurora', 'harbor'),
    j = await indexer('smaller'),
    left = await prowlarr(),
    entry = i.entry(1, 'First'),
    right = await prowlarr(entry, j.entry(2, 'Second'));
  const { a, b, x, feeds } = await pair(left, right);
  x.peers[0].selected = feeds.map((f) => f.id);
  await a.save(x);
  const url = left.local(),
    other = left.local(1);
  expect(new URL(url).pathname).not.toBe(new URL(other).pathname);
  const caps = (await raw(url + 't=caps')).body.toString();
  expect(caps).toContain('tvdbid,season,ep');
  expect(caps).not.toContain('private.invalid');
  const original = i.caps;
  i.caps = original.replace('default="100" max="100"', 'default="10" max="25"');
  expect((await raw(url + 't=caps')).body.toString()).toContain('default="10" max="25"');
  i.caps = original.replace('default="100" max="100"', 'max="500"');
  expect((await raw(url + 't=caps')).body.toString()).toContain('default="100" max="100"');
  i.caps = original.replace('q,cat', 'http://private.invalid');
  expect((await raw(url + 't=caps')).status).toBe(502);
  i.caps = original;
  const query = () => raw(url + 't=search&q=private-query');
  expect(elements(parseXml((await query()).body), 'item')).toHaveLength(0);
  const duplicatePage = await raw(url + 't=search&limit=2');
  assertPage(duplicatePage, 0, 'aurora', 'aurora');
  assertQuery(right, 1, { t: 'search', limit: '2' });
  const first = parseXml(duplicatePage.body);
  expect(elements(first, 'response', newznab)[0].getAttribute('total')).toBe('3');
  const second = await raw(url + 't=search&offset=2&limit=2');
  const [movie] = assertPage(second, 2, 'harbor');
  assertQuery(right, 1, { t: 'search', offset: '2', limit: '2' });
  expect((await raw(movie.link)).body).toEqual(nzb('harbor'));
  const link = elements(first, 'link')[0].textContent!;
  expect((await raw(other + 't=get&id=' + new URL(link).searchParams.get('id'))).status).toBe(403);
  j.expectCalls('get', 0);
  for (const problem of [
    'error',
    'malformed',
    'invalid',
    'http',
    'redirect',
    'truncated',
    'login page',
  ] as const) {
    right.fail('search', problem);
    const result = await query();
    expect(result.status).toBe(502);
    expect(result.body.toString()).not.toContain('private-provider-error');
  }
  right.fail('search');
  for (const problem of ['error', 'http', 'malformed'] as const) {
    right.fail('caps', problem);
    expect((await raw(url + 't=caps')).status).toBe(502);
  }
  right.fail('caps');
  for (const bad of [
    right.url + '/2/download',
    right.url + '/1/not-download',
    i.url + '/api',
    'https://peer.invalid/api',
  ]) {
    entry.editFeed = (c) => setLink(one(c, 'item'), bad);
    expect((await raw(url + 't=search&q=Harbor')).status).toBe(502);
  }
  entry.editFeed = (c) => one(one(c, 'item'), 'enclosure').setAttribute('url', 'https://invalid.invalid/');
  expect((await raw(url + 't=search&q=Harbor')).status).toBe(502);
  delete entry.editFeed;
  entry.includeResponse = true;
  entry.editFeed = (c) => one(c, 'response', newznab).setAttribute('total', '3000000000');
  expect(
    elements(parseXml((await raw(url + 't=search')).body), 'response', newznab)[0].getAttribute('total'),
  ).toBe('3000000000');
  for (const change of ['date', 'extra', 'negative', 'offset', 'missing', 'duplicate']) {
    entry.editFeed = (c) => {
      const item = one(c, 'item'),
        meta = one(c, 'response', newznab);
      if (change === 'date') one(item, 'pubDate').textContent = 'bad';
      if (change === 'extra') item.appendChild(one(item, 'link').cloneNode(true));
      if (change === 'negative') meta.setAttribute('total', '-1');
      if (change === 'offset') meta.setAttribute('offset', '2');
      if (change === 'missing') meta.removeAttribute('offset');
      if (change === 'duplicate') c.appendChild(meta.cloneNode(true));
    };
    expect((await raw(url + 't=search&q=Harbor')).status).toBe(502);
  }
  entry.editFeed = (c) => {
    const item = one(c, 'item');
    item.removeChild(one(item, 'size'));
    c.removeChild(one(c, 'response', newznab));
  };
  expect((await raw(url + 't=search&q=Harbor&limit=1')).body.toString()).toContain('4294967296');
  delete entry.editFeed;
  for (const problem of ['http', 'missing location', 'error', 'login page'] as const) {
    right.fail('download', problem);
    expect((await raw(link)).status).toBe(502);
  }
  right.fail('download');
  for (const problem of ['http', 'error', 'missing location', 'login page'] as const) {
    i.fail('get', problem);
    expect((await raw(link)).status).toBe(502);
  }
  i.fail('get', 'truncated');
  await expect(raw(link)).rejects.toBeInstanceOf(InterruptedStream);
  i.fail('get');
  const good = await raw(link);
  expect(good.body).toEqual(nzb('aurora'));
  expect(good.headers['x-private']).toBeUndefined();
  expect(good.headers['content-disposition']).toBeUndefined();
  for (const secret of [right.key, i.key, left.entries()[0].key, link, 'private-query'])
    expect(a.logs + b.logs).not.toContain(secret);
});

test('Basic full duplicate page advances the raw offset and does not refetch on continuation', async () => {
  const i = await indexer(...Array<string>(100).fill('aurora'), 'ember'),
    left = await prowlarr(i.entry(1, 'One')),
    right = await prowlarr();
  const { b, y } = await pair(left, right);
  y.peers[0].selected = ['basic'];
  await b.save(y);
  const page = (n: number) => raw(right.local() + `t=search&q=ember&limit=1&offset=${n}`);
  const first = await raw(right.local() + 't=search&limit=1');
  const link = elements(parseXml(first.body), 'link')[0].textContent!;
  expect((await raw(link)).body).toEqual(nzb('aurora'));
  expect((await raw(right.local() + 't=search&limit=1&offset=1')).body.toString()).toContain('Ember');
  expect(i.calls('search').at(-1)!.params.get('offset')).toBe('100');
  i.fail('search', 'error');
  expect((await page(0)).status).toBe(502);
  i.fail('search');
  expect((await page(0)).body.toString()).toContain('Ember');
  for (let n = 0; n < 33; n++) expect((await raw(right.local() + 't=search&q=none' + n)).status).toBe(200);
  expect((await raw(right.local() + 't=search&limit=1&offset=1')).status).toBe(502);
});
