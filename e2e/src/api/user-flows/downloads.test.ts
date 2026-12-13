import { test, vi } from 'vitest';
import { expectError, expectFile, expectPage, expectPrivate } from '../../helpers/assertions';
import { raw } from '../../helpers/http';
import { indexer } from '../../helpers/indexer';
import { meshEntry, prowlarr } from '../../helpers/prowlarr';
import { instance } from '../../helpers/server';
import { pair, routes } from '../../helpers/topology';
import { elements, newznab, one } from '../../helpers/xml';

test('one peer searches only the shared indexer and streams the selected NZB without credentials', async () => {
  const a = await instance();
  const b = await instance();
  const own = await indexer('private');
  const shared = await indexer('aurora', 'harbor');
  const hidden = await indexer('ember');
  const pa = await prowlarr(own.entry(1, 'own'), await meshEntry(a, 2));
  const pb = await prowlarr(shared.entry(7, 'shared'), hidden.entry(8, 'not shared'), await meshEntry(b, 9));
  await a.connect(pa);
  await b.connect(pb);
  await pair(a, b, 7);

  const response = await a.query('t=search&q=Aurora&cat=5000&extended=1');
  const [hit] = expectPage(response, ['aurora']);
  const secrets = [
    await a.key(),
    await b.key(),
    pa.key,
    pb.key,
    pb.url,
    shared.key,
    shared.url,
    'coverurl',
    'private-provider-error',
  ];
  expectPrivate(response.body, ...secrets);
  const file = await raw(hit.link);
  expectFile(file, 'aurora');
  expectPrivate(JSON.stringify(file.headers), ...secrets);
  pa.expectIDs('search');
  pb.expectIDs('search', 7);
  pb.expectIDs('download', 7);
  own.expectCalls('search', 0);
  hidden.expectCalls('search', 0);
  shared.expectCalls('search', 1);
  shared.expectCalls('get', 1);
  expectPrivate(a.logs() + b.logs(), ...secrets);
});

test('alternate publication timezone, enclosure-only links and attribute-only sizes retain exact metadata', async () => {
  const a = await instance();
  const owner = await instance();
  const idx = await indexer('harbor', 'aurora');
  const src = idx.entry(7, 'shared');
  src.editFeed = (channel) => {
    const [movie, tv] = elements(channel, 'item');
    movie.removeChild(one(movie, 'size'));
    movie.removeChild(one(movie, 'link'));
    one(movie, 'pubDate').textContent = 'Tue, 10 Mar 2026 16:00:00 -08:00';
    const size = tv.ownerDocument!.createElementNS(newznab, 'newznab:attr');
    size.setAttribute('name', 'size');
    size.setAttribute('value', one(tv, 'size').textContent!);
    tv.appendChild(size);
    tv.removeChild(one(tv, 'size'));
    tv.removeChild(one(tv, 'category'));
    one(tv, 'enclosure').removeAttribute('length');
  };
  const p = await prowlarr(src);
  await owner.connect(p);
  await pair(a, owner, 7);
  const [movie, tv] = expectPage(await a.query('t=search'), ['harbor', 'aurora']);
  expectFile(await raw(movie.link), 'harbor');
  expectFile(await raw(tv.link), 'aurora');
  p.expectIDs('download', 7, 7);
  idx.expectCalls('get', 2);
});

test.each(routes)(
  'expiry at the owner invalidates old links and permits a fresh download: $name',
  async (route) => {
    const a = await instance();
    const owner = await instance('-download-ttl=3s');
    const idx = await indexer('harbor');
    await owner.connect(await prowlarr(idx.entry(7, 'shared')));
    await route.pair(a, owner, 7);
    const search = async () => expectPage(await a.query('t=search&q=Harbor'), ['harbor'])[0];
    const hit = await search();
    expectFile(await raw(hit.link), 'harbor');
    idx.expectCalls('get', 1);
    await vi.waitUntil(
      async () => {
        const reply = await raw(hit.link);
        if (reply.status === 200) {
          expectFile(reply, 'harbor');
          return false;
        }
        expectError(reply, 404, 300);
        return true;
      },
      { timeout: 9000, interval: 1000 },
    );
    const before = idx.calls('get').length;
    expectError(await raw(hit.link), 404, 300);
    idx.expectCalls('get', before);
    const fresh = await search();
    expectFile(await raw(fresh.link), 'harbor');
    expectError(await raw(hit.link), 404, 300);
    idx.expectCalls('get', before + 1);
  },
);
