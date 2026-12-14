import type { Page } from 'playwright';
import { expect, test } from 'vitest';
import { completed, visit } from '../helpers/browser';
import { instance } from '../helpers/server';

// Advance the browser's animation frames, never the game's position or state.
function player(page: Page) {
  async function wait(ms: number) {
    for (let frames = Math.ceil(ms / 100); frames > 0; frames--) {
      const frame = Math.round(ms / frames);
      await page.clock.fastForward(frame);
      ms -= frame;
    }
  }

  async function hold(keys: string, ms: number) {
    for (const key of keys.split('+')) await page.keyboard.down(key);
    await wait(ms);
    for (const key of keys.split('+')) await page.keyboard.up(key);
  }

  async function use(prompt: string, ms = 150) {
    expect(await page.locator('#action').innerText()).toContain(prompt);
    await page.keyboard.press('e');
    await wait(ms);
  }

  async function morning(coffee: boolean) {
    await hold('w', 2020);
    await use('Open front door');
    expect(await page.locator('#notice').innerText()).toContain('Locked');
    await hold('s', 1190);
    await use('Pick up keys and badge', 1550);
    if (coffee) {
      // Go through the side doorway before turning into the kitchen.
      await hold('d', 1650);
      await hold('w', 520);
      await use('Have a cup of coffee', 3300);
      await use('Inspect coffee pot');
      expect(await page.locator('#notice').innerText()).toContain('Not a drop');
      await hold('s', 520);
      await hold('a', 1650);
    }
    await hold('w', 1195);
    await use('Open front door', 150);
    await page.mouse.move(400, 320);
    await wait(1250);
    if (!coffee) {
      // Face the stem, walk through the east exit and return via the west side.
      await page.mouse.down();
      await page.mouse.move(565, 320, { steps: 5 });
      await page.mouse.up();
      await wait(100);
      await hold('w', 16230);
      await hold('d', 14620);
      await hold('s', 11520);
      await hold('d', 13150);
      await hold('w', 11475);
      await hold('d', 14990);
      await hold('s', 15730);
      await hold('a', 710);
    } else await hold('w+a', 720);
    await use('Get in car');
    await page.keyboard.press('e');
    expect(await page.locator('#notice').innerText()).toContain('Not parked');
  }

  async function neighborhood(retry: boolean) {
    // Sweep the inner curb once. After the crash take the direct route to the east exit.
    const straights = retry ? [5462, 4268, 2807] : [4915, 3720, 5709, 7990, 5709, 8539, 2260];
    for (const [i, duration] of straights.entries()) {
      await hold('w', duration);
      await hold(i === straights.length - 1 ? 'w+a' : 'w+d', 941);
    }
  }

  async function toFirstBend() {
    await hold('w', 2369);
    await hold('w+d', 1496);
    await hold('w', 4825);
    await hold('w+d', 1496);
    await hold('w', 6822);
    await hold('w+a', 1496);
    await hold('w', 2180);
    expect(await page.locator('#shutter').isVisible()).toBe(false);
    await hold('w+a', 1827);
  }

  return { wait, hold, use, morning, neighborhood, toFirstBend };
}

