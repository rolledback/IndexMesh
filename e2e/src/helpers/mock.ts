import { randomBytes } from 'node:crypto';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import { expect, onTestFinished } from 'vitest';
import { listen } from './http';

export interface Call {
  id: number;
  params: URLSearchParams;
  headers: IncomingHttpHeaders;
  method: string;
  body: string;
}

type Fault =
  | 'timeout'
  | 'error'
  | 'malformed'
  | 'invalid'
  | 'redirect'
  | 'missing location'
  | 'login page'
  | 'truncated'
  | 'http';

export function token() {
  return randomBytes(20).toString('hex');
}

export class History {
  private readonly requests = new Map<string, Call[]>();

  get requestCount() {
    return [...this.requests.values()].reduce((count, calls) => count + calls.length, 0);
  }

  calls(op: string): readonly Call[] {
    return this.requests.get(op) ?? [];
  }

  record(op: string, call: Call) {
    const calls = this.requests.get(op) ?? [];
    calls.push(call);
    this.requests.set(op, calls);
  }
}

export abstract class MockService extends History {
  readonly key = token();
  url!: string;
  canceled = 0;
  private readonly faults = new Map<string, Fault>();
  private readonly holds = new Map<string, Promise<void>>();

  fail(op: string, mode?: Fault) {
    if (mode) this.faults.set(op, mode);
    else this.faults.delete(op);
  }

  hold(op: string) {
    const gate = Promise.withResolvers<void>();
    const before = this.calls(op).length;
    this.holds.set(op, gate.promise);
    const release = () => {
      this.holds.delete(op);
      gate.resolve();
    };
    onTestFinished(release);
    return {
      wait: () =>
        expect
          .poll(() => this.calls(op).length, { timeout: 5000, message: `Waiting for ${op}` })
          .toBeGreaterThan(before),
      release,
    };
  }

  protected abstract route(url: URL): { op: string; id: number };
  protected abstract handle(op: string, call: Call, res: ServerResponse, signal: AbortSignal): Promise<void>;

  async start() {
    this.url = await listen(async (req, res, signal) => {
      const url = new URL(req.url!, this.url);
      const { op, id } = this.route(url);
      let body = '';
      for await (const chunk of req) body += chunk;
      const call = { id, params: url.searchParams, headers: req.headers, method: req.method!, body };
      this.record(op, call);
      if (op === 'unexpected') {
        res.writeHead(404).end();
        return;
      }
      await this.holds.get(op);
      if (signal.aborted) return;
      switch (this.faults.get(op)) {
        case undefined:
          return this.handle(op, call, res, signal);
        case 'timeout':
          signal.addEventListener('abort', () => this.canceled++, { once: true });
          return;
        case 'error':
          res.setHeader('Content-Type', 'application/xml');
          res.end('<?xml version="1.0"?><error code="100" description="private-provider-error"/>');
          return;
        case 'malformed':
          res.end('<rss><channel>');
          return;
        case 'invalid':
          res.end(
            '<rss><channel><title>Test indexer</title><item><title>no metadata</title></item></channel></rss>',
          );
          return;
        case 'redirect':
          res.writeHead(302, { Location: 'http://example.invalid/private' }).end();
          return;
        case 'missing location':
          res.writeHead(302).end();
          return;
        case 'login page':
          res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>Sign in</html>');
          return;
        case 'truncated':
          res.writeHead(200, {
            'Content-Type': op === 'search' ? 'application/rss+xml' : 'application/x-nzb',
            'Content-Length': 128 * 1024,
            Connection: 'close',
          });
          res.end((op === 'search' ? '<rss><channel>' : '<nzb>') + ' '.repeat(64 * 1024));
          return;
        case 'http':
          res.writeHead(503).end('private-provider-error');
      }
    });
    return this;
  }
}
