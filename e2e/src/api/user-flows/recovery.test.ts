import { assert, expect, test } from 'vitest';
import { expectError, expectFile, expectPage, expectPrivate } from '../../helpers/assertions';
import { InterruptedStream, raw } from '../../helpers/http';
import { indexer } from '../../helpers/indexer';
import { prowlarr } from '../../helpers/prowlarr';
import { instance } from '../../helpers/server';
import { forward, pair, sharedSource } from '../../helpers/topology';
import { newznab, one } from '../../helpers/xml';

test('canceling a bounded search cancels all eight active sources and never starts the queued four', async () => {
  const a = await instance();
  const b = await instance();
  const blocked = await indexer('aurora');
  blocked.fail('search', 'timeout');
  const ids = Array.from({ length: 12 }, (_, i) => i + 1);
  const p = await prowlarr(...ids.map((id) => blocked.entry(id, `source ${id}`)));
  await b.connect(p);
  await pair(a, b, ...ids);
  const controller = new AbortController();
  const pending = a.query('t=search', controller.signal);
  await expect
    .poll(() => blocked.calls('search').length, { timeout: 5000, message: 'concurrent searches' })
    .toBe(8);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await expect.poll(() => blocked.canceled, { timeout: 5000, message: 'indexer cancellations' }).toBe(8);
  blocked.expectCalls('search', 8);
  expect(p.calls('search').length).toBe(8);
});

test('a slow local discovery does not block an authorized downstream search', async () => {
  const a = await instance();
  const b = await instance('-timeout=1500ms');
  const c = await instance();
  const local = await indexer('aurora');
  const p = await prowlarr(local.entry(7, 'local'));
  await b.connect(p);
  await c.connect(await prowlarr((await indexer('ember')).entry(8, 'remote')));
  await c.share(b.peer('B', 8));
  await b.share(forward(a, c, 7), c.peer('C'));
  await a.share(b.peer('B'));
  p.fail('discovery', 'timeout');
  expectPage(await a.query('t=search'), ['ember']);
  local.expectCalls('search', 0);
  p.fail('discovery');
  expectPage(await a.query('t=search'), ['aurora', 'ember']);
  local.expectCalls('search', 1);
});

test.each(['error', 'malformed', 'invalid', 'http', 'timeout'] as const)(
  'indexer search failure (%s) is not an empty feed and recovers on the next search',
  async (fault) => {
    const { a, idx, p, owner } = await sharedSource();
    idx.fail('search', fault);
    expectError(await a.query('t=search'), 502, 900);
    p.expectIDs('search', 7);
    p.expectIDs('download');
    idx.expectCalls('get', 0);
    idx.fail('search');
    expectPage(await a.query('t=search'), ['aurora']);
    expectPrivate(a.logs() + owner.logs(), idx.key, p.key, idx.url, p.url, 'private-provider-error');
  },
);

test('search, discovery and download failures do not leak credentials or invalidate a valid route', async () => {
  const { a, idx, p, owner } = await sharedSource();
  const [original] = expectPage(await a.query('t=search'), ['aurora']);
  for (const mode of ['error', 'redirect', 'http', 'truncated'] as const) {
    p.fail('search', mode);
    expectError(await a.query('t=search'), 502, 900);
  }
  p.fail('search');
  p.fail('discovery', 'malformed');
  expectError(await a.query('t=search'), 502, 900);
  expectError(await raw(original.link), 502, 900);
  p.expectIDs('download');
  p.fail('discovery');
  for (const mode of ['http', 'missing location', 'timeout'] as const) {
    p.fail('download', mode);
    expectError(await raw(original.link), 502, 900);
  }
  idx.expectCalls('get', 0);
  p.fail('download');
  for (const mode of ['http', 'error', 'login page', 'timeout'] as const) {
    idx.fail('get', mode);
    expectError(await raw(original.link), 502, 900);
  }
  idx.fail('get', 'truncated');
  const truncated = await raw(original.link).catch((error: unknown) => error);
  assert(truncated instanceof InterruptedStream, 'Expected an interrupted download, not a successful file');
  expect(truncated.received).toBeGreaterThan(0);
  expect(truncated.cause).toMatchObject({ code: 'ECONNRESET' });
  idx.fail('get');
  expectFile(await raw(original.link), 'aurora');
  idx.expectCalls('get', 6);
  expectPrivate(a.logs() + owner.logs(), idx.key, p.key, idx.url, p.url, 'private-provider-error');
});

test.each([
  'invalid publication date',
  'wrong page',
  'missing advertised results',
  'link to another indexer',
  'link bypasses Prowlarr',
  'credentials in title',
])('rejects an invalid source response: %s', async (problem) => {
  const { a, owner, idx, p } = await sharedSource();
  const src = idx.entry(7, 'shared');
  src.editFeed = (channel) => {
    const item = one(channel, 'item');
    switch (problem) {
      case 'invalid publication date':
        one(item, 'pubDate').textContent = 'unknown';
        break;
      case 'wrong page':
      case 'missing advertised results': {
        const wrongPage = problem === 'wrong page';
        const page = channel.ownerDocument!.createElementNS(newznab, 'newznab:response');
        page.setAttribute('offset', wrongPage ? '1' : '0');
        page.setAttribute('total', wrongPage ? '2' : '1');
        channel.appendChild(page);
        if (!wrongPage) channel.removeChild(item);
        break;
      }
      case 'link to another indexer':
        one(item, 'link').textContent = `${p.url}/8/download?link=private`;
        break;
      case 'link bypasses Prowlarr':
        one(item, 'link').textContent = `${idx.url}/api?t=get&apikey=${idx.key}`;
        break;
      case 'credentials in title':
        one(item, 'title').textContent = `release ${p.key}`;
    }
  };
  p.put(src);
  const reply = await a.query('t=search');
  expectError(reply, 502, 900);
  expectPrivate(reply.body + a.logs() + owner.logs(), p.url, p.key, idx.url, idx.key);
  p.expectIDs('download');
  idx.expectCalls('get', 0);
  p.put(idx.entry(7, 'shared'));
  expectPage(await a.query('t=search'), ['aurora']);
});

test('partial failures return usable matches; empty or unavailable survivors report an upstream error', async () => {
  const a = await instance('-timeout=2s');
  const b = await instance();
  const c = await instance();
  const good = await indexer('aurora');
  const bad = await indexer('harbor');
  const remote = await indexer('ember');
  const p = await prowlarr(good.entry(7, 'good'), bad.entry(8, 'bad'));
  await b.connect(p);
  await pair(a, b, 7, 8);
  bad.fail('search', 'error');
  expectPage(await a.query('t=search'), ['aurora']);
  await expect
    .poll(() => b.logs().includes('indexer 8 failed'), {
      message: 'owner reports the failed indexer',
      timeout: 3000,
    })
    .toBe(true);
  expectError(await a.query('t=search&q=unmatched'), 502, 900);
  good.fail('search', 'http');
  expectError(await a.query('t=search'), 502, 900);
  await c.connect(await prowlarr(remote.entry(2, 'remote')));
  await c.share(a.peer('A', 2));
  await a.share(b.peer('B'), c.peer('C'));
  expectPage(await a.query('t=search'), ['ember']);
  expectError(await a.query('t=search&q=unmatched'), 502, 900);
  await b.stop();
  expectPage(await a.query('t=search'), ['ember']);
  await c.stop();
  expectError(await a.query('t=search'), 502, 900);
  expectPrivate(a.logs() + b.logs(), p.key, good.key, bad.key, 'private-provider-error');
});
