import { expect } from 'vitest';
import { fixture } from './fixtures';
import type { Reply } from './http';
import type { MockProwlarr } from './prowlarr';
import { elements, newznab, one, parseXml } from './xml';

export function assertPage(reply: Reply, offset: number, ...ids: string[]) {
  expect(reply.status).toBe(200);
  const channel = one(parseXml(reply.body), 'channel');
  const page = one(channel, 'response', newznab);
  expect(page.getAttribute('offset')).toBe(String(offset));
  const items = elements(channel, 'item');
  expect(items).toHaveLength(ids.length);
  const results = items.map((item, i) => {
    const f = fixture(ids[i]),
      size = String(f.Size),
      category = String(f.Category);
    expect(one(item, 'title').textContent).toBe(f.Title);
    expect(Date.parse(one(item, 'pubDate').textContent!)).toBe(Date.parse(f.Date));
    expect(one(item, 'size').textContent).toBe(size);
    expect(one(item, 'category').textContent).toBe(category);
    const attrs = elements(item, 'attr', newznab).map((a) => [
      a.getAttribute('name'),
      a.getAttribute('value'),
    ]);
    const expected = {
      size,
      category,
      files: '6',
      ...(f.TVDB ? { tvdbid: String(f.TVDB), season: String(f.Season), episode: String(f.Episode) } : {}),
      ...(f.IMDB ? { imdb: f.IMDB, tmdbid: String(f.TMDB), year: String(f.Year) } : {}),
    };
    expect(attrs).toHaveLength(Object.keys(expected).length);
    expect(Object.fromEntries(attrs)).toEqual(expected);
    const link = one(item, 'link').textContent!,
      enclosure = one(item, 'enclosure');
    expect(enclosure.getAttribute('url')).toBe(link);
    expect(enclosure.getAttribute('type')).toBe('application/x-nzb');
    expect(enclosure.getAttribute('length')).toBe(size);
    const guid = one(item, 'guid').textContent!;
    expect(guid).toBeTruthy();
    return { guid, link };
  });
  expect(new Set(results.map((r) => r.guid)).size).toBe(new Set(ids).size);
  return results;
}

export function assertQuery(prowl: MockProwlarr, id: number, expected: Record<string, string>) {
  const calls = prowl
    .calls(expected.t)
    .filter((c) => c.id === id && c.params.get('q') === (expected.q ?? null));
  const last = calls.at(-1)!;
  expect(last).toBeDefined();
  expect(last.params.size).toBe(Object.keys(expected).length);
  expect(Object.fromEntries(last.params)).toEqual(expected);
}
