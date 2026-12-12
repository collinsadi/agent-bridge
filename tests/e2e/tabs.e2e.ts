import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Agent, findChrome, serveSite, startBrowser, tabIds, type Browser, type Site } from './harness.ts';

const chrome = findChrome();

describe.skipIf(!chrome)('sessions and tabs, in a real browser', () => {
  let browser: Browser;
  let site: Site;
  let agent: Agent;
  let other: Agent;

  beforeAll(async () => {
    site = await serveSite();
    browser = await startBrowser(chrome as string);
    agent = await Agent.start(browser.home, 'first-agent');
    await agent.waitForBrowser();
    other = await Agent.start(browser.home, 'second-agent');
  });

  afterAll(async () => {
    await agent?.close();
    await other?.close();
    await browser?.stop();
    await site?.close();
  });

  let tab: number;

  it('names the browser and opens a first tab when asked', async () => {
    const { text } = await agent.ok('tabs_context', { create_if_empty: true });
    expect(text).toMatch(/^Browser: Google Chrome for Testing/);
    expect(text).toContain('This session is "first-agent".');
    expect(tabIds(text)).toHaveLength(1);
    tab = tabIds(text)[0] as number;
  });

  it('goes to an address, follows history, and reloads', async () => {
    expect((await agent.ok('navigate', { tab_id: tab, url: site.url('form.html') })).text).toContain('titled "Agent Bridge test form"');
    expect((await agent.ok('navigate', { tab_id: tab, url: site.url('next.html') })).text).toContain('titled "The next page"');
    expect((await agent.ok('navigate', { tab_id: tab, url: 'back' })).text).toContain('form.html');
    expect((await agent.ok('navigate', { tab_id: tab, url: 'forward' })).text).toContain('next.html');
    expect((await agent.ok('navigate', { tab_id: tab, url: 'reload' })).text).toContain('titled "The next page"');
  });

  it('opens more tabs, and lists only its own', async () => {
    const opened = await agent.ok('tabs_create', { url: site.url('form.html') });
    const second = Number(/Opened tab (\d+)/.exec(opened.text)?.[1]);
    expect(opened.text).toContain('titled "Agent Bridge test form"');
    const theirs = await other.ok('tabs_context', { create_if_empty: true });
    expect(theirs.text).toContain('This session is "second-agent".');

    const mine = tabIds((await agent.ok('tabs_context')).text);
    expect(mine.sort()).toEqual([tab, second].sort());
    expect(mine).not.toContain(tabIds(theirs.text)[0]);
    await agent.ok('tabs_close', { tab_id: second });
    expect(tabIds((await agent.ok('tabs_context')).text)).toEqual([tab]);
  });

  it('keeps out of the tabs of other sessions', async () => {
    const theirs = tabIds((await other.ok('tabs_context')).text)[0];
    const answer = await agent.call('navigate', { tab_id: theirs, url: site.url('next.html') });
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/not one of this session's tabs/);
  });

  it('refuses the browser’s own pages', async () => {
    const answer = await agent.call('navigate', { tab_id: tab, url: 'chrome://settings' });
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/browser's own pages/);
  });
});
