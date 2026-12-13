import { expect } from 'vitest';
import type { Reply } from './http';
import { fixture, nzb } from './fixtures';
import { elements, newznab, one, parseXml } from './xml';

export function expectPrivate(data: string | Buffer, ...values: string[]) {
  for (const [i, value] of values.entries()) {
    expect(Boolean(value) && !data.includes(value), `Private value ${i + 1} was empty or exposed`).toBe(true);
  }
}

export function expectStatus(r: Reply, status: number, contains?: string) {
  expect(r.status).toBe(status);
  if (contains) expect(r.body.includes(contains), `Expected response containing "${contains}"`).toBe(true);
}

export function expectError(r: Reply, status: number, code: number) {
  expectStatus(r, status);
  expect(r.headers['content-type']).toContain('xml');
  expect(r.headers.location).toBeUndefined();
  expectPrivate(r.body, 'private-provider-error', '://', 'apikey=', '<item', '<link', '<enclosure');
  const root = parseXml(r.body);
  expect(root.tagName).toBe('error');
  expect(root.getAttribute('code')).toBe(String(code));
  expect(root.getAttribute('description')).toBeTruthy();
}

export function expectFile(r: Reply, id: string) {
  expectStatus(r, 200);
  expect(r.headers['content-type']).toBe('application/x-nzb');
  expect(r.headers.location).toBeUndefined();
  expect(r.headers['x-private']).toBeUndefined();
  expect(r.body).toEqual(nzb(id));
}

export function expectFeed(r: Reply, ids: string[], page?: { offset: number; total: number }) {
  expectStatus(r, 200);
  expect(r.headers['content-type']).toContain('xml');
  const root = parseXml(r.body);
  expect(root.tagName).toBe('rss');
  expect(root.getAttribute('version')).toBe('2.0');
  const channel = one(root, 'channel');
  expect(one(channel, 'title').textContent).toBeTruthy();
  if (page) {
    const metadata = one(channel, 'response', newznab);
    expect(metadata.getAttribute('offset')).toBe(String(page.offset));
    expect(metadata.getAttribute('total')).toBe(String(page.total));
  }
  const items = elements(channel, 'item');
  expect(items.length, `Expected ${ids.join(', ') || 'an empty feed'}`).toBe(ids.length);
  const guids = new Set<string>();
  return items.map((item, i) => {
    const f = fixture(ids[i]);
    expect(one(item, 'title').textContent).toBe(f.Title);
    expect(one(item, 'size').textContent).toBe(String(f.Size));
    const published = one(item, 'pubDate').textContent!;
    expect(published).toMatch(/^\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} [+-]\d{4}$/);
    expect(Date.parse(published)).toBe(Date.parse(f.Date));
    expect(one(item, 'category').textContent).toBe(String(f.Category));
    const guid = one(item, 'guid').textContent!;
    expect(guid).toBeTruthy();
    expect(guids.has(guid)).toBe(false);
    guids.add(guid);
    for (const field of ['description', 'comments']) expect(elements(item, field).length).toBe(0);
    const link = one(item, 'link').textContent!;
    expect(new URL(link).protocol).toBe('http:');
    const enclosure = one(item, 'enclosure');
    expect(enclosure.getAttribute('url') === link, 'link and enclosure differ').toBe(true);
    expect(enclosure.getAttribute('type')).toBe('application/x-nzb');
    expect(enclosure.getAttribute('length')).toBe(String(f.Size));
    const attrs = elements(item, 'attr', newznab).map((a) => [
      a.getAttribute('name'),
      a.getAttribute('value'),
    ]);
    expect(attrs).toContainEqual(['category', String(f.Category)]);
    expect(attrs).toContainEqual(['size', String(f.Size)]);
    expect(attrs).toContainEqual(['files', '6']);
    if (f.TVDB) expect(attrs).toContainEqual(['tvdbid', String(f.TVDB)]);
    if (f.IMDB) expect(attrs).toContainEqual(['imdb', f.IMDB]);
    return { guid, link };
  });
}

export function expectPage(r: Reply, ids: string[], offset = 0, total = ids.length) {
  return expectFeed(r, ids, { offset, total });
}
