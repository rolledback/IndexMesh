import { expect } from 'vitest';
import { raw, type Reply } from './http';

export interface Peer {
  name: string;
  publicKey: string;
  tunnelAddress: string;
  appPort: number;
  reachable: boolean;
  enabled: boolean;
  host: string;
  wireguardPort: number;
  indexers: number[] | null;
  forward: string[] | null;
}

export interface Settings {
  publicKey: string;
  tunnelAddress: string;
  appPort: number;
  wireguardPort: number;
  reachable: boolean;
  newznabPort: string;
  prowlarrUrl: string;
  hasProwlarrKey: boolean;
  peers: Peer[];
  indexers: { id: number; name: string }[] | null;
  revision: string;
}

export function saved(reply: Reply): Settings {
  expect(reply.status, 'settings request').toBe(200);
  const state: Settings = JSON.parse(reply.body.toString());
  expect(state.publicKey).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  expect(state.revision).toBeTruthy();
  expect(Array.isArray(state.peers)).toBe(true);
  return state;
}

export class Client {
  constructor(
    readonly admin: string,
    readonly local: string,
  ) {}

  adminCall(method: string, path: string, data?: unknown) {
    return raw(`${this.admin}/admin/${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  }

  async settings() {
    return saved(await this.adminCall('GET', 'settings'));
  }

  async key(action: 'reveal' | 'rotate' = 'reveal'): Promise<string> {
    const response = await this.adminCall('POST', `key/${action}`);
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const { key } = JSON.parse(response.body.toString());
    expect(typeof key === 'string' && key.length > 0).toBe(true);
    return key;
  }

  async setProwlarr(url: string, key: string) {
    const { revision } = await this.settings();
    return this.adminCall('PUT', 'prowlarr', { url, key, revision });
  }

  refresh() {
    return this.adminCall('POST', 'refresh');
  }

  async connect(prowlarr: { url: string; key: string }) {
    saved(await this.setProwlarr(prowlarr.url, prowlarr.key));
    return saved(await this.refresh());
  }

  async updatePeers(reachable: boolean, ...peers: Peer[]) {
    const { revision } = await this.settings();
    return this.adminCall('PUT', 'peers', { reachable, peers, revision });
  }

  async share(...peers: Peer[]) {
    return saved(await this.updatePeers(true, ...peers));
  }

  api(query: string, key: string, signal?: AbortSignal) {
    return raw(`${this.local}/indexmesh/api?${query}`, { headers: { 'X-Api-Key': key }, signal });
  }

  async query(query: string, signal?: AbortSignal) {
    return this.api(query, await this.key(), signal);
  }
}
