import { expect, test } from 'vitest';
import { completed, visit } from '../helpers/browser';
import { indexer } from '../helpers/indexer';
import { prowlarr } from '../helpers/prowlarr';
import { instance } from '../helpers/server';

test('Settings preserves unsaved edits when minimized or when closing is canceled', async () => {
  const server = await instance();
  const saved = await server.settings();
  expect((await server.adminCall('POST', 'desktop')).status).toBe(200);
  const { page } = await visit(server);
  await page.locator('#settings').waitFor();
  const focus = () => page.evaluate(() => document.activeElement?.id);
  const url = page.locator('#url');
  const draft = 'http://localhost:9696/private';
  await url.fill(draft);
  await page.locator('#minimize').click();
  expect(await focus()).toBe('task');
  await page.locator('#task').click();
  expect(await focus()).toBe('program');
  for (const button of ['#close', '#replay']) {
    page.once('dialog', (d) => d.dismiss());
    await page.locator(button).click();
    expect(await url.isVisible()).toBe(true);
    expect(await url.inputValue()).toBe(draft);
  }
  page.once('dialog', (d) => d.accept());
  await page.locator('#close').click();
  expect(await focus()).toBe('launch');
  await page.keyboard.press('Enter');
  await page.locator('#settings').waitFor();
  expect(await focus()).toBe('program');
  expect(await url.inputValue()).toBe(saved.prowlarrUrl);
  expect(await server.settings()).toEqual(saved);
});

test('Settings tests each peer independently and preserves unsaved edits', async () => {
  const server = await instance('-timeout=2s');
  const owner = await instance();
  const unpaired = await instance();
  await owner.share(server.peer('Caller'));
  const before = await server.share(unpaired.peer('Unpaired'), owner.peer('Across the hall'));
  expect((await server.adminCall('POST', 'desktop')).status).toBe(200);
  const { page } = await visit(server);
  await page.setViewportSize({ width: 640, height: 480 });
  const draft = 'http://localhost:9696/unsaved';
  await page.locator('#url').fill(draft);
  const row = (name: string) => page.locator('.peer').filter({ hasText: name });
  const offline = row('Unpaired');
  const online = row('Across the hall');
  const testOffline = offline.getByRole('button', { name: 'Test connection' });
  await testOffline.click();
  expect(await testOffline.isDisabled()).toBe(true);
  await online.getByRole('button', { name: 'Test connection' }).click();
  await online.getByText(/^Connected in (under )?\d+ milliseconds?\.$/).waitFor();
  await offline.getByText(/connection timed out/).waitFor();
  expect(await testOffline.isEnabled()).toBe(true);
  expect(await page.locator('#url').inputValue()).toBe(draft);
  expect(await server.settings()).toEqual(before);
  await offline.getByRole('button', { name: 'Disable' }).click();
  await offline.getByRole('button', { name: 'Enable', exact: true }).waitFor();
  expect(await testOffline.isDisabled()).toBe(true);
});

