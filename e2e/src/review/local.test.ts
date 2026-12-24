import { setTimeout as delay } from 'node:timers/promises';
import { test, expect } from 'vitest';
import { indexer } from '../helpers/indexer';
import { prowlarr } from '../helpers/prowlarr';
import { pair } from '../helpers/server';

test('disposable Alice and Bob review', { timeout: 1_850_000 }, async () => {
  const seconds = Number(process.env.INDEXMESH_REVIEW_SECONDS ?? 600);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 1800)
    throw Error('Review duration must be 1-1800 seconds');
  const local = await indexer('ember'),
    geek = await indexer('aurora', 'harbor'),
    slug = await indexer('smaller'),
    hidden = await indexer('private');
  const left = await prowlarr(local.entry(1, 'Local')),
    right = await prowlarr(
      geek.entry(1, 'NZBGeek'),
      slug.entry(2, 'DrunkenSlug'),
      hidden.entry(3, 'Private'),
    );
  const { a, b, x, y, feeds } = await pair(left, right);
  x.peers[0].selected = [feeds[0].id];
  y.peers[0].selected = ['basic'];
  await a.save(x);
  await b.save(y);
  expect((await left.query(left.entries()[0].id, 't=search')).body.toString()).toContain('Aurora');
  expect((await right.query(right.entries()[0].id, 't=search')).body.toString()).toContain('Ember');
  console.log(
    `Alice: ${a.admin}\nBob: ${b.admin}\nReview ends in ${seconds}s. Sign in with the fixture password in e2e/README.md.`,
  );
  await delay(seconds * 1000);
});
