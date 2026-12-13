import type { ServerResponse } from 'node:http';
import { expect } from 'vitest';
import { fixture, nzb, type Fixture } from './fixtures';
import { MockService, type Call } from './mock';
import type { Entry } from './prowlarr';
import { newznab } from './xml';

function matches(f: Fixture, q: URLSearchParams) {
  if (!f.Title.toLowerCase().includes((q.get('q') ?? '').toLowerCase())) return false;
  const cats = q.get('cat')?.split(',').map(Number);
  if (cats && !cats.includes(f.Category) && !cats.includes(Math.floor(f.Category / 1000) * 1000))
    return false;
  const filters = { tvdbid: f.TVDB, season: f.Season, ep: f.Episode, tmdbid: f.TMDB, year: f.Year };
  for (const [name, value] of Object.entries(filters)) {
    if (q.has(name) && Number(q.get(name)) !== value) return false;
  }
  return !q.has('imdbid') || q.get('imdbid')?.replace(/^tt/, '') === f.IMDB;
}

function escapeXml(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export class MockIndexer extends MockService {
  readonly releases: Fixture[];

  constructor(...ids: string[]) {
    super();
    this.releases = ids.map(fixture);
  }

  entry(id: number, name: string): Entry {
    return { id, name, url: this.url, path: '/api', key: this.key, protocol: 'usenet', enabled: true };
  }

  protected route(url: URL) {
    return {
      id: 0,
      op: url.pathname === '/api' ? (url.searchParams.get('t') ?? 'unexpected') : 'unexpected',
    };
  }

  protected async handle(op: string, { params }: Call, res: ServerResponse) {
    if (params.get('apikey') !== this.key) {
      res.writeHead(401).end('invalid indexer key');
      return;
    }
    if (op === 'get') {
      const f = this.releases.find((entry) => entry.ID === params.get('id'));
      if (!f) {
        res.writeHead(404).end();
        return;
      }
      res
        .writeHead(200, {
          'Content-Type': 'application/x-nzb',
          'X-Private': this.key,
          'Content-Disposition': `attachment; filename="${this.key}.nzb"`,
        })
        .end(nzb(f.ID));
      return;
    }
    if (op === 'caps') {
      res
        .writeHead(200, { 'Content-Type': 'application/xml' })
        .end('<caps><searching><search available="yes" supportedParams="q,cat"/></searching></caps>');
      return;
    }
    if (!['search', 'tvsearch', 'movie'].includes(op)) {
      res.writeHead(400).end();
      return;
    }
    const offset = Number(params.get('offset'));
    const limit = Number(params.get('limit') ?? 100);
    const hits = this.releases.filter((f) => matches(f, params));
    const items = hits.slice(offset, offset + limit).map((f) => {
      const link = escapeXml(`${this.url}/api?t=get&id=${f.ID}&apikey=${this.key}`);
      return `<item>
        <title>${escapeXml(f.Title)}</title><pubDate>${new Date(f.Date).toUTCString()}</pubDate>
        <link>${link}</link><guid>${link}</guid><comments>${link}</comments><description>Private link: ${link}</description>
        <size>${f.Size}</size><category>${f.Category}</category>
        <enclosure url="${link}" type="application/x-nzb" length="${f.Size}"/>
        <newznab:attr name="category" value="${f.Category}"/><newznab:attr name="files" value="6"/>
        <newznab:attr name="coverurl" value="${link}"/><newznab:attr name="secret" value="${this.key}"/>
        ${f.TVDB ? `<newznab:attr name="tvdbid" value="${f.TVDB}"/>` : ''}
        ${f.IMDB ? `<newznab:attr name="imdb" value="${f.IMDB}"/>` : ''}
      </item>`;
    });
    res.writeHead(200, { 'Content-Type': 'application/rss+xml' }).end(
      `<rss version="2.0" xmlns:newznab="${newznab}"><channel><title>Test indexer</title>
      <newznab:response offset="${offset}" total="${hits.length}"/>${items.join('')}</channel></rss>`,
    );
  }

  expectCalls(op: string, count: number) {
    const calls = this.calls(op);
    expect(calls.length, `indexer ${op} count`).toBe(count);
    expect(this.calls('unexpected').length).toBe(0);
    for (const { params, headers } of calls) {
      expect(params.get('apikey') === this.key, 'indexer authentication').toBe(true);
      for (const key of ['x-api-key', 'via', 'referer', 'authorization'])
        expect(headers[key] === undefined, `leaked ${key}`).toBe(true);
    }
  }
}

export function indexer(...ids: string[]) {
  return new MockIndexer(...ids).start();
}