test('the desktop edits live settings, handles validation and manages real grants', async () => {
  const server = await instance();
  const peer = (await instance()).peer('Across the hall');
  const service = await prowlarr((await indexer('aurora')).entry(7, 'Moonlight'));
  expect((await server.adminCall('POST', 'desktop')).status).toBe(200);
  const { page } = await visit(server);
  await page.locator('#settings').waitFor();
  await page.setViewportSize({ width: 640, height: 480 });
  await page.locator('#url').fill(service.url);
  await page.getByText('Save connection').click();
  await page.locator('#status.error').waitFor();
  expect(await page.locator('#url').inputValue()).toBe(service.url);
  await page.locator('#prowlarr-key').fill(service.key);
  await page.getByText('Save connection').click();
  await page.getByText('Connection saved.', { exact: false }).waitFor();
  expect(await page.locator('#prowlarr-key').inputValue()).toBe('');
  await page.locator('#refresh').click();
  await page.getByText('Moonlight #7').waitFor();
  await page.locator('#reachable').check();
  await expect.poll(async () => (await server.settings()).reachable).toBe(true);
  await page.locator('#add').click();
  const editor = page.getByRole('dialog');
  const name = editor.getByLabel('Friendly name');
  await name.fill(peer.name);
  await editor.getByLabel('WireGuard public key').fill(peer.publicKey);
  await editor.getByLabel('Tunnel address').fill('0.0.0.0');
  await editor.getByLabel('This peer is reachable').uncheck();
  await editor.getByLabel('Moonlight #7').check();
  const pending = Promise.withResolvers<void>();
  await page.route(
    '**/admin/peers',
    async (route) => {
      await pending.promise;
      await route.continue();
    },
    { times: 1 },
  );
  const request = page.waitForRequest('**/admin/peers');
  await editor.getByText('Save peer').click();
  await request;
  try {
    expect(await name.isEditable()).toBe(false);
    await page.keyboard.press('Escape');
    expect(await editor.isVisible()).toBe(true);
  } finally {
    pending.resolve();
  }
  await editor.getByText('unique private', { exact: false }).waitFor();
  expect(await name.isEditable()).toBe(true);
  expect(await name.inputValue()).toBe(peer.name);
  await editor.getByLabel('Tunnel address').fill(peer.tunnelAddress);
  await editor.getByText('Save peer').click();
  await editor.waitFor({ state: 'hidden' });
  expect((await server.settings()).peers).toMatchObject([
    { name: peer.name, publicKey: peer.publicKey, enabled: true, reachable: false, indexers: [7] },
  ]);
  await page.getByRole('button', { name: 'Disable' }).click();
  await page.getByRole('button', { name: 'Enable', exact: true }).waitFor();
  expect((await server.settings()).peers[0].enabled).toBe(false);
  await page.getByRole('button', { name: 'Enable', exact: true }).click();
  await page.getByRole('button', { name: 'Disable' }).waitFor();
  const downstream = (await instance()).peer('Downstairs');
  await page.locator('#add').click();
  await editor.getByLabel('Friendly name').fill(downstream.name);
  await editor.getByLabel('WireGuard public key').fill(downstream.publicKey);
  await editor.getByLabel('Tunnel address').fill(downstream.tunnelAddress);
  await editor.getByLabel('WireGuard host').fill(downstream.host);
  await editor.getByLabel('UDP port').fill(String(downstream.wireguardPort));
  await editor.getByText('Save peer').click();
  await editor.waitFor({ state: 'hidden' });
  await page.locator('.peer').filter({ hasText: peer.name }).getByText('Edit').click();
  expect(await editor.getByLabel('Moonlight #7').isChecked()).toBe(true);
  await editor.getByLabel(/Downstairs/).check();
  await editor.getByText('Save peer').click();
  await editor.waitFor({ state: 'hidden' });
  expect((await server.settings()).peers).toMatchObject([
    { enabled: true, indexers: [7], forward: [downstream.publicKey] },
    { host: downstream.host, wireguardPort: downstream.wireguardPort },
  ]);
  page.once('dialog', (d) => d.accept());
  const row = page.locator('.peer').filter({ hasText: downstream.name });
  await row.getByText('Remove').click();
  await row.waitFor({ state: 'detached' });
  const remaining = (await server.settings()).peers;
  expect(remaining).toHaveLength(1);
  expect(remaining[0].forward ?? []).toEqual([]);
  await page.locator('#reveal').click();
  await page.getByText('Hide key').waitFor();
  const original = await server.key();
  expect((await page.locator('#local-key').inputValue()) === original).toBe(true);
  await page.locator('#close').click();
  await page.locator('#launch').click();
  await page.locator('#settings').waitFor();
  expect(await page.locator('#local-key').inputValue()).toBe('');
  page.once('dialog', (d) => d.accept());
  await page.locator('#rotate').click();
  await page.getByText('Key replaced.', { exact: false }).waitFor();
  const key = await server.key();
  expect(key !== original && key === (await page.locator('#local-key').inputValue())).toBe(true);

  const saved = await server.settings();
  const replay = page.getByRole('button', { name: 'Replay adventure' });
  await page.route(
    '**/admin/desktop/reset',
    (route) => route.fulfill({ status: 500, json: { error: 'Disk full' } }),
    { times: 1 },
  );
  await replay.click();
  await page.getByText('Could not restart the adventure. Disk full').waitFor();
  expect(await completed(server)).toBe(true);
  await replay.click();
  await page.locator('#view').waitFor();
  expect(await completed(server)).toBe(false);
  expect(await server.settings()).toEqual(saved);
  expect((await server.key()) === key).toBe(true);
  await page.reload();
  await page.getByRole('button', { name: 'Configure Settings' }).waitFor();
});
