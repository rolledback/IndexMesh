import { spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { expect, inject, onTestFinished, vi } from 'vitest';
import { Client, type Peer } from './api-client';
import { raw } from './http';

export async function tcpAddress() {
  await using listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const addr = listener.address();
  if (!addr || typeof addr === 'string') throw new Error('No loopback TCP address');
  return `127.0.0.1:${addr.port}`;
}

function hasCode(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code;
}

// Match WireGuard's separate wildcard sockets. A dual-stack bind alone can miss IPv4 conflicts.
export async function udpPort() {
  for (let attempt = 0; attempt < 16; attempt++) {
    await using ipv4 = createSocket('udp4');
    ipv4.bind(0, '0.0.0.0');
    await once(ipv4, 'listening');
    const { port } = ipv4.address();
    try {
      await using ipv6 = createSocket({ type: 'udp6', ipv6Only: true });
      ipv6.bind(port, '::');
      await once(ipv6, 'listening');
    } catch (error) {
      if (hasCode(error, 'EADDRINUSE')) continue;
      if (!hasCode(error, 'EAFNOSUPPORT')) throw error;
    }
    return port;
  }
  throw new Error('No common WireGuard UDP port available after 16 attempts');
}

function diagnostics(log: string) {
  return log.replace(/https?:\/\/\S+|[a-z0-9_+/=-]{24,}|apikey=\S+/gi, '[redacted]');
}

export function launch(name: 'indexmesh' | 'bridge', args: string[]) {
  const dir = inject('runDir');
  const child = spawn(join(dir, name), args, {
    env: name === 'indexmesh' ? { ...process.env, GOCOVERDIR: join(dir, 'counters') } : process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let reportedExit = false;
  for (const pipe of [child.stdout, child.stderr]) pipe.on('data', (chunk) => (output += chunk));
  const closed = once(child, 'close').then(([code, signal]) => ({ code, signal }));
  return {
    logs: () => output,
    async wait(timeoutMs: number) {
      const kill = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
      try {
        return await closed;
      } finally {
        clearTimeout(kill);
      }
    },
    async stop() {
      if (!reportedExit) child.kill('SIGTERM');
      const { code, signal } = await this.wait(8_000);
      if (!reportedExit && code !== 0)
        throw new Error(`${name} exited ${code ?? signal}: ${diagnostics(output)}`);
    },
    checkRunning() {
      if (child.exitCode !== null || child.signalCode !== null) {
        reportedExit = true;
        throw new Error(`${name} stopped before readiness: ${diagnostics(output)}`);
      }
    },
  };
}

export class Instance extends Client {
  private process?: ReturnType<typeof launch>;
  private prior = '';
  private identity!: Peer;
  readonly dir = mkdtempSync(join(inject('runDir'), 'instance-'));

  constructor(
    admin: string,
    local: string,
    readonly udp: number,
    private readonly flags: string[],
  ) {
    super(`http://${admin}`, `http://${local}`);
    onTestFinished(async () => {
      await this.stop();
      rmSync(this.dir, { recursive: true, force: true });
    });
  }

  private spawn(overrides: string[]) {
    if (this.process) throw new Error('Instance is already running');
    return launch('indexmesh', [
      '-config',
      this.dir,
      '-static',
      resolve('../frontend'),
      '-listen',
      new URL(this.admin).host,
      '-newznab',
      new URL(this.local).host,
      ...this.flags,
      ...overrides,
    ]);
  }

  async start(...overrides: string[]) {
    const child = (this.process = this.spawn(overrides));
    await vi.waitUntil(
      async () => {
        child.checkRunning();
        const r = await raw(this.admin + '/health', { timeout: 500 }).catch((error: unknown) => {
          if (hasCode(error, 'ECONNREFUSED')) return;
          throw error;
        });
        if (!r) return false;
        expect(r.status, 'IndexMesh readiness').toBe(200);
        expect(r.body.toString()).toBe('ok\n');
        return true;
      },
      { timeout: 8_000, interval: 30 },
    );
    const { publicKey, tunnelAddress, wireguardPort, appPort } = await this.settings();
    this.identity = {
      publicKey,
      tunnelAddress,
      wireguardPort,
      appPort,
      host: '127.0.0.1',
      reachable: true,
      enabled: true,
      name: 'peer',
      indexers: [],
      forward: [],
    };
    return this;
  }

  peer(name: string, ...indexers: number[]): Peer {
    return { ...this.identity, name, indexers, forward: [] };
  }

  async rejectStartup(overrides: string[], reason: string, ...privateValues: string[]) {
    const child = this.spawn(overrides);
    const result = await child.wait(8_000);
    const logs = child.logs();
    expect(result, diagnostics(logs)).toEqual({ code: 1, signal: null });
    expect(logs.includes(reason), `Expected ${reason}: ${diagnostics(logs)}`).toBe(true);
    expect(logs.includes(`settings: ${this.admin}`), 'announced readiness before failing').toBe(false);
    for (const value of privateValues) expect(logs.includes(value), 'private startup output').toBe(false);
  }

  logs() {
    return this.prior + (this.process?.logs() ?? '');
  }

  async stop() {
    const child = this.process;
    if (!child) return;
    this.process = undefined;
    await child.stop();
    this.prior += child.logs();
  }

  async restart() {
    await this.stop();
    await this.start();
  }
}

export async function installation(...flags: string[]) {
  const [admin, local, udp] = await Promise.all([tcpAddress(), tcpAddress(), udpPort()]);
  return new Instance(admin, local, udp, flags);
}

export async function instance(...flags: string[]) {
  const server = await installation(...flags);
  return server.start('-wireguard-port', String(server.udp));
}
