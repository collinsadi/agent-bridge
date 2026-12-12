import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EXTENSION_ID } from '@agent-bridge/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Agent, findChrome, serveSite, startBrowser, tabIds, type Browser, type Site } from './harness.ts';

const chrome = findChrome();

describe.skipIf(!chrome)('dialogs, uploads, the viewport and batches, in a real browser', () => {
  let browser: Browser;
  let site: Site;
  let agent: Agent;
  let files: string;
  let tab: number;

  const page = <T>(expression: string) => browser.evaluate<T>('form.html', expression);

  /** The reference of the best match for a description. */
  async function refFor(query: string): Promise<string> {
    const found = (await agent.ok('find', { tab_id: tab, query })).text;
    const ref = /\[ref=(e\d+)\]/.exec(found)?.[1];
    if (!ref) throw new Error(`Nothing found for ${query}:\n${found}`);
    return ref;
  }

  beforeAll(async () => {
    files = await mkdtemp(path.join(tmpdir(), 'agent-bridge-files-'));
    await writeFile(path.join(files, 'notes.txt'), 'Notes for the upload test.\n');
    await writeFile(path.join(files, 'plan.txt'), 'A second file.\n');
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
    if (files) await rm(files, { recursive: true, force: true });
  });

  it('answers a confirm dialog, and refuses other work while it is open', async () => {
    const ask = await refFor('Ask before going on button');
    const clicked = await agent.ok('computer', { tab_id: tab, action: 'left_click', ref: ask });
    expect(clicked.text).toMatch(
      /A confirm dialog opened saying "Proceed with the test\?"\. The page waits until it is answered with handle_dialog\.$/
    );

    const blocked = await agent.call('computer', { tab_id: tab, action: 'screenshot' });
    expect(blocked.isError).toBe(true);
    expect(blocked.text).toBe(
      `There is a confirm dialog open in tab ${tab}, and the page waits for it. Answer it with handle_dialog first.`
    );

    expect((await agent.ok('handle_dialog', { tab_id: tab, accept: true })).text).toBe(
      'Accepted a confirm dialog saying "Proceed with the test?".'
    );
    expect(await page("byId('answer').textContent")).toBe('Proceeding');

    await agent.ok('computer', { tab_id: tab, action: 'left_click', ref: ask });
    expect((await agent.ok('handle_dialog', { tab_id: tab, accept: false })).text).toBe(
      'Dismissed a confirm dialog saying "Proceed with the test?".'
    );
    expect(await page("byId('answer').textContent")).toBe('Stopped');

    const none = await agent.call('handle_dialog', { tab_id: tab, accept: true });
    expect(none.isError).toBe(true);
    expect(none.text).toBe(`No dialog is open in tab ${tab}.`);
  });

  it('types an answer into a prompt', async () => {
    const asked = await agent.ok('javascript', { tab_id: tab, code: "window.answered = prompt('Your name?', 'nobody')" });
    expect(asked.text).toBe('The code opened a prompt dialog saying "Your name?", and waits for it. Answer it with handle_dialog.');
    expect((await agent.ok('handle_dialog', { tab_id: tab, accept: true, prompt_text: 'Ada' })).text).toBe(
      'Accepted a prompt dialog saying "Your name?", answering "Ada".'
    );
    expect(await page('window.answered')).toBe('Ada');
  });

  it('puts files into a file input', async () => {
    const input = await refFor('Attachment');
    const paths = [path.join(files, 'notes.txt'), path.join(files, 'plan.txt')];
    expect((await agent.ok('upload_file', { tab_id: tab, ref: input, paths })).text).toBe(
      'Put notes.txt, plan.txt into the file input "Attachment".'
    );
    expect(await page("byId('status').textContent")).toBe('Attached notes.txt, plan.txt');

    const wrong = await agent.call('upload_file', { tab_id: tab, ref: await refFor('Name text field'), paths: paths.slice(0, 1) });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toBe('It is not a file input. Find the input itself; read_page lists it.');
  });

  it('lays the page out at another size, and back', async () => {
    const before = await page<number>('innerWidth');
    expect((await agent.ok('resize_viewport', { tab_id: tab, width: 500, height: 700 })).text).toMatch(
      /^Tab \d+ now lays out at 500×700 CSS pixels\./
    );
    expect(await page('`${innerWidth}x${innerHeight}`')).toBe('500x700');
    expect((await agent.ok('computer', { tab_id: tab, action: 'screenshot' })).text).toMatch(/^Screenshot of tab \d+, 500×700\./);
    expect((await agent.ok('resize_viewport', { tab_id: tab, reset: true })).text).toMatch(/^Tab \d+ lays out at its window's size again/);
    expect(await page<number>('innerWidth')).toBe(before);
  });

  it('runs steps in order, in one call', async () => {
    const [name, plan, signIn] = [await refFor('Name text field'), await refFor('Plan'), await refFor('Sign in button')];
    const done = await agent.ok('batch', {
      steps: [
        { tool: 'form_input', args: { tab_id: tab, ref: name, value: 'Grace' } },
        { tool: 'form_input', args: { tab_id: tab, ref: plan, value: 'Team' } },
        { tool: 'computer', args: { tab_id: tab, action: 'left_click', ref: signIn } },
        { tool: 'computer', args: { tab_id: tab, action: 'screenshot' } }
      ]
    });
    expect(done.text).toContain(
      'Step 1, form_input:\nSet input "Name" to "Grace".\nStep 2, form_input:\nChose "Team" in select "Plan".\nStep 3, computer:'
    );
    expect(done.images).toHaveLength(1);
    expect(await page("byId('status').textContent")).toBe('Signed in as Grace on the team plan');
  });

  it('stops a batch at the first step that fails', async () => {
    const stopped = await agent.call('batch', {
      steps: [
        { tool: 'computer', args: { tab_id: tab, action: 'screenshot' } },
        { tool: 'form_input', args: { tab_id: tab, ref: 'e9999', value: 'x' } },
        { tool: 'computer', args: { tab_id: tab, action: 'screenshot' } }
      ]
    });
    expect(stopped.isError).toBe(true);
    expect(stopped.text).toContain(`Step 2, form_input, failed:\nTab ${tab} has no element e9999.`);
    expect(stopped.text).toMatch(/Stopped at step 2 of 3; the rest did not run\.$/);
    expect(stopped.images).toHaveLength(1);
  });

  it('refuses coordinates from a screenshot of another size, and clicks true on a zoomed page', async () => {
    await agent.ok('computer', { tab_id: tab, action: 'screenshot' });
    // The person zooms the page, which changes its size in CSS pixels. An extension page can do that.
    await browser.open(`chrome-extension://${EXTENSION_ID}/popup.html`);
    await browser.evaluate('popup.html', `chrome.tabs.setZoom(${tab}, 1.25)`);
    const stale = await agent.call('computer', { tab_id: tab, action: 'left_click', coordinate: [10, 10] });
    expect(stale.isError).toBe(true);
    expect(stale.text).toMatch(
      /^The page is 1024×\d+ CSS pixels now, not 1280×\d+ as in the latest screenshot, so its coordinates no longer fit\. Take a new screenshot\.$/
    );

    await agent.ok('computer', { tab_id: tab, action: 'screenshot' });
    await agent.ok('form_input', { tab_id: tab, ref: await refFor('Name text field'), value: 'Zoe' });
    const found = (await agent.ok('find', { tab_id: tab, query: 'Sign in button' })).text;
    const coordinate = JSON.parse(/ at (\[\d+,\d+\])/.exec(found)?.[1] ?? 'null') as [number, number];
    await agent.ok('computer', { tab_id: tab, action: 'left_click', coordinate });
    expect(await page("byId('status').textContent")).toBe('Signed in as Zoe on the team plan');

    await agent.ok('form_input', { tab_id: tab, ref: await refFor('Name text field'), value: 'Yan' });
    await agent.ok('computer', { tab_id: tab, action: 'left_click', ref: await refFor('Sign in button') });
    expect(await page("byId('status').textContent")).toBe('Signed in as Yan on the team plan');
    await browser.evaluate('popup.html', `chrome.tabs.setZoom(${tab}, 0)`);
  });
});
