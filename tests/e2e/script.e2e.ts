import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Agent, findChrome, serveSite, startBrowser, tabIds, type Browser, type Site } from './harness.ts';

const chrome = findChrome();

describe.skipIf(!chrome)('page text, JavaScript, console and network, in a real browser', () => {
  let browser: Browser;
  let site: Site;
  let agent: Agent;
  let tab: number;

  const js = async (code: string) => (await agent.ok('javascript', { tab_id: tab, code })).text;

  beforeAll(async () => {
    site = await serveSite();
    browser = await startBrowser(chrome as string);
    agent = await Agent.start(browser.home);
    await agent.waitForBrowser();
    tab = tabIds((await agent.ok('tabs_context', { create_if_empty: true })).text)[0] as number;
    await agent.ok('navigate', { tab_id: tab, url: site.url('form.html') });
    await browser.evaluate('form.html', 'new Promise((resolve) => setTimeout(resolve, 300))');
  });

  afterAll(async () => {
    await agent?.close();
    await browser?.stop();
    await site?.close();
  });

  it('reads the text of the page', async () => {
    const { text } = await agent.ok('get_page_text', { tab_id: tab });
    expect(text).toMatch(/^Title: Agent Bridge test form\nAddress: http:\/\/127\.0\.0\.1:\d+\/form\.html\n/);
    expect(text).toContain('Sign in to the test site');
    expect(text).toContain('This page is for the Agent Bridge end-to-end tests.');
  });

  it('runs JavaScript in the page and returns the value', async () => {
    expect(await js('document.title')).toBe('Agent Bridge test form');
    expect(await js('1 + 1')).toBe('2');
    expect(JSON.parse(await js('({ a: 1, list: [1, 2], when: undefined })'))).toEqual({ a: 1, list: [1, 2] });
    expect(await js("document.querySelector('#sign-in')")).toBe('<button type="submit" id="sign-in">Sign in</button>');
    expect(await js("await new Promise((resolve) => setTimeout(() => resolve('later'), 50))")).toBe('later');
    expect(await js('const circle = { name: "loop" }; circle.self = circle; circle')).toContain('"self": "[circular]"');
    expect(await js('let x = 5; x * 2')).toBe('10');
    expect(await js('let x = 6; x * 2')).toBe('12');
  });

  it('says what the code threw', async () => {
    const answer = await agent.call('javascript', { tab_id: tab, code: 'throw new TypeError("boom")' });
    expect(answer.isError).toBe(true);
    expect(answer.text).toBe('The code threw: TypeError: boom');
  });

  it('reads the console, including what was logged before it began collecting', async () => {
    const first = (await agent.ok('read_console', { tab_id: tab })).text;
    expect(first).toMatch(/^Collecting the console of tab \d+ from now on/);
    expect(first).toMatch(/\[log\] form page ready {2}\(http:\/\/127\.0\.0\.1:\d+\/form\.html:\d+\)/);
    expect(first).toContain('[warning] a test warning');
    expect(first).toContain('[log] ping {"pong":true}');

    await js("console.error('something broke', { code: 7 })");
    const errors = (await agent.ok('read_console', { tab_id: tab, level: 'error' })).text;
    expect(errors).toContain('[error] something broke {code: 7}');
    expect(errors).not.toContain('form page ready');
    const matched = (await agent.ok('read_console', { tab_id: tab, pattern: 'PING' })).text;
    expect(matched.split('\n')).toHaveLength(2);
  });

  it('lists the network requests, and the ones that failed', async () => {
    const all = (await agent.ok('read_network', { tab_id: tab })).text;
    expect(all).toMatch(/GET 200 OK document http:\/\/127\.0\.0\.1:\d+\/form\.html \(text\/html\)/);
    expect(all).toMatch(/GET 200 OK fetch http:\/\/127\.0\.0\.1:\d+\/api\/ping \(application\/json\)/);
    const failed = (await agent.ok('read_network', { tab_id: tab, failed_only: true })).text;
    expect(failed).toMatch(/GET 404 Not Found fetch http:\/\/127\.0\.0\.1:\d+\/missing\.json/);
    expect(failed).toContain('/favicon.ico');
    expect(failed).not.toContain('/api/ping');
  });

  it('says when the code opens a dialog, rather than waiting on it', async () => {
    const answer = await agent.ok('javascript', { tab_id: tab, code: 'alert("Hello from the test")' });
    expect(answer.text).toBe(
      'The code opened an alert dialog saying "Hello from the test", and waits for it. Answer it with handle_dialog.'
    );
  });
});
