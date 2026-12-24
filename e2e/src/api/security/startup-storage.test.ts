import { spawnSync } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  writeFileSync,
  statSync,
  renameSync,
  mkdirSync,
  symlinkSync,
  chmodSync,
} from 'node:fs';
import { join } from 'node:path';
import { test, expect, inject } from 'vitest';
import { Instance, password, payload } from '../../helpers/server';
import { raw } from '../../helpers/http';

function launch(dir: string, args: string[] = [], host = '') {
  return spawnSync(
    join(inject('runDir'), 'indexmesh'),
    [
      '-config',
      dir,
      '-static',
      '../frontend',
      '-listen',
      '127.0.0.1:0',
      '-peer',
      '127.0.0.1:0',
      '-newznab',
      '127.0.0.1:0',
      ...args,
    ],
    {
      encoding: 'utf8',
      timeout: 3000,
      env: { ...process.env, GOCOVERDIR: inject('counters'), INDEXMESH_ADMIN_HOST: host },
    },
  );
}
test('setup contention, authenticated writes, session replacement, logout and host protections', async () => {
  const a = await new Instance().start();
  expect((await a.call('settings')).status).toBe(401);
  expect(JSON.parse((await a.call('session')).body.toString())).toEqual({
    setup: true,
    authenticated: false,
    theme: 'dark',
  });
  expect((await a.call('setup', { password, confirm: 'wrong' })).status).toBe(400);
  const results = await Promise.all([1, 2, 3].map(() => a.call('setup', { password, confirm: password })));
  expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  const cookie = results.find((r) => r.status === 200)!.headers['set-cookie']![0];
  expect(cookie).toContain('HttpOnly');
  expect(cookie).toContain('SameSite=Strict');
  const first = cookie.split(';')[0];
  await a.auth(false);
  const s = await a.settings();
  for (const path of ['desktop', 'key/reveal', 'key/rotate'])
    expect((await a.call(path, {})).status).toBe(404);
  for (const url of [a.listener, a.local])
    for (const path of ['/', '/admin/settings', '/api', '/indexmesh/api', '/health'])
      expect((await raw(url + path)).status).toBe(404);
  expect(
    (await raw(a.admin + '/admin/settings', { headers: { Host: 'other.invalid', Cookie: a.cookie } })).status,
  ).toBe(403);
  expect(
    (
      await raw(a.admin + '/admin/settings', {
        method: 'POST',
        headers: { Origin: 'https://other.invalid', 'Content-Type': 'application/json', Cookie: a.cookie },
      })
    ).status,
  ).toBe(403);
  expect((await raw(a.admin + '/admin/settings', { method: 'POST' })).status).toBe(415);
  expect((await a.call('password', { password, confirm: password, current: 'wrong' })).status).toBe(401);
  expect((await a.call('password', { password: 'new', confirm: 'new', current: password })).status).toBe(200);
  expect((await a.call('settings', undefined, first)).status).toBe(401);
  expect((await a.call('settings')).status).toBe(401);
  expect((await a.call('login', { password })).status).toBe(401);
  const login = await a.call('login', { password: 'new' });
  a.cookie = login.headers['set-cookie']![0].split(';')[0];
  expect((await a.call('settings', payload(s))).status).toBe(409);
  expect((await a.call('logout', {})).status).toBe(200);
  expect((await a.call('settings')).status).toBe(401);
  expect(launch(a.dir, ['-healthcheck', '-listen', new URL(a.admin).host]).status).toBe(0);
  expect(launch(a.dir, ['-healthcheck', '-listen', new URL(a.local).host]).status).toBe(1);
  await a.stop();
  expect(launch(a.dir, ['-healthcheck', '-listen', new URL(a.admin).host]).status).toBe(1);
});

test('failed setup write is not a login and is recoverable without a new identity', async () => {
  const node = await new Instance().start();
  const file = join(node.dir, 'settings.json'),
    original = readFileSync(file, 'utf8');
  renameSync(file, file + '.previous');
  mkdirSync(file);
  const rejected = await node.call('setup', { password, confirm: password });
  expect(rejected.status).toBe(500);
  expect(rejected.headers['set-cookie']).toBeUndefined();
  expect(JSON.parse((await node.call('session')).body.toString())).toEqual({
    authenticated: false,
    setup: true,
    theme: 'dark',
  });
  renameSync(file, file + '.blocked');
  renameSync(file + '.previous', file);
  await node.auth();
  expect(JSON.parse(readFileSync(file, 'utf8')).seed).toBe(JSON.parse(original).seed);
});

