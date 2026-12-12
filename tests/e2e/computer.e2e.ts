import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Agent, findChrome, serveSite, startBrowser, tabIds, type Browser, type Site } from './harness.ts';

const chrome = findChrome();
const shortcut = process.platform === 'darwin' ? 'cmd' : 'ctrl';

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

describe.skipIf(!chrome)('seeing and using a page, in a real browser', () => {
  let browser: Browser;
  let site: Site;
  let agent: Agent;
  let tab: number;
  /** Screenshot pixels per CSS pixel. */
  let scale = 1;

  const page = <T>(expression: string) => browser.evaluate<T>('form.html', expression);

  /** The middle of an element, in the pixels of the latest screenshot. */
  async function centre(selector: string, dx = 0.5): Promise<[number, number]> {
    const rect = await page<Rect>(
      `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`
    );
    return [Math.round((rect.x + rect.width * dx) * scale), Math.round((rect.y + rect.height / 2) * scale)];
  }

  const computer = (action: string, args: Record<string, unknown> = {}) => agent.ok('computer', { tab_id: tab, action, ...args });

  beforeAll(async () => {
    site = await serveSite();
    browser = await startBrowser(chrome as string);
    agent = await Agent.start(browser.home);
    await agent.waitForBrowser();
    tab = tabIds((await agent.ok('tabs_context', { create_if_empty: true })).text)[0] as number;
    await agent.ok('navigate', { tab_id: tab, url: site.url('form.html') });
  });

  afterAll(async () => {
    await agent?.close();
    await browser?.stop();
    await site?.close();
  });

  it('takes a screenshot sized for the agent', async () => {
    const shot = await computer('screenshot');
    expect(shot.images).toHaveLength(1);
    expect(shot.images[0]?.mimeType).toBe('image/jpeg');
    expect(Buffer.from(shot.images[0]?.data ?? '', 'base64').subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    const [, width] = /, (\d+)×(\d+)\./.exec(shot.text) ?? [];
    expect(shot.text).toMatch(/scrolled to x=0, y=0/);
    scale = Number(width) / (await page<number>('innerWidth'));
    expect(scale).toBeGreaterThan(0);
  });

  it('clicks a field, names it, and types into it', async () => {
    const clicked = await computer('left_click', { coordinate: await centre('#name') });
    expect(clicked.text).toMatch(/^Clicked at \[\d+,\d+\] on textbox "Name"\.$/);
    expect((await computer('type', { text: 'Ada Lovelace' })).text).toBe('Typed 12 characters into input "Name".');
    expect(await page('document.querySelector("#name").value')).toBe('Ada Lovelace');
  });

  it('selects all with the platform shortcut, and types over it', async () => {
    await computer('key', { text: `${shortcut}+a` });
    await computer('type', { text: 'Grace Hopper' });
    expect(await page('document.querySelector("#name").value')).toBe('Grace Hopper');
    await computer('key', { text: 'Backspace Backspace' });
    expect(await page('document.querySelector("#name").value')).toBe('Grace Hopp');
  });

  it('types several lines into a text area', async () => {
    await computer('left_click', { coordinate: await centre('#notes') });
    await computer('type', { text: 'line one\nline two' });
    expect(await page('document.querySelector("#notes").value')).toBe('line one\nline two');
  });

  it('presses a button, and the page reacts', async () => {
    const clicked = await computer('left_click', { coordinate: await centre('#sign-in') });
    expect(clicked.text).toContain('on button "Sign in"');
    expect(await page('document.querySelector("#status").textContent')).toBe('Signed in as Grace Hopp on the free plan');
  });

  it('hovers, and double-clicks a word to select it', async () => {
    expect((await computer('hover', { coordinate: await centre('#hover-target') })).text).toContain('Moved the mouse');
    expect(await page('document.querySelector("#hover-target").textContent')).toBe('Hovered');
    await computer('double_click', { coordinate: await centre('#intro', 0.02) });
    expect(await page('getSelection().toString().trim()')).toBe('This');
  });

  it('presses keys on the page itself', async () => {
    await page('document.activeElement.blur()');
    await computer('key', { text: 'x' });
    expect(await page('document.querySelector("#keys").textContent')).toBe('Last key: x');
  });

  it('scrolls, and says where the page is', async () => {
    const scrolled = await computer('scroll', { scroll_direction: 'down', scroll_amount: 5 });
    const y = await page<number>('scrollY');
    expect(y).toBeGreaterThan(0);
    expect(scrolled.text).toContain(`y=${Math.round(y)}`);
    await computer('scroll', { scroll_direction: 'up', scroll_amount: 30 });
    expect(await page<number>('scrollY')).toBe(0);
  });

  it('zooms into a region', async () => {
    const zoomed = await computer('zoom', { region: [0, 0, 200, 100] });
    expect(zoomed.images).toHaveLength(1);
    expect(zoomed.text).toMatch(/enlarged to \d+×\d+/);
  });

  it('refuses coordinates off the screenshot', async () => {
    const answer = await agent.call('computer', { tab_id: tab, action: 'left_click', coordinate: [99999, 5] });
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/outside the screenshot/);
  });

  it('says when a click opens a dialog, rather than waiting on it', async () => {
    const clicked = await computer('left_click', { coordinate: await centre('#ask') });
    expect(clicked.text).toMatch(/A confirm dialog opened saying "Proceed with the test\?"/);
    const blocked = await agent.call('computer', { tab_id: tab, action: 'screenshot' });
    expect(blocked.isError).toBe(true);
    expect(blocked.text).toMatch(/handle_dialog/);
  });
});
