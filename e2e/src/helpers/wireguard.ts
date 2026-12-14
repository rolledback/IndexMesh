import type { OutgoingHttpHeaders } from 'node:http';
import { onTestFinished, vi } from 'vitest';
import type { Peer } from './api-client';
import { listen, raw } from './http';
import { History } from './mock';
import { launch, tcpAddress, udpPort, type Instance } from './server';
import { one, parseXml, setLink, xml } from './xml';

export function viaID(peer: Peer) {
  return Buffer.from(peer.publicKey, 'base64').toString('hex');
}

async function bridge(target: Peer, ip: string, port: number, localPort: string, inbound: boolean) {
  const udp = await udpPort();
  const child = launch('bridge', [
    '-ip',
    ip,
    '-udp',
    String(udp),
    '-tcp',
    String(port),
    '-local',
    localPort,
    '-peer',
    target.tunnelAddress,
    '-endpoint',
    String(target.wireguardPort),
    '-key',
    target.publicKey,
    ...(inbound ? ['-inbound'] : []),
  ]);
  onTestFinished(() => child.stop());
  const publicKey = await vi.waitUntil(
    () => {
      child.checkRunning();
      return child.logs().match(/^[A-Za-z0-9+/]{43}=$/m)?.[0];
    },
    { timeout: 8000, interval: 30 },
  );
  return {
    name: 'test bridge',
    publicKey,
    tunnelAddress: ip,
    appPort: port,
    wireguardPort: udp,
    host: '127.0.0.1',
    enabled: true,
    reachable: true,
    indexers: [],
    forward: [],
  } satisfies Peer;
}

export async function tunnelClient(target: Instance, ip: string) {
  const remote = target.peer('remote');
  const local = `http://${await tcpAddress()}`;
  const peer = await bridge(remote, ip, remote.appPort, new URL(local).port, false);
  const host = `${remote.tunnelAddress}:${remote.appPort}`;
  return {
    peer,
    base: `http://${host}`,
    get: (path: string, headers?: OutgoingHttpHeaders, signal?: AbortSignal) =>
      raw(local + path, { headers: { host, ...headers }, signal, timeout: 12_000 }),
  };
}

export function tunnelServer(caller: Instance, local: string, ip: string, port: number) {
  return bridge(caller.peer('caller'), ip, port, new URL(local).port, true);
}

// Two separate real tunnel legs; observe HTTP in between without generating search results.
export async function observe(caller: Instance, owner: Instance) {
  const seen = new History();
  const out = await tunnelClient(owner, '172.30.0.10');
  let nextLink: string | undefined;
  const relay = await listen(async (req, res, signal) => {
    const path = req.url!;
    const params = new URL(path, out.base).searchParams;
    const op = params.get('t')!;
    seen.record(op, { id: 0, params, headers: req.headers });
    const reply = await out.get(path, req.headers, signal);
    let body = reply.body;
    if (nextLink !== undefined && op === 'search') {
      if (reply.status !== 200) throw new Error('Expected a successful peer search before changing its link');
      const feed = parseXml(body);
      setLink(one(one(feed, 'channel'), 'item'), nextLink);
      nextLink = undefined;
      body = Buffer.from(xml(feed));
    }
    const headers = { ...reply.headers };
    delete headers['transfer-encoding'];
    headers['content-length'] = String(body.length);
    res.writeHead(reply.status, headers).end(body);
  });
  const { tunnelAddress, appPort } = owner.peer('owner');
  const toOwner = await tunnelServer(caller, relay, tunnelAddress, appPort);
  return {
    seen,
    toOwner,
    fromCaller: out.peer,
    replaceNextLink(link: string) {
      nextLink = link;
    },
    get pending() {
      return nextLink !== undefined;
    },
  };
}
