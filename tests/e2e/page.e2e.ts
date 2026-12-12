import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Agent, findChrome, serveSite, startBrowser, tabIds, type Browser, type Site } from './harness.ts';

const chrome = findChrome();

/** The reference on the line of the outline that contains the text. */
function refIn(outline: string, line: string): string {
  const found = outline.split('\n').find((candidate) => candidate.includes(line));
  const ref = found && /\[ref=(e\d+)\]/.exec(found)?.[1];
  if (!ref) throw new Error(`No ${line} in:\n${outline}`);
  return ref;
}

describe.skipIf(!chrome)('reading the page and filling forms, in a real browser', () => {
  let browser: Browser;
  let site: Site;
  let agent: Agent;
  let tab: number;
  let interactive = '';

  const page = <T>(expression: string) => browser.evaluate<T>('form.html', expression);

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

  it('lists what can be used on the page, with references', async () => {
    interactive = (await agent.ok('read_page', { tab_id: tab, filter: 'interactive' })).text;
    expect(interactive.split('\n')[0]).toMatch(/^Tab \d+: "Agent Bridge test form" http:\/\/127\.0\.0\.1:\d+\/form\.html$/);
    for (const line of [
      'textbox "Name"',
      'checkbox "Subscribe to news"',
      'combobox "Plan"',
      'button "Sign in"',
      'link "Go to the next page"'
    ]) {
      expect(interactive).toContain(line);
    }
  });

  it('reads the whole page as an outline', async () => {
    const outline = (await agent.ok('read_page', { tab_id: tab })).text;
    expect(outline).toMatch(/- heading "Sign in to the test site" \[level=1\] \[ref=e\d+\]/);
    expect(outline).toContain(': This page is for the Agent Bridge end-to-end tests.');
    expect(outline).toContain('Not signed in');
  });

  it('keeps the same reference for the same element', async () => {
    const again = (await agent.ok('read_page', { tab_id: tab, filter: 'interactive' })).text;
    expect(refIn(again, 'button "Sign in"')).toBe(refIn(interactive, 'button "Sign in"'));
  });

  it('finds elements from a description, and says where they are', async () => {
    const found = (await agent.ok('find', { tab_id: tab, query: 'Sign in button' })).text;
    expect(found.split('\n')[1]).toMatch(/^- button "Sign in" \[ref=e\d+\] at \[\d+,\d+\]$/);
    const bottom = (await agent.ok('find', { tab_id: tab, query: 'bottom of the page' })).text;
    expect(bottom).toContain('(out of view: scroll_to it)');
  });

  it('fills a form: text, a checkbox and a select', async () => {
    expect((await agent.ok('form_input', { tab_id: tab, ref: refIn(interactive, 'textbox "Name"'), value: 'Ada' })).text).toBe(
      'Set input "Name" to "Ada".'
    );
    expect((await agent.ok('form_input', { tab_id: tab, ref: refIn(interactive, 'checkbox "Subscribe'), value: true })).text).toBe(
      'Checked checkbox "Subscribe to news".'
    );
    expect((await agent.ok('form_input', { tab_id: tab, ref: refIn(interactive, 'combobox "Plan"'), value: 'Pro' })).text).toBe(
      'Chose "Pro" in select "Plan".'
    );
    expect(await page("[byId('name').value, byId('subscribe').checked, byId('plan').value].join()")).toBe('Ada,true,pro');
  });

  it('says what is wrong with a value it cannot set', async () => {
    const answer = await agent.call('form_input', { tab_id: tab, ref: refIn(interactive, 'combobox "Plan"'), value: 'Enterprise' });
    expect(answer.isError).toBe(true);
    expect(answer.text).toBe('No option "Enterprise". The options are "Free", "Team", "Pro".');
  });

  it('clicks an element by its reference', async () => {
    const clicked = await agent.ok('computer', { tab_id: tab, action: 'left_click', ref: refIn(interactive, 'button "Sign in"') });
    expect(clicked.text).toMatch(/^Clicked e\d+ on button "Sign in"\.$/);
    expect(await page("byId('status').textContent")).toBe('Signed in as Ada on the pro plan, subscribed');
  });

  it('scrolls an element into view', async () => {
    const outline = (await agent.ok('find', { tab_id: tab, query: 'bottom of the page' })).text;
    const ref = /\[ref=(e\d+)\]/.exec(outline)?.[1];
    expect((await agent.ok('computer', { tab_id: tab, action: 'scroll_to', ref })).text).toMatch(/^Scrolled e\d+ into view/);
    expect(await page<number>('scrollY')).toBeGreaterThan(1000);
  });

  it('lets go of references when the page changes', async () => {
    const ref = refIn(interactive, 'button "Sign in"');
    await agent.ok('navigate', { tab_id: tab, url: 'reload' });
    const answer = await agent.call('computer', { tab_id: tab, action: 'left_click', ref });
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(new RegExp(`has no element ${ref}\\. References last until the page navigates`));
  });
});
