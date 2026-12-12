import { execFileSync } from 'node:child_process';
import { EXTENSION_ID } from '@agent-bridge/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Agent, BUNDLE, findChrome, serveSite, startBrowser, tabIds, type Browser, type Site } from './harness.ts';

const chrome = findChrome();
const POPUP = `chrome-extension://${EXTENSION_ID}/popup.html`;

describe.skipIf(!chrome)('the popup: pausing agents and stopping a session, in a real browser', () => {
  let browser: Browser;
  let site: Site;
  let agent: Agent;
  let tab: number;

  const popup = <T>(expression: string) => browser.evaluate<T>('popup.html', expression);
  const text = (id: string) => popup<string>(`document.getElementById('${id}').textContent`);
  const click = (selector: string) => popup(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const screenshot = () => agent.call('computer', { tab_id: tab, action: 'screenshot' });

  /** Waits for the popup to show something: it renders when the service worker answers. */
  async function until(read: () => Promise<unknown>, want: (value: unknown) => boolean): Promise<void> {
    let last: unknown;
    for (let tries = 0; tries < 50; tries += 1) {
      last = await read();
      if (want(last)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`The popup still shows ${JSON.stringify(last)}.`);
  }

  function hostSaysPaused(): boolean {
    const statuses = JSON.parse(
      execFileSync(process.execPath, [BUNDLE, 'status', '--json'], {
        env: { ...process.env, AGENT_BRIDGE_HOME: browser.home },
        encoding: 'utf8'
      })
    ) as { welcome?: { paused: boolean } }[];
    return statuses[0]?.welcome?.paused === true;
  }

  beforeAll(async () => {
    site = await serveSite();
    browser = await startBrowser(chrome as string);
    agent = await Agent.start(browser.home);
    await agent.waitForBrowser();
    tab = tabIds((await agent.ok('tabs_context', { create_if_empty: true })).text)[0] as number;
    await agent.ok('navigate', { tab_id: tab, url: site.url('form.html') });
    await browser.open(POPUP);
  });

  afterAll(async () => {
    await agent?.close();
    await browser?.stop();
    await site?.close();
  });

  it('shows the connection and the agent using the browser', async () => {
    await until(
      () => text('link-state'),
      (value) => /^Connected to agent-bridge \d+\.\d+\.\d+$/.test(String(value))
    );
    expect(await popup("[...document.querySelectorAll('#sessions li')].map((item) => item.innerText.replace(/\\s+/g, ' '))")).toEqual([
      'e2e-agent 1 tab Stop'
    ]);
    expect(await popup("document.getElementById('no-sessions').hidden")).toBe(true);
    expect(await popup('chrome.action.getBadgeText({})')).toBe('1');
  });

  it('pauses every agent, tells the program, and resumes', async () => {
    await click('#pause');
    await until(
      () => text('pause'),
      (value) => value === 'Resume agents'
    );
    expect(await text('link-state')).toBe('Agents are paused');
    expect(await text('link-detail')).toMatch(/^Connected to agent-bridge \d+\.\d+\.\d+\.$/);
    expect(await text('pause-note')).toBe('Their calls are refused until you resume.');
    expect(await popup('chrome.action.getBadgeText({})')).toBe('OFF');
    const refused = await screenshot();
    expect(refused.isError).toBe(true);
    expect(refused.text).toBe('The person has paused agents in this browser. Stop, and wait for them to resume, or ask them.');
    expect(hostSaysPaused()).toBe(true);

    await click('#pause');
    await until(
      () => text('pause'),
      (value) => value === 'Pause agents'
    );
    expect(await text('link-state')).toMatch(/^Connected to agent-bridge /);
    expect((await screenshot()).isError).toBe(false);
    expect(hostSaysPaused()).toBe(false);
  });

  it('stops one session, and allows it again', async () => {
    await click('#sessions li button.stop');
    await until(
      () => popup("document.querySelector('#sessions li').innerText.replace(/\\s+/g, ' ')"),
      (value) => value === 'e2e-agent Stopped Allow'
    );
    const refused = await screenshot();
    expect(refused.isError).toBe(true);
    expect(refused.text).toBe('The person stopped this session in the browser. Do not use the browser again unless they ask.');
    expect(await popup('chrome.action.getBadgeText({})')).toBe('');

    await click('#sessions li button.stop');
    await until(
      () => popup("document.querySelector('#sessions li').innerText.replace(/\\s+/g, ' ')"),
      (value) => value === 'e2e-agent 1 tab Stop'
    );
    expect((await screenshot()).isError).toBe(false);
  });
});
