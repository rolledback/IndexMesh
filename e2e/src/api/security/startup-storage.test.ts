import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { expectPage, expectStatus } from '../../helpers/assertions';
import { indexer } from '../../helpers/indexer';
import { prowlarr } from '../../helpers/prowlarr';
import { installation, instance } from '../../helpers/server';
import { pair } from '../../helpers/topology';

test('a fresh installation refuses an occupied WireGuard port and binds it unchanged once freed', async () => {
  const s = await installation();
  const flags = ['-wireguard-port', String(s.udp)];
  {
    await using occupied = createSocket('udp4');
    occupied.bind(s.udp, '0.0.0.0');
    await once(occupied, 'listening');
    await s.rejectStartup(flags, 'address already in use');
    expect(readdirSync(s.dir)).toEqual([]);
  }

  await s.start(...flags);
  expect((await s.settings()).wireguardPort).toBe(s.udp);
  await using probe = createSocket('udp4');
  probe.bind(s.udp, '0.0.0.0');
  await expect(once(probe, 'listening')).rejects.toMatchObject({ code: 'EADDRINUSE' });
});

test.each(['WireGuard', 'administration', 'Newznab'] as const)(
  'occupied %s port does not persist failed startup overrides',
  async (kind) => {
    await using occupied = createSocket('udp4');
    occupied.bind(0, '0.0.0.0');
    await once(occupied, 'listening');
    const udp = String(occupied.address().port);
    await using listener = createServer().listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const addr = listener.address();
    if (!addr || typeof addr === 'string') throw new Error('Missing TCP address');
    const tcp = `127.0.0.1:${addr.port}`;
    const overrides = {
      WireGuard: ['-wireguard-port', udp],
      administration: ['-listen', tcp, '-tunnel', '172.20.1.8'],
      Newznab: ['-newznab', tcp, '-app-port', '12345'],
    };
    const s = await instance();
    const before = await s.settings();
    const key = await s.key();
    await s.stop();
    const files = ['settings.json', 'secrets.json'].map((name) => join(s.dir, name));
    const backup = files.map((file) => readFileSync(file));
    await s.rejectStartup(
      overrides[kind],
      kind === 'WireGuard' ? `UDP port ${udp}` : 'address already in use',
      key,
    );
    files.forEach((file, i) =>
      expect(readFileSync(file).equals(backup[i]), 'failed startup modified configuration').toBe(true),
    );
    // No pairing flags this time; both conflicting sockets are still open.
    await s.start();
    const after = await s.settings();
    for (const field of ['publicKey', 'wireguardPort', 'tunnelAddress', 'appPort'] as const) {
      expect(after[field], field).toBe(before[field]);
    }
    expect((await s.key()) === key).toBe(true);
  },
);

test('failed saves keep both the active and the persisted installation unchanged', async () => {
  const s = await instance();
  const key = await s.key();
  const initial = await s.settings();
  for (const file of ['secrets.json', 'settings.json']) {
    const path = join(s.dir, file);
    renameSync(path, path + '.old');
    mkdirSync(path, { mode: 0o700 });
    const reply =
      file === 'secrets.json' ? await s.adminCall('POST', 'key/rotate') : await s.updatePeers(true);
    expectStatus(reply, 500, 'cannot save');
    expectStatus(await s.setProwlarr('http://localhost:9696', 'unsaved'), 500, 'cannot save');
    rmdirSync(path);
    renameSync(path + '.old', path);
    expect(await s.settings()).toEqual(initial);
    expect((await s.key()) === key).toBe(true);
  }
  renameSync(s.dir, s.dir + '.offline');
  expectStatus(await s.adminCall('POST', 'key/rotate'), 500, 'cannot save');
  expect((await s.key()) === key).toBe(true);
  renameSync(s.dir + '.offline', s.dir);
  await s.restart();
  expect((await s.settings()).hasProwlarrKey).toBe(false);
  expect((await s.key()) === key).toBe(true);
});

test('invalid startup options and unusable directories fail before serving and recover on repair', async () => {
  const s = await instance();
  const key = await s.key();
  await s.stop();
  for (const [flag, value, reason] of [
    ['-timeout', '0', 'must be positive'],
    ['-download-ttl', '-1s', 'must be positive'],
    ['-config', join(s.dir, 'settings.json'), 'not a directory'],
    ['-static', join(s.dir, 'missing'), 'static directory'],
    ['-static', dirname(s.dir), 'outside the static directory'],
  ])
    await s.rejectStartup([flag, value], reason, key);
  if (process.geteuid?.() !== 0) {
    chmodSync(s.dir, 0o300);
    try {
      await s.rejectStartup([], 'permission denied', key);
    } finally {
      chmodSync(s.dir, 0o700);
    }
  }
  const marker = join(s.dir, '.initialized');
  unlinkSync(marker);
  mkdirSync(marker, { mode: 0o700 });
  await s.rejectStartup([], '.initialized', key);
  rmdirSync(marker);
  await s.start();
  expect((await s.key()) === key).toBe(true);
});

test('missing or malformed installation files never reset the saved key', async () => {
  const s = await instance();
  const key = await s.key();
  await s.stop();
  const files = ['settings.json', 'secrets.json'];
  const backup = files.map((file) => readFileSync(join(s.dir, file)));
  const restore = (file: string, i: number) => writeFileSync(join(s.dir, file), backup[i], { mode: 0o600 });
  for (const [i, file] of files.entries()) {
    const path = join(s.dir, file);
    unlinkSync(path);
    await s.rejectStartup([], `missing or unreadable ${file}`, key, 'bad-secret');
    writeFileSync(path, '{"bad-secret":', { mode: 0o600 });
    await s.rejectStartup([], `malformed ${file}`, key, 'bad-secret');
    restore(file, i);
  }
  for (const file of files) unlinkSync(join(s.dir, file));
  await s.rejectStartup([], 'missing or unreadable settings.json', key, 'bad-secret');
  files.forEach(restore);
  await s.rejectStartup(['-app-port', '65536'], 'valid listening ports', key, 'bad-secret');
  await s.start();
  expect((await s.key()) === key).toBe(true);
});

test('inconsistent backups are rejected without rewriting the affected file or losing restored grants', async () => {
  const a = await instance();
  const b = await instance();
  const p = await prowlarr((await indexer('aurora')).entry(7, 'shared'));
  await b.connect(p);
  await pair(a, b, 7);
  const key = await b.key();
  await b.stop();
  const badHost = { ...a.peer('A', 7), host: '127.0.0.1:51820' };
  const edits: [string, string, unknown, string][] = [
    ['settings.json', 'peers', null, 'incomplete settings'],
    ['settings.json', 'sourcePins', {}, 'available indexers'],
    ['settings.json', 'peers', [badHost], 'cannot resolve'],
    ['secrets.json', 'privateKey', 'dG9vLXNob3J0', 'invalid WireGuard private key'],
    ['secrets.json', 'prowlarrFor', 'http://other.invalid', 'configured together'],
  ];
  for (const [file, field, value, reason] of edits) {
    const path = join(b.dir, file);
    const original = readFileSync(path, 'utf8');
    const broken = JSON.stringify({ ...JSON.parse(original), [field]: value });
    writeFileSync(path, broken);
    await b.rejectStartup([], reason, key, p.key);
    expect(readFileSync(path, 'utf8') === broken, `overwrote invalid ${file}`).toBe(true);
    writeFileSync(path, original);
  }
  await b.start();
  expectPage(await a.query('t=search'), ['aurora']);
});
