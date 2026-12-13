import type { ServerResponse } from 'node:http';
import { ParseError, type Element } from '@xmldom/xmldom';
import { expect } from 'vitest';
import type { Client } from './api-client';
import { raw } from './http';
import { MockService, token, type Call } from './mock';
import { elements, newznab, one, parseXml, setLink, xml } from './xml';

export interface Entry {
  id: number;
  name: string;
  url: string;
  path: string;
  key: string;
  protocol: 'usenet' | 'torrent';
  enabled: boolean;
  discovery?: Record<string, unknown>;
  editFeed?: (channel: Element) => void;
}

export async function meshEntry(server: Client, id: number): Promise<Entry> {
  return {
    id,
    name: 'Renamed remote feed',
    url: server.local,
    path: '/indexmesh/api',
    key: await server.key(),
    protocol: 'usenet',
    enabled: true,
  };
}

// Parse decimal bounds once, keeping 64-bit byte counts out of floating point.
function bounds(q: URLSearchParams) {
  const values = { minage: 0n, maxage: 0n, minsize: 0n, maxsize: 0n };
  for (const key of ['minage', 'maxage', 'minsize', 'maxsize'] as const) {
    const raw = q.get(key);
    if (raw === null) continue;
    const bits = key.endsWith('age') ? 31n : 63n;
    if (!/^\d+$/.test(raw) || BigInt(raw) >= 1n << bits) return;
    values[key] = BigInt(raw);
  }
  return values;
}

function withinBounds(limits: NonNullable<ReturnType<typeof bounds>>, item: Element) {
  const { minage, maxage, minsize, maxsize } = limits;
  if (!(minage || maxage || minsize || maxsize)) return true;
  // Pin the clock to the catalog rather than letting fixtures age with the machine's clock.
  const now = Date.parse('2026-03-12T00:00:00Z');
  const age = BigInt(now - Date.parse(one(item, 'pubDate').textContent!));
  const size = BigInt(one(item, 'size').textContent!);
  const day = 86_400_000n;
  return (
    (!minage || age >= minage * day) &&
    (!maxage || age <= maxage * day) &&
    (!minsize || size >= minsize) &&
    (!maxsize || size <= maxsize)
  );
}

export class MockProwlarr extends MockService {
  private readonly registry = new Map<number, Entry>();
  private readonly downloads = new Map<string, string>();

  put(entry: Entry) {
    this.registry.set(entry.id, entry);
  }

  remove(id: number) {
    this.registry.delete(id);
  }

  query(id: number, query: string) {
    return raw(`${this.url}/${id}/api?${query}`, { headers: { 'X-Api-Key': this.key } });
  }

  protected route(url: URL) {
    if (url.pathname === '/api/v1/indexer') return { op: 'discovery', id: 0 };
    const parts = /^\/(\d+)\/(api|download)$/.exec(url.pathname);
    if (!parts) return { op: 'unexpected', id: 0 };
    return {
      op: parts[2] === 'download' ? 'download' : (url.searchParams.get('t') ?? 'unexpected'),
      id: Number(parts[1]),
    };
  }

  protected async handle(
    op: string,
    { id, params, headers }: Call,
    res: ServerResponse,
    signal: AbortSignal,
  ) {
    if (headers['x-api-key'] !== this.key && params.get('apikey') !== this.key) {
      res.writeHead(401).end('invalid Prowlarr key');
      return;
    }
    if (op === 'discovery') {
      const definitions = [...this.registry.values()].map((e) => ({
        id: e.id,
        name: e.name,
        protocol: e.protocol,
        enable: e.enabled,
        implementation: 'Newznab',
        fields: [
          { name: 'baseUrl', value: e.url },
          { name: 'apiPath', value: e.path },
          { name: 'apiKey', value: '********' },
          { name: 'privateData', value: e.key },
          { name: 'other', value: [1, 2] },
        ],
        ...e.discovery,
      }));
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(definitions));
      return;
    }
    const source = this.registry.get(id);
    if (!source?.enabled) {
      res.writeHead(404).end();
      return;
    }
    if (op === 'download') {
      const location = this.downloads.get(`${id}/${params.get('link')}`);
      if (location) res.writeHead(301, { Location: location }).end();
      else res.writeHead(404).end();
      return;
    }
    const limits = bounds(params);
    if (!limits) {
      res.writeHead(400).end('invalid search bounds');
      return;
    }
    const query = new URLSearchParams(params);
    query.set('apikey', source.key);
    const upstream = await raw(`${source.url}${source.path}?${query}`, { signal });
    res.setHeader('Content-Type', upstream.headers['content-type'] ?? 'application/xml');
    if (upstream.status !== 200 || op === 'caps') {
      res.writeHead(upstream.status).end(upstream.body);
      return;
    }
    let feed: Element;
    try {
      feed = parseXml(upstream.body);
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      res.end(upstream.body);
      return;
    }
    if (feed.tagName !== 'rss') {
      res.end(upstream.body);
      return;
    }
    const channel = one(feed, 'channel');
    one(channel, 'title').textContent = 'Prowlarr';
    for (const page of elements(channel, 'response', newznab)) channel.removeChild(page);
    for (const item of elements(channel, 'item')) {
      const link = elements(item, 'link')[0]?.textContent;
      if (!link) continue;
      if (!withinBounds(limits, item)) {
        channel.removeChild(item);
        continue;
      }
      const ref = token();
      this.downloads.set(`${id}/${ref}`, link);
      setLink(item, `${this.url}/${id}/download?apikey=${this.key}&link=${ref}`);
    }
    source.editFeed?.(channel);
    res.end(xml(feed));
  }

  expectIDs(op: string, ...ids: number[]) {
    const calls = this.calls(op);
    expect(calls.map((c) => c.id).sort(), `Prowlarr ${op} IDs`).toEqual(ids.sort());
    expect(this.calls('unexpected').length, 'unscoped Prowlarr requests').toBe(0);
    for (const { headers, params } of calls) {
      expect(headers.via === undefined).toBe(true);
      expect(headers['x-api-key'] === this.key, 'Prowlarr authentication').toBe(true);
      if (op !== 'download') expect(params.has('apikey')).toBe(false);
    }
  }
}

export function prowlarr(...entries: Entry[]) {
  const service = new MockProwlarr();
  for (const entry of entries) service.put(entry);
  return service.start();
}
