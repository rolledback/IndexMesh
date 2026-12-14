import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { expectPrivate, expectStatus } from '../../helpers/assertions';
import { saved } from '../../helpers/api-client';
import { listen, raw } from '../../helpers/http';
import { instance, launch, udpPort } from '../../helpers/server';
import { tunnelServer } from '../../helpers/wireguard';

test('the container health check succeeds only on a responding administration listener', async () => {
  const server = await instance();
  const check = (url: string) =>
    launch('indexmesh', ['-healthcheck', '-listen', new URL(url).host]).wait(6000);
  expect(await check(server.admin)).toEqual({ code: 0, signal: null });
  expect(await check(server.local)).toEqual({ code: 1, signal: null });
  await server.stop();
  expect(await check(server.admin)).toEqual({ code: 1, signal: null });
});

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

test('opening Settings is installation-local, durable and independent of the active form revision', async () => {
  const a = await instance();
  const b = await instance();
  const before = await a.settings();
  const opened = async (server: typeof a) => {
    const reply = await server.adminCall('GET', 'desktop');
    expectStatus(reply, 200);
    return JSON.parse(reply.body.toString()).opened;
  };
  expect(await opened(a)).toBe(false);
  expectStatus(
    await raw(a.admin + '/admin/desktop', {
      method: 'POST',
      headers: { Origin: 'https://other.example', 'Content-Type': 'application/json' },
    }),
    403,
  );
  expect(await opened(a)).toBe(false);
  expectStatus(await a.adminCall('POST', 'desktop'), 200);
  expectStatus(await a.adminCall('POST', 'desktop'), 200);
  expect(await a.settings()).toEqual(before);
  await a.share();
  await a.restart();
  expect(await opened(a)).toBe(true);
  expect(await opened(b)).toBe(false);
  const active = await a.settings();
  expectStatus(
    await raw(a.admin + '/admin/desktop/reset', {
      method: 'POST',
      headers: { Origin: 'https://other.example', 'Content-Type': 'application/json' },
    }),
    403,
  );
  expect(await opened(a)).toBe(true);
  expectStatus(await a.adminCall('POST', 'desktop/reset'), 200);
  expect(await a.settings()).toEqual(active);
  await a.restart();
  expect(await opened(a)).toBe(false);
  expect((await a.settings()).reachable).toBe(true);
  expectStatus(await a.adminCall('POST', 'dev/reset'), 404);
  expectStatus(await raw(a.local + '/admin/desktop'), 404);
});

test('peer checks target only the selected peer and search only when requested', async () => {
  const caller = await instance('-timeout=2s');
  const owner = await instance();
  const peer = owner.peer('Enabled without grants');
  const remote = await owner.share(caller.peer('Caller'));
  const requests: { method?: string; path?: string; hasKey: boolean }[] = [];
  let status = 403;
  const endpoint = await listen(async (req, res) => {
    requests.push({ method: req.method, path: req.url, hasKey: 'x-api-key' in req.headers });
    res.writeHead(status, { 'Content-Type': 'application/xml' });
    res.end('<error code="102" description="private-provider-error"/>');
  });
  const other = await tunnelServer(caller, endpoint, '172.30.0.12', 9698);
  const before = await caller.share(other, peer);
  const check = (publicKey: string) => caller.adminCall('POST', 'peers/test', { publicKey });
  const search = (publicKey: string) => caller.adminCall('POST', 'peers/test', { publicKey, search: true });
  const reply = await check(peer.publicKey);
  expectStatus(reply, 200);
  const result = JSON.parse(reply.body.toString());
  expect(Number.isSafeInteger(result.latencyMs)).toBe(true);
  expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  expect(result).not.toHaveProperty('results');
  expectStatus(await search(peer.publicKey), 403, 'access denied');
  expect(requests).toEqual([]);

  expectStatus(await check(other.publicKey), 403, 'access denied');
  status = 200;
  const invalid = await check(other.publicKey);
  expectStatus(invalid, 502, 'invalid capabilities');
  expectPrivate(invalid.body, 'private-provider-error');
  status = 503;
  expectStatus(await search(other.publicKey), 502, 'HTTP 503');
  status = 200;
  const malformed = await search(other.publicKey);
  expectStatus(malformed, 502, 'RSS feed');
  expectPrivate(malformed.body, 'private-provider-error');
  expect(await caller.settings()).toEqual(before);
  expect(await owner.settings()).toEqual(remote);

  expectStatus(await caller.adminCall('POST', 'peers/test', other), 400);
  await caller.share({ ...other, enabled: false });
  expectStatus(await check(other.publicKey), 400, 'enabled peer');
  expectStatus(await search(other.publicKey), 400, 'enabled peer');
  expectStatus(await check(peer.publicKey), 400, 'saved');
  const caps = { method: 'GET', path: '/api?t=caps', hasKey: false };
  const query = { method: 'GET', path: '/api?extended=1&limit=100&offset=0&t=search', hasKey: false };
  expect(requests).toEqual([caps, caps, query, query]);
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
