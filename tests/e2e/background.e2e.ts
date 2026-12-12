import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Agent, findChrome, serveSite, startBrowser, type Browser, type Site } from './harness.ts';

const chrome = findChrome();

/** How many frames the page draws in a second: none in a tab the browser is not drawing. */
const FRAMES_IN_A_SECOND = `new Promise((resolve) => {
  let frames = 0;
  const tick = () => { frames += 1; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  setTimeout(() => resolve(frames), 1000);
})`;

describe.skipIf(!chrome)("working behind the person's tab, in a real browser", () => {
  let browser: Browser;
  let site: Site;
  let agent: Agent;
  let tab: number;

  const person = <T>(expression: string) => browser.evaluate<T>('person.html', expression);
  const page = <T>(expression: string) => browser.evaluate<T>('form.html', expression);
  const computer = (action: string, args: Record<string, unknown> = {}) => agent.ok('computer', { tab_id: tab, action, ...args });

  async function refFor(query: string): Promise<string> {
    const found = (await agent.ok('find', { tab_id: tab, query })).text;
    const ref = /\[ref=(e\d+)\]/.exec(found)?.[1];
    if (!ref) throw new Error(`Nothing found for ${query}:\n${found}`);
    return ref;
  }

  /** The person's tab is in front, and has not been hidden since it opened. */
  async function expectPersonUndisturbed(): Promise<void> {
    expect(await person('document.visibilityState')).toBe('visible');
    expect(await person('window.changes')).toEqual([]);
  }

  beforeAll(async () => {
    site = await serveSite();
    browser = await startBrowser(chrome as string);
    agent = await Agent.start(browser.home);
    await agent.waitForBrowser();
    await browser.open(site.url('person.html'));
    const opened = await agent.ok('tabs_create', { url: site.url('form.html') });
    tab = Number(/Opened tab (\d+)/.exec(opened.text)?.[1]);
  });

  afterAll(async () => {
    await agent?.close();
    await browser?.stop();
    await site?.close();
  });

  it("opens the agent's tab behind the person's, and draws it as if it were in front", async () => {
    expect(tab).toBeGreaterThan(0);
    await expectPersonUndisturbed();
    expect((await agent.ok('tabs_context')).text).not.toMatch(new RegExp(`tab ${tab}:.*\\(active`));
    expect(await page('document.visibilityState')).toBe('visible');
    expect(await page<number>(FRAMES_IN_A_SECOND)).toBeGreaterThan(0);
  });

  it('sees, clicks, types, hovers, presses keys and scrolls without bringing its tab to the front', async () => {
    const shot = await computer('screenshot');
    expect(shot.images).toHaveLength(1);

    await computer('left_click', { ref: await refFor('Name field') });
    expect((await computer('type', { text: 'Ada' })).text).toMatch(/^Typed 3 characters into input "Name"/);
    expect(await page("document.querySelector('#name').value")).toBe('Ada');

    await computer('hover', { ref: await refFor('Hover over me') });
    expect(await page("document.querySelector('#hover-target').textContent")).toBe('Hovered');

    await page('document.activeElement.blur()');
    await computer('key', { text: 'x' });
    expect(await page("document.querySelector('#keys').textContent")).toBe('Last key: x');

    expect((await computer('scroll', { scroll_direction: 'down', scroll_amount: 5 })).text).toMatch(/scrolled to x=0, y=[1-9]/);

    await expectPersonUndisturbed();
  });

  it("answers a dialog that opens in its tab behind the person's", async () => {
    const clicked = await computer('left_click', { ref: await refFor('Ask before going on button') });
    expect(clicked.text).toMatch(/A confirm dialog opened saying "Proceed with the test\?"/);
    expect((await agent.ok('handle_dialog', { tab_id: tab, accept: true })).text).toBe(
      'Accepted a confirm dialog saying "Proceed with the test?".'
    );
    expect(await page("document.querySelector('#answer').textContent")).toBe('Proceeding');
    await expectPersonUndisturbed();
  });
});
