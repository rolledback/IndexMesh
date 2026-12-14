import { chromium } from 'playwright';
import { expect, onTestFinished } from 'vitest';
import type { Instance } from './server';

export async function visit(server: Instance, pauseClock = false) {
  const browser = await chromium.launch();
  onTestFinished(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1080, height: 768 } });
  const errors: string[] = [];
  const requests: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin !== server.admin) errors.push(`Unexpected origin: ${url.origin}`);
    requests.push(url.pathname);
  });
  onTestFinished(() => expect(errors).toEqual([]));
  if (pauseClock) {
    const time = Date.UTC(2026, 0, 1);
    await page.clock.install({ time });
    await page.clock.pauseAt(time + 60_000);
  }
  await page.goto(server.admin);
  return { page, browser, requests };
}

export async function completed(server: Instance) {
  const result = await server.adminCall('GET', 'desktop');
  expect(result.status).toBe(200);
  return JSON.parse(result.body.toString()).opened;
}