test('mouse look and strafing survive missed key releases without pointer capture', async () => {
  const { page } = await visit(await instance(), true);
  await page.evaluate(() =>
    Object.defineProperty(HTMLElement.prototype, 'requestPointerLock', { value: undefined }),
  );
  const { wait, hold, use } = player(page);
  await page.locator('#configure').click();
  await page.locator('#view').waitFor();
  const action = page.locator('#action');
  // A repeat from a key held during waking is not a new movement command.
  await page.keyboard.down('w');
  await wait(4000);
  await page.keyboard.down('w');
  await wait(830);
  await page.keyboard.up('w');
  expect(await action.isVisible()).toBe(false);
  await hold('w', 830);
  await hold('ArrowRight', 950);
  expect(await action.innerText()).toContain('Pick up keys and badge');
  await page.keyboard.down('d');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await wait(500);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.keyboard.down('d');
  await wait(535);
  await page.keyboard.up('d');
  expect(await action.innerText()).toContain('Pick up keys and badge');
  await hold('d', 535);
  expect(await action.isVisible()).toBe(false);
  await hold('a', 535);
  expect(await action.innerText()).toContain('Pick up keys and badge');
  await page.mouse.move(200, 340);
  await page.mouse.move(870, 340, { steps: 4 });
  await wait(150);
  expect(await action.isVisible()).toBe(false);
  await page.mouse.move(200, 340, { steps: 4 });
  await page.mouse.move(200, 50);
  await wait(150);
  expect(await action.isVisible()).toBe(false);
  await page.mouse.move(200, 340);
  await wait(150);
  await use('Pick up keys and badge', 350);
  expect(await action.isVisible()).toBe(false);
  expect(await page.locator('#notice').isVisible()).toBe(false);
  await page.keyboard.press('e');
  await hold('w', 300);
  await wait(930);
  expect(await page.locator('#notice').innerText()).toContain('pocketed');
  await hold('w', 1150);
  await use('Open front door', 1200);
  expect(await page.locator('#help').innerText()).toContain('Mouse look');
});

