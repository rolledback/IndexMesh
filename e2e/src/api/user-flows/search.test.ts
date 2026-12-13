import { expect, test } from 'vitest';
import { expectPage } from '../../helpers/assertions';
import { fixture } from '../../helpers/fixtures';
import { indexer } from '../../helpers/indexer';
import { prowlarr } from '../../helpers/prowlarr';
import { instance } from '../../helpers/server';
import { pair, routes } from '../../helpers/topology';

test.each(routes)(
  'Prowlarr age and 64-bit size bounds are inclusive and forwarded intact: $name',
  async (route) => {
    const a = await instance();
    const owner = await instance();
    const idx = await indexer('harbor', 'aurora', 'ember');
    const p = await prowlarr(idx.entry(7, 'shared'));
    await owner.connect(p);
    await route.pair(a, owner, 7);

    // At the mock's fixed time, Harbor is one day old and 4 GiB, Aurora two days old, Ember four.
    const cases: [string, string[]][] = [
      ['t=search&extended=1&minage=1&minsize=1048576&maxsize=4294967296', ['harbor', 'aurora', 'ember']],
      ['t=search&minage=2&maxage=2', ['aurora']],
      ['t=tvsearch&cat=5000&minage=3', ['ember']],
      ['t=tvsearch&cat=5000&maxage=1', []],
      ['t=movie&imdbid=tt0123456&minsize=4294967296&maxsize=4294967296', ['harbor']],
      ['t=movie&imdbid=tt0123456&maxsize=4294967295', []],
      ['t=search&minsize=4294967297', []],
      ['t=search&q=Aurora&minage=0&maxage=0&minsize=0&maxsize=0', ['aurora']],
      ['t=search&minage=1&maxage=2147483647&minsize=4294967296&maxsize=9223372036854775807', ['harbor']],
    ];
    for (const [query, ids] of cases) {
      const params = new URLSearchParams(query);
      const op = params.get('t')!;
      const before = p.calls(op).length;
      expectPage(await a.query(query), ids);
      for (const calls of [p.calls(op), idx.calls(op)]) {
        expect(calls.length, query).toBe(before + 1);
        for (const [name, value] of params) expect(calls[before].params.getAll(name), query).toEqual([value]);
      }
    }
  },
);

test('the per-source fetch window limits the reported total and the final page', async () => {
  const a = await instance();
  const owner = await instance();
  const idx = await indexer('aurora');
  for (let i = 1; i <= 100; i++) idx.releases.push({ ...fixture('aurora'), Title: `Later-${i}` });
  await owner.connect(await prowlarr(idx.entry(7, 'large catalog')));
  await pair(a, owner, 7);
  expectPage(await a.query('t=search&offset=0&limit=1'), ['aurora'], 0, 100);
  expectPage(await a.query('t=search&offset=100&limit=1'), [], 100, 100);
  idx.expectCalls('search', 2);
});
