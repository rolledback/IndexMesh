import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test, expect, inject, onTestFinished } from 'vitest';
import { instance, peer, proxy } from '../../helpers/server';
import { listen, raw } from '../../helpers/http';
import { indexer } from '../../helpers/indexer';
import { prowlarr } from '../../helpers/prowlarr';
import { parseXml, elements, one } from '../../helpers/xml';
import { nzb } from '../../helpers/fixtures';
import { assertQuery } from '../../helpers/assertions';

test('independent peer exchanges over a custom public path: literal requests, normalized UUIDs and constrained grab origins', async () => {
  const source = await indexer('aurora', 'daily');
  source.caps = source.caps.replace('q,cat', 'q,cat,author,artist,season') + '<!-- end -->';
  const prowl = await prowlarr(source.entry(1, 'TV'));
  const node = await instance(),
    relay = await proxy(node, '/peers/v2');
  const settings = await node.configure(prowl, relay.endpoint);
  const uuid = '34CE204D-5A47-479A-B1E7-871C7CC1AE36';
  let catalog = `<indexers><indexer id="${uuid}" name="Remote"/></indexers><!-- ok -->`;
  const grabs: URLSearchParams[] = [];
  let failGrab = false;
  const fixture = await listen(async (req, res) => {
    const params = new URL(req.url!, 'http://localhost').searchParams;
    const type = params.get('t');
    res.setHeader('Content-Type', 'application/xml');
    if (type === 'indexers') {
      res.end(catalog);
      return;
    }
    if (params.get('indexer')?.toUpperCase() !== uuid) throw Error('wrong selector');
    if (type === 'caps') {
      res.end(source.caps);
      return;
    }
    if (type === 'get') {
      grabs.push(params);
      if (failGrab) {
        res.end('<error code="900"/>');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/x-nzb' }).end(nzb('ember'));
      return;
    }
    const link = `https://peer.invalid/api?t=get&amp;indexer=${uuid}&amp;id=opaque%2F%3F`;
    const change = params.get('q');
    if (change === 'embedded-error') {
      res.end('<rss><channel><error code="900"/></channel></rss>');
      return;
    }
    const enclosure =
      change === 'wrong-token'
        ? link + 'x'
        : change === 'wrong-source'
          ? link.replace(uuid, settings.local[0].id)
          : change === 'malformed-query'
            ? link + '&amp;broken=%zz'
            : change === 'wrong-origin'
              ? link.replace('peer.invalid', 'elsewhere.invalid')
              : link.replace('peer.invalid', 'peer.invalid:443');
    if (change === 'redirect') {
      res.writeHead(302, { Location: 'https://elsewhere.invalid' }).end();
      return;
    }
    res.end(`<rss xmlns:extra="urn:extension" xmlns:atom="http://www.w3.org/2005/Atom"><channel>
 <extra:response/><atom:link rel="self"/><title>Remote</title><item>
 <title>Remote item</title><pubDate>Mon, 02 Mar 2026 12:00:00 +0000</pubDate>
 <link>${link}</link><extra:link>ignored</extra:link><enclosure url="${enclosure}" length="3"/>
 </item></channel></rss><!-- end -->`);
  });
  const root = inject('runDir'),
    proc = spawn(join(root, 'peer'), [relay.endpoint, settings.publicKey, join(root, 'cert.pem'), fixture]);
  const exit = once(proc, 'exit');
  onTestFinished(async () => {
    proc.stdin.end();
    expect((await exit)[0]).toBe(0);
  });
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  const line = async () => {
    const next = await lines.next();
    if (next.done) throw Error('fixture disconnected');
    return next.value;
  };
  const key = await line();
  settings.peers = [{ ...peer(key), from: 'Extended', to: 'Extended', shared: [settings.local[0].id] }];
  await node.save(settings);
  proc.stdin.write('connect\n');
  expect(await line()).toBe('ready');
  const send = async (
    request: string,
    body = '',
  ): Promise<{ status: number; body: string; allow: string }> => {
    proc.stdin.write(JSON.stringify({ request, body }) + '\n');
    return JSON.parse(await line());
  };
  const id = settings.local[0].id.toUpperCase();
  const before = prowl.calls('discovery').length;
  for (const path of ['/api/', '/%61pi', '/foo/../api'])
    expect((await send(`GET ${path}?t=caps`)).status).toBe(404);
  expect(await send('POST /api?t=caps')).toMatchObject({ status: 405, allow: 'GET' });
  expect(await send('HEAD /api?t=search')).toEqual({ status: 405, allow: 'GET', body: '' });
  const rejected = async (query: string, status: number, code: string, body = '') => {
    const result = await send('GET /api?' + query, body);
    expect(result.status, query).toBe(status);
    const error = parseXml(result.body);
    expect(error.tagName).toBe('error');
    expect(error.getAttribute('code'), query).toBe(code);
  };
  await rejected('t=caps&indexer=' + id, 400, '201', 'unexpected body');
  await rejected('t=get', 400, '200');
  await rejected('t=music', 400, '202');
  await rejected('t=search', 403, '102');
  for (const q of [
    't=search&indexer=',
    't=get&indexer=&id=123',
    't=get&id=x&indexer=no',
    't=search&indexer=broken',
    't=indexers&apikey=x',
    't=search&o=xml',
    't=caps&indexer=x&indexer=y',
    't=indexers&indexer=' + id,
    't=search&indexer=' + id + '&indexer=' + id,
    't=search&apikey=x',
    't=tvsearch&season=S&indexer=' + id,
    't=tvsearch&season=S01x&indexer=' + id,
    't=tvsearch&ep=%0A&indexer=' + id,
  ])
    await rejected(q, 400, '201');
  expect(prowl.calls('discovery')).toHaveLength(before);
  for (const op of ['caps', 'search', 'tvsearch', 'get']) source.expectCalls(op, 0);
  const numbered = await send(`GET /api?t=tvsearch&season=S01&ep=2&indexer=${id}`);
  expect(numbered.status).toBe(200);
  expect(elements(parseXml(numbered.body), 'item').map((i) => one(i, 'title').textContent)).toEqual([
    'Aurora.S01E02.1080p-GROUP',
  ]);
  assertQuery(prowl, 1, { t: 'tvsearch', season: '1', ep: '2' });
  const caps = await send('GET /api?t=caps&indexer=' + id);
  expect(caps.status).toBe(200);
  expect(elements(parseXml(caps.body), 'search')[0].getAttribute('supportedParams')).toBe('q,cat');
  const search = await send('GET /api?t=search&indexer=' + id);
  const result = elements(parseXml(search.body), 'item')[0],
    link = new URL(one(result, 'link').textContent!);
  expect(link.origin).toBe('https://peer.invalid');
  expect(link.searchParams.get('indexer')).toBe(id.toLowerCase());
  expect((await send('GET ' + link.pathname + link.search)).body).toBe(nzb('aurora').toString());
  const discovered = await node.settings('catalog', { key });
  expect(discovered.catalog[key][0].id).toBe(uuid.toLowerCase());
  discovered.peers[0].selected = [uuid.toLowerCase()];
  await node.save(discovered);
  const local = prowl.local();
  source.caps = '<error code="900"/>';
  expect((await raw(local + 't=caps')).status).toBe(502);
  for (const q of [
    'wrong-token',
    'wrong-source',
    'wrong-origin',
    'redirect',
    'malformed-query',
    'embedded-error',
  ])
    expect((await raw(local + 't=search&q=' + q)).status).toBe(502);
  expect(grabs).toHaveLength(0);
  const feed = await raw(local + 't=search&q=' + 'x'.repeat(1025));
  const grab = elements(parseXml(feed.body), 'link')[0].textContent!;
  expect((await raw(grab)).body).toEqual(nzb('ember'));
  expect(Object.fromEntries(grabs[0])).toEqual({ t: 'get', indexer: uuid.toLowerCase(), id: 'opaque/?' });
  failGrab = true;
  expect((await raw(grab)).status).toBe(502);
  for (catalog of [
    '<indexers><indexer name="Only"/></indexers>',
    `<indexers><indexer id="${uuid}" name="Remote"><indexer/></indexer></indexers>`,
    `<indexers><indexer id="${uuid}" name="Remote" name="Conflict"/></indexers>`,
    '<indexers>unexpected text</indexers>',
    '<indexers xmlns="urn:other"/>',
    '<indexers/><indexers/>',
    '<indexers/>junk',
    `<indexers><indexer id="${uuid}" name="One"/><indexer id="${uuid.toLowerCase()}" name="Two"/></indexers>`,
    '<indexers><error/></indexers>',
  ]) {
    expect((await node.call('catalog', { key })).status).toBe(502);
    expect(prowl.local()).toBe(local);
  }
});
