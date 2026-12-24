import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { expect, inject, onTestFinished } from 'vitest';
import { raw } from './http';
import type { MockProwlarr } from './prowlarr';

export interface Source {
  id: string;
  name: string;
}
export interface Peer {
  name: string;
  key: string;
  endpoint: string;
  enabled: boolean;
  from: string;
  to: string;
  shared: string[];
  selected: string[];
  options: Record<string, { priority?: number; name?: string; tags?: string }>;
}
export interface Settings {
  theme: 'dark' | 'light';
  publicKey: string;
  url: string;
  base: string;
  endpoint: string;
  priority: number;
  revision: string;
  peers: Peer[];
  local: Source[];
  catalog: Record<string, Source[]>;
  latency: Record<string, number>;
  pending: Record<string, string[]>;
}
export function peer(key: string, endpoint = '', name = 'Bob'): Peer {
  return {
    name,
    key,
    endpoint,
    enabled: true,
    from: 'Off',
    to: 'Off',
    shared: [],
    selected: [],
    options: {},
  };
}
export const password = 'temporary password';
export class Instance {
  readonly dir = mkdtempSync(join(inject('runDir'), 'node-'));
  admin = '';
  local = '';
  listener = '';
  cookie = '';
  logs = '';
  child?: ChildProcess;
  constructor() {
    onTestFinished(() => this.stop());
  }
  async start(...args: string[]) {
    const host = (s: string) => s.replace('http://', '') || '127.0.0.1:0';
    const child = (this.child = spawn(
      join(inject('runDir'), 'indexmesh'),
      [
        '-config',
        this.dir,
        '-static',
        '../frontend',
        '-listen',
        host(this.admin),
        '-newznab',
        host(this.local),
        '-peer',
        host(this.listener),
        '-ca',
        join(inject('runDir'), 'cert.pem'),
        '-timeout',
        '4s',
        ...args,
      ],
      { env: { ...process.env, INDEXMESH_ADMIN_HOST: '', GOCOVERDIR: inject('counters') } },
    ));
    this.logs = '';
    this.cookie = '';
    child.stderr.on('data', (d) => (this.logs += d));
    await expect
      .poll(
        () => {
          if (child.exitCode !== null) throw new Error(this.logs);
          return this.logs;
        },
        { timeout: 5000 },
      )
      .toContain('peer: ');
    const match = this.logs.match(/settings: (\S+); Newznab: (\S+); peer: (\S+)/)!;
    [, this.admin, this.local, this.listener] = match;
    expect((await raw(this.admin + '/health')).status).toBe(200);
    return this;
  }
  async stop() {
    const c = this.child;
    if (!c || c.exitCode !== null || c.signalCode) return;
    const exit = once(c, 'exit');
    c.kill('SIGTERM');
    await exit;
  }
  call(action: string, body?: unknown, cookie = this.cookie) {
    return raw(this.admin + '/admin/' + action, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  async auth(setup = true) {
    const r = await this.call(
      setup ? 'setup' : 'login',
      setup ? { password, confirm: password } : { password },
    );
    expect(r.status, r.body.toString()).toBe(200);
    this.cookie = r.headers['set-cookie']![0].split(';')[0];
    return this;
  }
  async settings(action = 'settings', body?: unknown): Promise<Settings> {
    const r = await this.call(action, body);
    expect(r.status, r.body.toString()).toBe(200);
    return JSON.parse(r.body.toString());
  }
  save(s: Settings, apiKey = '') {
    return this.settings('settings', payload(s, apiKey));
  }
  async configure(prowl: MockProwlarr, endpoint = '') {
    return this.save({ ...(await this.settings()), endpoint, url: prowl.url, base: this.local }, prowl.key);
  }
  async online(key: string) {
    await expect
      .poll(async () => (await this.settings()).latency[key] ?? 0, { timeout: 10000 })
      .toBeGreaterThan(0);
  }
}
export async function instance() {
  return (await new Instance().start()).auth();
}
export function payload({ revision, endpoint, url, base, priority, peers }: Settings, apiKey = '') {
  return { revision, endpoint, url, base, priority, peers, apiKey };
}

export async function proxy(node: Instance, path = '/indexmesh') {
  const pem = (file: string) => readFileSync(join(inject('runDir'), file + '.pem'));
  const server = createServer({ key: pem('key'), cert: pem('cert') });
  const sockets = new Set<Socket>();
  let attempts = 0;
  server.on('upgrade', (req, socket, head) => {
    attempts++;
    if (req.url !== path || req.headers['sec-websocket-extensions']) return socket.destroy();
    const upstream = connect(Number(new URL(node.listener).port), '127.0.0.1');
    sockets.add(upstream);
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
    upstream.on('close', () => {
      sockets.delete(upstream);
      socket.destroy();
    });
    socket.on('close', () => upstream.destroy());
    upstream.write(
      `GET ${path} HTTP/1.1\r\n${req.rawHeaders.map((v, i) => v + (i % 2 ? '\r\n' : ': ')).join('')}\r\n`,
    );
    upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('Missing proxy address');
  const drop = () => {
    for (const s of sockets) s.destroy();
  };
  onTestFinished(() => {
    drop();
    server.close();
  });
  return { endpoint: `wss://127.0.0.1:${addr.port}${path}`, drop, attempts: () => attempts };
}
export async function pair(left: MockProwlarr, right: MockProwlarr) {
  const a = await instance(),
    b = await instance(),
    relay = await proxy(a);
  const x = await a.configure(left, relay.endpoint),
    y = await b.configure(right);
  x.peers = [{ ...peer(y.publicKey), from: 'Extended', to: 'Basic', shared: x.local.map((i) => i.id) }];
  y.peers = [
    {
      ...peer(x.publicKey, relay.endpoint, 'Alice'),
      from: 'Basic',
      to: 'Extended',
      shared: y.local.slice(0, 2).map((i) => i.id),
    },
  ];
  await a.save(x);
  await b.save(y);
  await a.online(y.publicKey);
  const catalog = await a.settings('catalog', { key: y.publicKey });
  return { a, b, relay, x: catalog, y: await b.settings(), feeds: catalog.catalog[y.publicKey] };
}
