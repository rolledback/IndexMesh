import { once } from 'node:events';
import {
  createServer,
  request,
  type IncomingHttpHeaders,
  type OutgoingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { onTestFinished } from 'vitest';

export interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

interface Options {
  method?: string;
  headers?: OutgoingHttpHeaders;
  body?: string;
  signal?: AbortSignal;
  timeout?: number;
}

export class InterruptedStream extends Error {
  constructor(
    readonly received: number,
    cause: Error,
  ) {
    super(`Incomplete response after ${received} bytes`, { cause });
  }
}

// Keep redirects, Host, repeated Via fields and partial streams visible to tests.
export function raw(url: string, options: Options = {}): Promise<Reply> {
  const timeout = AbortSignal.timeout(options.timeout ?? 20_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      { method: options.method, headers: options.headers, signal, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', (err) => reject(new InterruptedStream(Buffer.concat(chunks).length, err)));
        res.on('end', () =>
          resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }),
        );
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}

export async function listen(
  handler: (req: IncomingMessage, res: ServerResponse, signal: AbortSignal) => Promise<void>,
) {
  const errors: unknown[] = [];
  const server = createServer((req, res) => {
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    handler(req, res, controller.signal).catch((error) => {
      if (!controller.signal.aborted) errors.push(error);
      res.destroy();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    if (errors.length) throw new AggregateError(errors, 'HTTP fixture failed');
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('No loopback TCP listener');
  return `http://127.0.0.1:${addr.port}`;
}
