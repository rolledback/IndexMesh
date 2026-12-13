import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { expectPrivate, expectStatus } from '../../helpers/assertions';
import { saved } from '../../helpers/api-client';
import { raw } from '../../helpers/http';
import { instance, udpPort } from '../../helpers/server';

test('two running installations serve the settings site and assets across a restart', async () => {
  const a = await instance();
  const b = await instance();
  await a.restart();
  for (const s of [a, b]) {
    const page = await raw(s.admin + '/');
    for (const label of [
      'Generic Newznab',
      'This instance',
      'Prowlarr API key',
      'Reveal key',
      'Add peer',
      '/app.js',
      '/styles.css',
    ]) {
      expectStatus(page, 200, label);
    }
    expectStatus(await raw(s.admin + '/app.js'), 200, 'fetch(');
    expectStatus(await raw(s.admin + '/styles.css'), 200, 'body');
  }
});

test('identity, private file permissions and independent keys survive edits, rotation and restarts', async () => {
  const s = await instance();
  const initial = await s.settings();
  const first = await s.key();
  expect(initial).toMatchObject({
    hasProwlarrKey: false,
    peers: [],
    wireguardPort: s.udp,
    newznabPort: new URL(s.local).port,
  });
  expect(initial.tunnelAddress).toBeTruthy();
  expect(initial.appPort).toBeGreaterThan(0);
  const settings = join(s.dir, 'settings.json');
  const secrets = join(s.dir, 'secrets.json');
  expect(statSync(s.dir).mode & 0o777).toBe(0o700);
  for (const path of [settings, secrets]) expect(statSync(path).mode & 0o777).toBe(0o600);
  function readKeys(): { privateKey: string; indexMeshKey: string; prowlarrKey: string } {
    return JSON.parse(readFileSync(secrets, 'utf8'));
  }
  const keys = readKeys();
  // RFC 8410 PKCS#8 header for the raw 32-byte X25519 scalar.
  const header = Buffer.from('302e020100300506032b656e04220420', 'hex');
  const key = createPrivateKey({
    format: 'der',
    type: 'pkcs8',
    key: Buffer.concat([header, Buffer.from(keys.privateKey, 'base64')]),
  });
  const publicKey = createPublicKey(key).export({ format: 'jwk' }).x!;
  expect(Buffer.from(publicKey, 'base64url').toString('base64')).toBe(initial.publicKey);
  expect(keys.indexMeshKey === first).toBe(true);
  for (const path of ['/settings.json', '/secrets.json', '/config/secrets.json', '/admin/key/reveal']) {
    expect([404, 405]).toContain((await raw(s.admin + path)).status);
  }

  const base = 'http://127.0.0.1:9999/prowlarr';
  for (const url of [
    'not-a-server',
    'ftp://example.org',
    base + '?key=secret',
    'http://user:pass@host',
    'http://localhost:99999',
  ]) {
    expectStatus(await s.setProwlarr(url, 'outgoing'), 400, 'URL');
  }
  expectStatus(await s.setProwlarr(base, first), 400, 'distinct');
  saved(await s.setProwlarr(base + '/', 'outgoing'));
  saved(await s.setProwlarr(base, ''));
  expectStatus(await s.setProwlarr(base + '/elsewhere', ''), 400, 'new Prowlarr key');
  await s.share();
  await s.restart();
  expect(await s.settings()).toMatchObject({
    hasProwlarrKey: true,
    prowlarrUrl: base,
    reachable: true,
    publicKey: initial.publicKey,
    tunnelAddress: initial.tunnelAddress,
  });
  expect((await s.key()) === first).toBe(true);
  expect(readKeys().prowlarrKey).toBe('outgoing');

  const second = await s.key('rotate');
  expect(second !== first).toBe(true);
  const reply = await s.setProwlarr(base, 'replacement');
  saved(reply);
  await s.restart();
  expect((await s.key()) === second).toBe(true);
  expect(readKeys().prowlarrKey).toBe('replacement');
  expect((await s.settings()).publicKey).toBe(initial.publicKey);
  for (const data of [
    reply.body,
    (await s.adminCall('GET', 'settings')).body,
    readFileSync(settings),
    s.logs(),
  ]) {
    expectPrivate(data, first, second, keys.privateKey, 'outgoing', 'replacement', 'privateKey');
  }
});

test('successful pairing overrides persist across a restart without replacing identity', async () => {
  const s = await instance();
  const initial = await s.settings();
  const port = await udpPort();
  await s.stop();
  await s.start('-wireguard-port', String(port), '-tunnel', '172.20.1.8', '-app-port', '12345');
  await s.restart();
  expect(await s.settings()).toMatchObject({
    wireguardPort: port,
    tunnelAddress: '172.20.1.8',
    appPort: 12345,
    publicKey: initial.publicKey,
  });
});
