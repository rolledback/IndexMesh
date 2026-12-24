import { randomBytes } from 'node:crypto';
import type { Page } from 'playwright';
import { test, expect, onTestFinished } from 'vitest';
import { visit } from '../helpers/browser';
import { instance, Instance, pair, password, peer, proxy } from '../helpers/server';
import { indexer } from '../helpers/indexer';
import { prowlarr } from '../helpers/prowlarr';

function bounds(page: Page, selector: string) {
  return page.locator(selector).evaluate((el) => {
    const { top, bottom, left, right } = el.getBoundingClientRect();
    return { top, bottom, left, right };
  });
}

async function notice(page: Page, text: string) {
  await page.locator('#notice').getByText(text, { exact: false }).waitFor();
  const box = await bounds(page, '#notice'),
    content = await bounds(page, '#body');
  const gap = content.bottom - box.bottom;
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(box.bottom - box.top);
  expect(box.left + box.right).toBeCloseTo(content.left + content.right, 0);
  if (await page.isVisible('#pending'))
    expect(box.bottom).toBeLessThanOrEqual((await bounds(page, '#pending')).top);
  return gap;
}

// Pause just the next real request so we can inspect transient feedback without sleeps.
async function holdRequest(page: Page, action: string) {
  const gate = Promise.withResolvers<void>();
  onTestFinished(() => gate.resolve());
  await page.route(
    `**/admin/${action}`,
    async (route) => {
      await gate.promise;
      await route.continue();
    },
    { times: 1 },
  );
  return gate.resolve;
}