test('theme is shared at sign-in, persists independently and defaults to dark on older installations', async () => {
  const a = await new Instance().start();
  await a.auth();
  const initial = await a.settings();
  expect(initial).not.toHaveProperty('name');
  const light = { theme: 'light', revision: initial.revision };
  expect((await a.call('theme', light, '')).status).toBe(401);
  expect((await a.call('theme', { ...light, theme: 'standard' })).status).toBe(400);
  expect((await a.call('theme', { ...light, endpoint: 'wss://draft.example/peers' })).status).toBe(400);
  expect((await a.call('theme', { theme: 'light' })).status).toBe(409);
  expect(await a.settings()).toEqual(initial);
  const saved = await a.settings('theme', light);
  expect(saved.theme).toBe('light');
  expect((await a.call('theme', { ...light, theme: 'dark' })).status).toBe(409);
  expect((await a.call('settings', { ...payload(initial), priority: 19 })).status).toBe(409);
  expect(await a.settings()).toEqual(saved);
  await a.save({ ...saved, priority: 32 });
  await a.stop();
  await a.start();
  expect(JSON.parse((await a.call('session')).body.toString())).toEqual({
    authenticated: false,
    setup: false,
    theme: 'light',
  });
  await a.auth(false);
  expect(await a.settings()).toMatchObject({ theme: 'light', priority: 32, publicKey: initial.publicKey });
  await a.stop();
  const file = join(a.dir, 'settings.json');
  const prior = JSON.parse(readFileSync(file, 'utf8'));
  expect(prior).not.toHaveProperty('name');
  expect(prior.theme).toBe('light');
  delete prior.theme;
  writeFileSync(file, JSON.stringify(prior));
  await a.start();
  await a.auth(false);
  expect(await a.settings()).toMatchObject({ theme: 'dark', priority: 32, publicKey: initial.publicKey });
});

test('only recognized legacy state resets after binding; unrelated files survive, v2 fails closed', async () => {
  const a = new Instance(),
    file = join(a.dir, 'settings.json'),
    secret = join(a.dir, 'secrets.json'),
    marker = join(a.dir, '.initialized'),
    extra = join(a.dir, 'notes');
  const old = JSON.stringify({
    wireguardPort: 51820,
    tunnelAddress: '10.1.2.3',
    appPort: 9698,
    reachable: false,
    prowlarrUrl: '',
    sourcePins: {},
    peers: [],
    settingsOpened: true,
  });
  writeFileSync(file, old);
  writeFileSync(extra, 'unchanged');
  writeFileSync(marker, '');
  expect(launch(a.dir).status).toBe(1);
  writeFileSync(secret, '{}');
  expect(launch(a.dir).status).toBe(1);
  expect(readFileSync(file, 'utf8')).toBe(old);
  writeFileSync(
    secret,
    JSON.stringify({
      privateKey: Buffer.alloc(32, 4).toString('base64'),
      indexMeshKey: 'old'.repeat(12),
      prowlarrKey: '',
      prowlarrFor: '',
    }),
  );
  const blocker = await new Instance().start();
  for (const flags of [
    ['-listen', new URL(blocker.admin).host],
    ['-peer', new URL(blocker.listener).host],
    ['-newznab', new URL(blocker.local).host],
    ['-timeout', '0'],
    ['-static', a.dir],
    ['-static', join(a.dir, 'missing')],
    ['-ca', extra],
    ['-ca', join(a.dir, 'missing')],
  ]) {
    expect(launch(a.dir, flags).status).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe(old);
    expect(existsSync(secret)).toBe(true);
  }
  expect(launch(a.dir, [], 'bad/host').status).toBe(1);
  await a.start();
  await a.auth();
  const s = await a.settings();
  expect(s.peers).toEqual([]);
  expect(s.priority).toBe(25);
  expect(readFileSync(extra, 'utf8')).toBe('unchanged');
  expect(existsSync(secret)).toBe(false);
  const data = readFileSync(file, 'utf8');
  expect(data).not.toContain(password);
  expect(data).not.toContain('old'.repeat(12));
  expect(statSync(a.dir).mode & 0o777).toBe(0o700);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  for (const key of ['seed', 'passwordHash', 'indexMeshKey', 'prowlarrKey'])
    expect(s).not.toHaveProperty(key);
  await a.stop();
  chmodSync(file, 0o644);
  await a.start();
  expect((await a.call('setup', { password, confirm: password })).status).toBe(409);
  await a.auth(false);
  expect((await a.settings()).publicKey).toBe(s.publicKey);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const state = await a.settings();
  renameSync(file, file + '.original');
  mkdirSync(file);
  expect((await a.call('settings', { ...payload(state), priority: 42 })).status).toBe(500);
  expect((await a.call('theme', { revision: state.revision, theme: 'light' })).status).toBe(500);
  expect(await a.settings()).toEqual(state);
  expect(JSON.parse((await a.call('session', undefined, '')).body.toString()).theme).toBe('dark');
  await a.stop();
  renameSync(file, file + '.dir');
  symlinkSync(file + '.original', file);
  expect(launch(a.dir).status).toBe(1);
  renameSync(file, file + '.link');
  expect(launch(a.dir).status).toBe(1);
  for (const invalid of [
    '{',
    '{}',
    data + '{}',
    ...['seed', 'passwordHash', 'setup', 'peers', 'catalog', 'version', 'indexMeshKey', 'bindings'].map(
      (k) => {
        const x = JSON.parse(data);
        delete x[k];
        return JSON.stringify(x);
      },
    ),
    JSON.stringify({ ...JSON.parse(data), passwordHash: 'corrupt' }),
    JSON.stringify({ ...JSON.parse(data), theme: 'standard' }),
    JSON.stringify({ ...JSON.parse(data), seed: 'AQID' }),
    JSON.stringify({ ...JSON.parse(data), bindings: [{ Peer: s.publicKey, Route: 'broken' }] }),
  ]) {
    writeFileSync(file, invalid);
    expect(launch(a.dir).status).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe(invalid);
  }
  writeFileSync(file, data);
  renameSync(marker, marker + '.moved');
  expect(launch(a.dir).status).toBe(1);
});
