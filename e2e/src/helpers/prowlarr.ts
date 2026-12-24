import type { ServerResponse } from 'node:http';
import { ParseError, type Element } from '@xmldom/xmldom';
import { expect } from 'vitest';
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
  includeResponse?: boolean;
}

interface Resource {
  id: number;
  name: string;
  fields: { name: string; value: string }[];
  enable: boolean;
  priority: number;
  tags: number[];
  appProfileId: number;
  redirect: boolean;
  implementation: string;
  configContract: string;
  definitionName: string;
}
const schema = {
  name: 'Generic Newznab',
  definitionName: 'Newznab',
  implementationName: 'Newznab',
  implementation: 'Newznab',
  configContract: 'NewznabSettings',
  protocol: 'usenet',
  fields: [
    { name: 'baseUrl', value: '' },
    { name: 'apiPath', value: '/api', advanced: true },
    { name: 'apiKey', privacy: 'apiKey' },
    { name: 'additionalParameters', value: '' },
  ],
};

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
  schema: unknown = [
    { ...schema, name: 'Other preset', fields: [...schema.fields, { name: 'unrelated', value: 'preset' }] },
    { ...schema, presets: [] },
  ];
  profiles: unknown = [{ id: 7, name: 'Default' }];
  readonly managed = new Map<number, Resource>();
  readonly tags: { id: number; label: string }[] = [];
  private next = 1000;
  entries() {
    return [...this.registry.values()].filter((e) => this.managed.has(e.id));
  }
  local(index = 0) {
    const e = this.entries()[index];
    return `${e.url}${e.path}?apikey=${e.key}&`;
  }
  loseResponse = false;
  private readonly registry = new Map<number, Entry>();
  private readonly downloads = new Map<string, string>();

  put(entry: Entry) {
    this.registry.set(entry.id, entry);
  }

  remove(id: number) {
    this.registry.delete(id);
    this.managed.delete(id);
  }

  query(id: number, query: string) {
    return raw(`${this.url}/${id}/api?${query}`, { headers: { 'X-Api-Key': this.key } });
  }

  protected route(url: URL) {
    const endpoint = /^\/api\/v1\/(indexer\/schema|indexer\/test|tag|appprofile|indexer\/(\d+))$/.exec(
      url.pathname,
    );
    if (endpoint) return { op: endpoint[2] ? 'entry' : endpoint[1], id: Number(endpoint[2] || 0) };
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
    { id, params, headers, method, body }: Call,
    res: ServerResponse,
    signal: AbortSignal,
  ) {
    if (headers['x-api-key'] !== this.key && params.get('apikey') !== this.key) {
      res.writeHead(401).end('invalid Prowlarr key');
      return;
    }
    const json = (data: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    };
    if (op === 'indexer/schema') return json(this.schema);
    if (op === 'appprofile') return json(this.profiles);
    if (op === 'tag') {
      if (method === 'GET') return json(this.tags);
      const t = { id: this.tags.length + 1, label: JSON.parse(body).label };
      if (method !== 'POST' || !/^[a-z0-9-]+$/i.test(t.label)) return json({}, 400);
      this.tags.push(t);
      return json(t, 201);
    }
    if (op === 'entry' && method === 'DELETE') {
      if (!this.managed.has(id)) return json({}, 404);
      this.remove(id);
      return json({});
    }
    if (method === 'POST' || method === 'PUT') {
      const d: Resource = JSON.parse(body);
      const field = (k: string) => d.fields.find((f) => f.name === k)!.value;
      if (
        d.appProfileId !== 7 ||
        !d.redirect ||
        d.priority < 1 ||
        d.priority > 50 ||
        d.implementation !== 'Newznab' ||
        d.definitionName !== 'Newznab' ||
        d.fields.some((f) => f.name === 'unrelated') ||
        d.configContract !== 'NewznabSettings' ||
        (method === 'PUT' && !this.managed.has(id)) ||
        d.tags.some((n) => !this.tags.some((t) => t.id === n))
      )
        return json({}, 400);
      const url = field('baseUrl'),
        path = field('apiPath'),
        key = field('apiKey');
      if (!key || key === '********' || !path.endsWith('/api') || key === this.key) return json({}, 400);
      if (d.enable)
        for (const query of ['t=caps', 't=search&extended=1']) {
          const result = await raw(`${url}${path}?${query}&apikey=${key}`, { signal });
          if (result.status !== 200 || result.body.includes('<error'))
            return json({ error: 'validation failed' }, 400);
          if (query.startsWith('t=search') && !elements(parseXml(result.body), 'item').length)
            return json(
              [
                {
                  propertyName: '',
                  errorMessage: 'Query successful, but no results were returned from your indexer.',
                },
              ],
              400,
            );
        }
      if (op === 'indexer/test') return json({});
      d.id = id || this.next++;
      this.managed.set(d.id, d);
      this.put({
        id: d.id,
        name: d.name,
        url,
        path,
        key,
        protocol: 'usenet',
        enabled: d.enable,
        discovery: {
          ...d,
          fields: d.fields.map((f) => (f.name === 'apiKey' ? { ...f, value: '********' } : f)),
        },
      });
      if (this.loseResponse) {
        this.loseResponse = false;
        res.destroy();
        return;
      }
      return json(
        { ...d, fields: this.entries().find((e) => e.id === d.id)!.discovery!.fields },
        id ? 202 : 201,
      );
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
    feed.setAttribute('version', '1.0');
    const atom = channel.ownerDocument!.createElementNS('http://www.w3.org/2005/Atom', 'atom:link');
    atom.setAttribute('rel', 'self');
    atom.setAttribute('type', 'application/rss+xml');
    channel.insertBefore(atom, channel.firstChild);
    if (!source.includeResponse || limits.minage || limits.maxage || limits.minsize || limits.maxsize)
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
      setLink(
        item,
        `${this.url}/${id}/download?apikey=${this.key}&link=${ref}&file=${encodeURIComponent(one(item, 'title').textContent!)}.nzb`,
      );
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