test('theme follows the instance across browsers without saving the endpoint draft or moving the icons', async () => {
  const a = await instance();
  const { page } = await visit(a);
  page.setDefaultTimeout(5000);
  const openSettings = async (tab: typeof page) => {
    await tab.fill('#pw', password);
    await tab.click('#login button');
    await tab.getByRole('button', { name: 'Settings', exact: true }).click();
  };
  const palette = (tab: Page) =>
    tab.locator('body').evaluate((el) => {
      const { colorScheme, backgroundColor, color } = getComputedStyle(el);
      const intensity = (rgb: string) =>
        rgb
          .match(/\d+/g)!
          .slice(0, 3)
          .reduce((sum, c) => sum + Number(c), 0);
      return { colorScheme, backgroundColor, darkerThanText: intensity(backgroundColor) < intensity(color) };
    });
  await page.emulateMedia({ colorScheme: 'light' });
  await openSettings(page);
  const tabs = await page.locator('nav button').evaluateAll((buttons) =>
    buttons.map((button) => {
      const art = button.querySelector('img') ?? button.querySelector('use')!;
      return [
        button.getAttribute('aria-label') ?? button.textContent!.trim(),
        art instanceof HTMLImageElement ? art.src : art.getAttribute('href'),
        art instanceof HTMLImageElement ? art.naturalWidth > 0 : art.getBBox().width > 0,
      ];
    }),
  );
  expect(tabs).toEqual([
    ['Peers', await page.locator('link[rel=icon]').evaluate((el: HTMLLinkElement) => el.href), true],
    ['Prowlarr', '#tiger', true],
    ['Settings', '#gear', true],
    ['Lock', '#padlock', true],
  ]);
  expect(await page.getByRole('textbox').count()).toBe(1);
  expect(await page.getByRole('textbox', { name: 'Public WebSocket endpoint' }).isVisible()).toBe(true);
  expect(await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio').count()).toBe(2);
  expect(await page.getByRole('radio', { name: 'Dark' }).isChecked()).toBe(true);
  const dark = await palette(page);
  expect(dark).toMatchObject({ colorScheme: 'dark', darkerThanText: true });
  const draft = 'wss://draft.example/indexmesh';
  await page.fill('#endpoint', draft);
  const icons = () =>
    page.locator('.themes svg').evaluateAll((nodes) =>
      nodes.map((el) => {
        const art = el.querySelector('use')!;
        const { x, y, width, height } = art.getBoundingClientRect();
        return { x, y, width, height, symbol: art.getAttribute('href') };
      }),
    );
  const before = await icons();
  expect(before.map((i) => i.symbol)).toEqual(['#moon', '#sun']);
  for (const art of before) expect(Math.min(art.width, art.height)).toBeGreaterThan(0);
  const apply = await bounds(page, '#apply');
  const release = await holdRequest(page, 'theme');
  await page.getByRole('radio', { name: 'Dark' }).press('ArrowRight');
  const gap = await notice(page, 'Saving theme');
  expect(await bounds(page, '#apply')).toEqual(apply);
  release();
  expect(await notice(page, 'Theme saved')).toBeCloseTo(gap);
  expect(
    await page.getByRole('radio', { name: 'Light' }).evaluate((el) => el === document.activeElement),
  ).toBe(true);
  const light = await palette(page);
  expect(light).toMatchObject({ colorScheme: 'light', darkerThanText: false });
  expect(light.backgroundColor).not.toBe(dark.backgroundColor);
  expect(await icons()).toEqual(before);
  expect(await page.inputValue('#endpoint')).toBe(draft);
  expect((await a.settings()).endpoint).toBe('');
  const { page: other } = await visit(a);
  await other.waitForSelector('#pw');
  expect(await palette(other)).toEqual(light);
  await openSettings(other);
  expect(await other.getByRole('radio', { name: 'Light' }).isChecked()).toBe(true);
  expect(await other.inputValue('#endpoint')).toBe('');
  await page.click('#apply');
  await notice(page, 'Settings saved');
  expect(await a.settings()).toMatchObject({ theme: 'light', endpoint: draft });
  await other.setViewportSize({ width: 390, height: 800 });
  const otherDraft = 'wss://unsaved.example/mesh';
  await other.fill('#endpoint', otherDraft);
  await other.getByRole('radio', { name: 'Dark' }).click();
  await notice(other, 'settings changed; reload and try again');
  expect(await other.getByRole('radio', { name: 'Light' }).isChecked()).toBe(true);
  expect(await palette(other)).toEqual(light);
  expect(await other.inputValue('#endpoint')).toBe(otherDraft);
  await other.getByRole('button', { name: 'Revert' }).click();
  expect(await other.inputValue('#endpoint')).toBe('');
  expect(await a.settings()).toMatchObject({ theme: 'light', endpoint: draft });
  await page.route('**/admin/theme', (route) => route.abort(), { times: 1 });
  await page.getByRole('radio', { name: 'Dark' }).click();
  await notice(page, 'Failed to fetch');
  expect(await page.getByRole('radio', { name: 'Light' }).isChecked()).toBe(true);
  expect(await palette(page)).toEqual(light);
  await page.getByRole('radio', { name: 'Dark' }).check();
  await notice(page, 'Theme saved');
  await other.reload();
  await other.waitForSelector('#panel');
  expect(await palette(other)).toEqual(dark);
});

test('setup, correct failed credentials, pair, import Basic, change password and remove', async () => {
  const local = await prowlarr(),
    up = await indexer('aurora'),
    remote = await prowlarr(up.entry(1, 'Source'));
  const a = await new Instance().start(),
    b = await instance(),
    relay = await proxy(b);
  const other = await b.configure(remote, relay.endpoint);
  const { page } = await visit(a);
  page.setDefaultTimeout(5000);
  const click = (id: string) => page.click('#' + id);
  const wait = async (text: string) => page.getByText(text, { exact: false }).first().waitFor();
  await page.waitForSelector('#pw');
  const setup = await bounds(page, '#login button');
  await page.fill('#pw', password);
  await page.fill('#confirm', 'different');
  await page.click('#login button');
  await wait('passwords must match');
  expect(await bounds(page, '#login button')).toEqual(setup);
  expect((await bounds(page, '#error')).top).toBeGreaterThanOrEqual(setup.bottom);
  await page.fill('#confirm', password);
  expect(await page.locator('#error').textContent()).toBe('');
  await page.click('#login button');
  await page.fill('#url', local.url);
  await page.fill('#base', a.local);
  await page.fill('#apiKey', 'bad');
  await click('probe');
  const gap = await notice(page, 'rejected');
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await notice(page, 'rejected')).toBeCloseTo(gap);
  await page.fill('#apiKey', local.key);
  const apply = await bounds(page, '#apply');
  const probe = local.hold('discovery');
  await click('probe');
  await probe.wait();
  expect(await notice(page, 'Testing connection')).toBeCloseTo(gap);
  probe.release();
  expect(await notice(page, 'Prowlarr connected')).toBeCloseTo(gap);
  expect(await bounds(page, '#apply')).toEqual(apply);
  const save = local.hold('discovery');
  await click('apply');
  await save.wait();
  expect(await notice(page, 'Applying changes')).toBeCloseTo(gap);
  save.release();
  expect(await notice(page, 'Prowlarr settings saved')).toBeCloseTo(gap);
  await page.setViewportSize({ width: 1080, height: 768 });
  expect(await page.inputValue('#apiKey')).toBe('');
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  await settings.click();
  const key = await page.innerText('.key');
  other.peers = [{ ...peer(key), to: 'Basic', shared: [other.local[0].id] }];
  await b.save(other);
  await page.fill('#endpoint', 'wss://draft.example/indexmesh');
  await page.click('[data-view=peers]');
  await click('discard');
  await click('add');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: a.admin });
  const addPeer = await bounds(page, 'dialog [type=submit]');
  await page.locator('dialog').getByRole('button', { name: 'Copy my pairing details' }).click();
  await page.locator('dialog').getByText('Pairing details copied').waitFor();
  expect(await bounds(page, 'dialog [type=submit]')).toEqual(addPeer);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(key);
  await page.fill('[name=name]', 'Other');
  await page.fill('[name=key]', key);
  await page.fill('[name=endpoint]', relay.endpoint);
  await page.selectOption('[name=from]', 'Basic');
  await page.click('dialog [type=submit]');
  await page.locator('#formFeedback').getByText('unique public key', { exact: false }).waitFor();
  expect(await bounds(page, 'dialog [type=submit]')).toEqual(addPeer);
  const unchanged = await page.request.get(a.admin + '/admin/settings');
  expect((await unchanged.json()).peers).toEqual([]);
  await page.fill('[name=key]', other.publicKey);
  const resume = await holdRequest(page, 'settings');
  await page.click('dialog [type=submit]');
  await page.locator('#formFeedback').getByText('Saving…').waitFor();
  expect(await bounds(page, 'dialog [type=submit]')).toEqual(addPeer);
  resume();
  await notice(page, 'Other added');
  await b.online(key);
  await click('test');
  await notice(page, 'responded');
  await page.getByLabel('Import Combined feed').check();
  await page.setViewportSize({ width: 390, height: 800 });
  const importButton = await bounds(page, '#apply');
  const ping = await holdRequest(page, 'ping');
  await click('test');
  await notice(page, 'Testing connection');
  ping();
  await notice(page, 'responded');
  expect(await page.getByLabel('Import Combined feed').isChecked()).toBe(true);
  expect(local.entries()).toEqual([]);
  expect(await bounds(page, '#apply')).toEqual(importButton);
  await page.getByRole('button', { name: 'Dismiss' }).click();
  expect(await page.isVisible('#notice')).toBe(false);
  const validation = up.hold('caps');
  await click('apply');
  await validation.wait();
  await notice(page, 'Applying changes');
  expect(await bounds(page, '#apply')).toEqual(importButton);
  validation.release();
  await notice(page, 'Changes saved for Other');
  await page.setViewportSize({ width: 1080, height: 768 });
  expect(local.entries()[0].name).toBe('Combined feed (IndexMesh - Other)');
  await page.click('[data-view=prowlarr]');
  await click('managed');
  await page.fill('#priority', '41');
  await click('apply');
  await wait('settings saved');
  expect([...local.managed.values()][0].priority).toBe(41);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  expect(await page.inputValue('#priority')).toBe('25');
  await click('reset');
  expect(await page.inputValue('#priority')).toBe('41');
  await page.click('.peer-jump');
  await click('edit');
  const savePeer = await bounds(page, 'dialog [type=submit]');
  await page.selectOption('[name=from]', 'Off');
  await wait('Remove from Prowlarr: Combined feed');
  expect(await bounds(page, 'dialog [type=submit]')).toEqual(savePeer);
  await page.selectOption('[name=from]', 'Basic');
  await page.uncheck('[name=enabled]');
  await page.click('dialog [type=submit]');
  await wait('Disabled');
  expect(local.entries()).toEqual([]);
  await click('edit');
  await click('remove');
  await click('back');
  await click('edit');
  await click('remove');
  await page.click('button.confirm');
  await wait('No peers yet');
  await settings.click();
  expect(await page.inputValue('#endpoint')).toBe('');
  const endpoint = 'wss://public.example/mesh';
  await page.fill('#endpoint', endpoint);
  await click('apply');
  await notice(page, 'Settings saved');
  const actions = await bounds(page, '#change');
  await click('copyOwn');
  await notice(page, 'Pairing details copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${key}\n${endpoint}`);
  expect(await bounds(page, '#change')).toEqual(actions);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  const change = await bounds(page, '#change');
  await click('copyOwn');
  const manual = page.getByLabel('Pairing details', { exact: true });
  expect(await manual.inputValue()).toBe(`${key}\n${endpoint}`);
  expect(
    await manual.evaluate(
      (field: HTMLTextAreaElement) =>
        field.readOnly &&
        document.activeElement === field &&
        field.selectionStart === 0 &&
        field.selectionEnd === field.value.length,
    ),
  ).toBe(true);
  expect(await bounds(page, '#change')).toEqual(change);
  await click('change');
  await page.fill('[name=current]', 'wrong');
  await page.fill('[name=password]', 'changed');
  await page.fill('[name=confirm]', 'changed');
  const savePassword = await bounds(page, 'dialog [type=submit]');
  await page.click('dialog [type=submit]');
  await wait('incorrect password');
  expect(await bounds(page, 'dialog [type=submit]')).toEqual(savePassword);
  await page.fill('[name=current]', password);
  await page.click('dialog [type=submit]');
  await wait('Password changed');
  await click('lock');
  await page.fill('#pw', password);
  const unlock = await bounds(page, '#login button');
  await page.click('#login button');
  await wait('incorrect password');
  expect(await bounds(page, '#login button')).toEqual(unlock);
  expect((await bounds(page, '#error')).top).toBeGreaterThanOrEqual(unlock.bottom);
  await page.fill('#pw', 'changed');
  await page.click('#login button');
  await wait('No peers yet');
});