test(
  'first access, both resets, the quiet aisle and the first successful launch of Settings',
  {
    timeout: 180_000,
  },
  async () => {
    const server = await instance();
    const { page, browser, requests } = await visit(server, true);
    const { wait, hold, use, morning, neighborhood, toFirstBend } = player(page);
    const open = page.getByRole('button', { name: 'Configure Settings' });
    await open.click();
    await page.locator('#view').waitFor();
    expect(await page.evaluate(() => 'adventure' in window || 'resetTestCompletion' in window)).toBe(false);
    expect(await page.locator('#help').isVisible()).toBe(false);
    await hold('w', 1900);
    await wait(2250);
    expect(await page.locator('#help').innerText()).toContain('WASD');
    await morning(false);
    await neighborhood(false);
    await toFirstBend();
    await hold('w', 5170);
    expect(await page.locator('#shutter').isVisible()).toBe(true);
    await hold('w', 5770);
    expect(await page.locator('#failure').isVisible()).toBe(true);
    const failure = await page.locator('#failure').innerText();
    expect(failure).toContain('Asleep at the wheel');
    expect(failure).toContain('Try again.');
    expect(failure).not.toMatch(/coffee/i);
    expect(await completed(server)).toBe(false);
    await wait(6800);
    await morning(true);
    await neighborhood(true);
    await toFirstBend();
    await hold('w', 5170);
    expect(await page.locator('#shutter').isVisible()).toBe(false);
    await hold('w', 4510);
    await hold('w+d', 1827);
    await hold('w', 3590);
    await hold('s', 950);
    await page.keyboard.press('e');
    expect(await page.locator('#notice').innerText()).toContain('Not parked');
    // Brake before lifting the accelerator, then back out on a fresh press
    // without waiting for a frame of coasting between the two presses.
    await hold('w', 1910);
    await hold('w+s', 640);
    expect(await page.locator('#action').innerText()).toContain('Get out of car');
    await hold('s', 1450);
    expect(await page.locator('#action').isVisible()).toBe(false);
    await hold('w', 1590);
    await hold('s', 1000);
    await use('Get out of car', 1350);

    const speech = page.locator('#speech');
    const line = page.locator('#line');
    const choices = speech.getByRole('button').filter({ hasText: /^\d\./ });
    await hold('w', 1560);
    await wait(520);
    expect(await line.innerText()).toMatch(/^Did/);
    expect(await choices.count()).toBe(0);
    await line.click();
    await page.setViewportSize({ width: 320, height: 240 });
    expect(await speech.evaluate((panel) => panel.scrollHeight <= panel.clientHeight)).toBe(true);
    await choices.first().click();
    await page.setViewportSize({ width: 1080, height: 768 });
    await wait(2300);
    expect(await line.innerText()).toContain('Excellent');
    await choices.last().click();
    await wait(2300);
    expect(await line.innerText()).toContain('off the thread');
    await choices.last().click();
    await page.keyboard.press('Enter');
    expect(await line.innerText()).toContain('continued correspondence');
    await wait(1100);
    expect(await speech.isVisible()).toBe(false);
    expect(await page.locator('#shutter').isVisible()).toBe(false);

    await hold('d', 267);
    await hold('w', 1560);
    await hold('d', 585);
    await wait(3100);
    expect(await line.innerText()).toContain('microwave');
    await choices.filter({ hasText: 'Press Clear' }).click();
    await wait(1700);
    expect(await line.innerText()).toContain('time theft');
    await wait(2350);
    expect(await speech.isVisible()).toBe(false);
    expect(await completed(server)).toBe(false);
    // Each elevator reset lets us make a different mistake in Pam's conversation.
    const archive = 'printed it for the archive';
    for (const [answers, reaction] of [
      [['I unsubscribed.'], 'unsubscribe digest'],
      [[archive, 'just tell them'], 'Out loud?'],
      [[archive, 'Reply all.', 'Take them off.'], 'vote on their own removal'],
    ] as const) {
      await hold('w', 1560);
      await page.keyboard.press('Enter');
      expect(await line.innerText()).toContain('email');
      for (const answer of answers) {
        await choices.filter({ hasText: answer }).click();
        await page.keyboard.press('Enter');
      }
      expect(await line.innerText()).toContain(reaction);
      expect(await choices.count()).toBe(0);
      await wait(1600);
      expect(await speech.isVisible()).toBe(false);
    }

    const start = await page.evaluate(() => performance.now());
    await hold('a', 3365);
    await hold('w', 4960);
    await hold('d', 6710);
    await hold('w', 2170);
    await hold('a', 636);
    await hold('w', 980);
    expect((await page.evaluate(() => performance.now())) - start).toBeLessThan(120_000);
    await use('Sit at computer', 2350);
    expect(await page.locator('#desktop').isVisible()).toBe(true);
    expect(await page.evaluate(() => document.pointerLockElement)).toBeNull();
    expect(requests).not.toContain('/admin/settings');
    expect(await completed(server)).toBe(false);

    await page.route('**/admin/settings', (r) => r.fulfill({ status: 503, body: 'Unavailable' }), {
      times: 1,
    });
    await page.locator('#launch').click();
    await page.locator('#open-error').waitFor();
    expect(await page.locator('#settings').isVisible()).toBe(false);
    expect(await completed(server)).toBe(false);
    const initial = await server.settings();
    await page.route(
      '**/admin/settings',
      (r) => r.fulfill({ json: { revision: initial.revision, publicKey: initial.publicKey, peers: [] } }),
      { times: 1 },
    );
    await page.locator('#retry').click();
    await page.getByText('Invalid settings response.', { exact: false }).waitFor();
    expect(await page.locator('#settings').isVisible()).toBe(false);
    expect(await completed(server)).toBe(false);
    await page.route('**/admin/desktop', (r) => r.fulfill({ status: 500, json: { error: 'Disk full' } }), {
      times: 1,
    });
    await page.locator('#retry').click();
    await page.locator('#settings').waitFor();
    await page.getByText('Disk full', { exact: false }).waitFor();
    expect(await completed(server)).toBe(false);
    await page.locator('#url').fill('http://localhost:9696');
    await page.locator('#retry').click();
    await expect.poll(() => completed(server)).toBe(true);
    expect(await page.locator('#url').inputValue()).toBe('http://localhost:9696');
    expect(await page.locator('#public-key').inputValue()).toBe(initial.publicKey);
    await browser.close();
    await server.restart();
    const next = await visit(server);
    await next.page.locator('#settings').waitFor();
    expect(next.requests).not.toContain('/game.js');
    expect(await next.page.locator('#public-key').inputValue()).toBe(initial.publicKey);
  },
);