test('discovery, partial import failure and retry remain clear across reload', async () => {
  const available = await indexer('harbor'),
    empty = await indexer();
  const left = await prowlarr(),
    right = await prowlarr(available.entry(1, 'Working'), empty.entry(2, 'Empty'));
  const { a, b, x } = await pair(left, right);
  x.peers[0].from = 'Off';
  const off = await a.save(x);
  off.peers[0].from = 'Extended';
  await a.save(off);
  const { page } = await visit(a);
  page.setDefaultTimeout(5000);
  await page.fill('#pw', password);
  await page.click('#login button');
  await page.getByText('Refresh to discover indexers').waitFor();
  const y = await b.settings();
  const grants = y.peers[0].shared;
  y.peers[0].shared = [];
  const none = await b.save(y);
  await page.click('#refresh');
  await page.getByText('No indexers shared').waitFor();
  none.peers[0].shared = grants;
  await b.save(none);
  await page.click('#refresh');
  await page.getByLabel('Import Working').check();
  await page.getByLabel('Import Empty').check();
  await page.click('#apply');
  await notice(page, 'Prowlarr sync failed');
  expect(left.entries()).toHaveLength(1);
  await page.reload();
  await page.locator('#imports').getByText('Sync pending').waitFor();
  await page.click('[data-view=prowlarr]');
  await page.click('#managed');
  const pending = page.locator('#catalog tbody tr').filter({ hasText: 'Sync pending' });
  expect(await pending.count()).toBe(1);
  expect(await pending.innerText()).toContain('Empty (IndexMesh - Bob)');
  empty.releases.push(...available.releases);
  await page.getByRole('button', { name: 'Retry sync' }).click();
  await notice(page, 'Prowlarr refreshed');
  expect(await pending.count()).toBe(0);
  expect(left.entries().map((e) => e.name)).toEqual(['Working (IndexMesh - Bob)', 'Empty (IndexMesh - Bob)']);
  await page.locator('.peer-jump').first().click();
  await b.stop();
  await expect.poll(async () => (await a.settings()).latency[y.publicKey]).toBe(0);
  const working = page.getByLabel('Import Working');
  await working.uncheck();
  await page.click('#test');
  await notice(page, 'peer unavailable');
  expect(await working.isChecked()).toBe(false);
  await page.getByRole('button', { name: 'Revert' }).click();
  expect(await working.isChecked()).toBe(true);
  expect(left.entries()).toHaveLength(2);
});

test('100 peers and 100 real catalog rows: sticky headings, picker, overrides and grants', async () => {
  const source = await indexer('aurora'),
    other = await indexer('ember');
  const left = await prowlarr(other.entry(4, 'Local')),
    right = await prowlarr(
      ...Array.from({ length: 100 }, (_, i) =>
        source.entry(i + 1, `Indexer ${String(i + 1).padStart(3, '0')}`),
      ),
    );
  const { a, b, x, y } = await pair(left, right);
  y.peers[0].shared = y.local.map((l) => l.id);
  await b.save(y);
  const bob = x.peers[0];
  bob.shared = [];
  x.priority = 41;
  const pinned = x.catalog[bob.key][0].id;
  bob.selected = [pinned];
  bob.options[pinned] = { name: 'Pinned', priority: 17, tags: 'tv' };
  x.peers = Array.from({ length: 99 }, (_, i) =>
    peer(randomBytes(32).toString('base64'), '', `Peer ${i + 1}`),
  );
  x.peers.push(bob);
  await a.save(x);
  const { page } = await visit(a);
  page.setDefaultTimeout(5000);
  await page.fill('#pw', password);
  await page.click('#login button');
  await page.fill('#peerFilter', 'Bob');
  await page.press('#peerFilter', 'Enter');
  await page.click('#refresh');
  await notice(page, 'Found 100 indexers');
  expect(await page.locator('#imports tbody tr').count()).toBe(100);
  for (const width of [1280, 845, 390]) {
    await page.setViewportSize({ width, height: 800 });
    if (width === 390) {
      await page.click('#pickPeer');
      expect(await page.locator('#chooser .peer').count()).toBe(100);
      await page.fill('#mobileSearch', 'Bob');
      await page.press('#mobileSearch', 'Enter');
    } else {
      expect(
        await page.locator('#peers').evaluate((el) => el.scrollHeight > el.clientHeight && el.scrollTop > 0),
      ).toBe(true);
    }
    await page.locator('#imports').evaluate((el) => (el.scrollTop = el.scrollHeight));
    const top = (await page.locator('#imports').boundingBox())!.y;
    expect(Math.abs((await page.locator('#imports th').first().boundingBox())!.y - top)).toBeLessThan(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect((await page.locator('.content').boundingBox())!.x).toBe(
      ({ 1280: 267, 845: 210, 390: 10 } as Record<number, number>)[width],
    );
  }
  await page.fill('#feedFilter', '100');
  await page.getByLabel('Import Indexer 100').check();
  await page.getByLabel('Share Local').check();
  await page.getByLabel('Edit Indexer 100 settings').click();
  await page.fill('[name=name]', 'Favorite');
  await page.fill('[name=priority]', '9');
  await page.fill('[name=tags]', 'tv, movies');
  await page.click('dialog [type=submit]');
  await page.click('#apply');
  await notice(page, 'Changes saved for Bob');
  const favorite = left.entries().find((e) => e.name === 'Favorite')!;
  const unchanged = left.entries().find((e) => e.name === 'Pinned')!;
  const overrides = { name: 'Favorite', priority: 9, tags: [1, 2] };
  expect(left.managed.get(favorite.id)).toMatchObject(overrides);
  expect(left.tags.map((t) => t.label)).toEqual(['tv', 'movies']);
  const resetEntry = async () => {
    await page.getByLabel('Edit Indexer 100 settings').click();
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await page.click('dialog [type=submit]');
  };
  const calls = left.requestCount;
  await resetEntry();
  await page.getByRole('button', { name: 'Revert' }).click();
  expect(left.requestCount).toBe(calls);
  await page.getByLabel('Edit Indexer 100 settings').click();
  expect(await page.inputValue('dialog [name=name]')).toBe('Favorite');
  expect(await page.inputValue('dialog [name=tags]')).toBe('tv, movies');
  await page.click('#back');
  await resetEntry();
  await page.click('#apply');
  await notice(page, 'Changes saved for Bob');
  expect(left.managed.get(favorite.id)).toMatchObject({
    name: 'Indexer 100 (IndexMesh - Bob)',
    priority: 41,
    tags: [],
  });
  await page.click('[data-view=prowlarr]');
  await page.click('#managed');
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  const priority = (name: string) =>
    page.locator('#catalog tbody tr').filter({ hasText: name }).locator('td').last().innerText();
  expect(await priority('Indexer 100')).toBe('25');
  expect(await priority('Pinned')).toBe('17');
  expect(left.managed.get(favorite.id)?.priority).toBe(41);
  await page.click('#apply');
  await notice(page, 'Prowlarr settings saved');
  expect(left.managed.get(favorite.id)).toMatchObject({ priority: 25, tags: [] });
  expect(left.managed.get(unchanged.id)).toMatchObject({ name: 'Pinned', priority: 17, tags: [1] });
  expect(left.entries()).toHaveLength(2);
  expect((await a.settings()).peers.find((p) => p.key === bob.key)?.options).toEqual({
    [pinned]: bob.options[pinned],
  });
  await page.click('#local');
  await page.click('#pull');
  await page.getByText('Prowlarr refreshed', { exact: false }).waitFor();
  await page.click('.peer-jump');
  expect(await page.getByLabel('Share Local').isChecked()).toBe(true);
});
