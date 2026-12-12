import { textResult, type ToolResult } from '@agent-bridge/protocol';
import { normalizeUrl, refusedDestination, unusableTab } from '../urls.ts';
import { settle } from '../wait.ts';
import { requireString, sessionTab, ToolError, type Args, type ToolContext } from './context.ts';

const LOAD_TIMEOUT_MS = 30_000;

const OS_NAMES: Record<string, string> = { mac: 'macOS', win: 'Windows', linux: 'Linux', cros: 'ChromeOS' };

export function describeTab(tab: chrome.tabs.Tab): string {
  const url = tab.pendingUrl ?? tab.url ?? '';
  const state = [tab.active ? 'active' : '', tab.status === 'loading' ? 'loading' : ''].filter(Boolean).join(', ');
  return `- tab ${tab.id}: ${JSON.stringify(tab.title ?? '')} ${url}${state ? ` (${state})` : ''}`;
}

function destination(raw: string): string {
  const url = normalizeUrl(raw);
  const refused = refusedDestination(url);
  if (refused) throw new ToolError(refused);
  return url;
}

async function openTab(ctx: ToolContext, url: string | undefined): Promise<chrome.tabs.Tab & { id: number }> {
  // Behind the person's own tab: the agent works there without taking the window from them.
  const tab = await chrome.tabs.create({ url: url ?? 'about:blank', active: false });
  if (tab.id === undefined) throw new ToolError('The browser did not open a tab.');
  await ctx.sessions.adopt(ctx.session, tab);
  return tab as chrome.tabs.Tab & { id: number };
}

async function loaded(tabId: number): Promise<string> {
  const { tab, loaded } = await settle(tabId, LOAD_TIMEOUT_MS);
  const where = `${tab.url ?? ''}${tab.title ? `, titled ${JSON.stringify(tab.title)}` : ''}`;
  return loaded ? where : `${where}. It is still loading after ${LOAD_TIMEOUT_MS / 1000} seconds`;
}

export const tabTools = {
  async tabs_context(ctx: ToolContext, args: Args): Promise<ToolResult> {
    const tabs: chrome.tabs.Tab[] = [];
    for (const tabId of ctx.session.tabIds) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab) tabs.push(tab);
      else await ctx.sessions.forgetTab(tabId);
    }
    if (!tabs.length && args.create_if_empty === true) tabs.push(await openTab(ctx, undefined));

    const os = OS_NAMES[ctx.facts.os] ?? ctx.facts.os;
    const lines = [
      `Browser: ${ctx.facts.browserName}${ctx.facts.brands.length ? ` (${ctx.facts.brands.join(', ')})` : ''} on ${os}.${
        ctx.facts.os === 'mac' ? ' Keyboard shortcuts use cmd, such as cmd+a.' : ''
      }`,
      `This session is "${ctx.session.label}".`
    ];
    if (tabs.length) lines.push(`Its tabs:`, ...tabs.map(describeTab));
    else lines.push('It has no tabs yet. Open one with tabs_create, or call tabs_context with create_if_empty.');
    return textResult(lines.join('\n'));
  },

  async tabs_create(ctx: ToolContext, args: Args): Promise<ToolResult> {
    const url = typeof args.url === 'string' && args.url.trim() ? destination(args.url) : undefined;
    const tab = await openTab(ctx, url);
    if (!url) return textResult(`Opened tab ${tab.id}.`);
    // Attached, the tab is drawn while its page loads, as it would be in front. A page the extension
    // may not use refuses, and the tab still opens.
    await ctx.cdp.attach(tab.id).catch(() => undefined);
    return textResult(`Opened tab ${tab.id} at ${await loaded(tab.id)}.`);
  },

  async tabs_close(ctx: ToolContext, args: Args): Promise<ToolResult> {
    const tab = await sessionTab(ctx, args);
    await chrome.tabs.remove(tab.id);
    await ctx.sessions.forgetTab(tab.id);
    return textResult(`Closed tab ${tab.id}.`);
  },

  async navigate(ctx: ToolContext, args: Args): Promise<ToolResult> {
    const tab = await sessionTab(ctx, args);
    const target = requireString(args, 'url').trim();
    const action = target.toLowerCase();
    // Through the DevTools protocol where the page allows it: the tabs API navigates as if the page
    // had, without a gesture, and the browser then skips the page left behind when going back.
    const direct = !unusableTab(tab.url);
    if (action === 'back' || action === 'forward') {
      if (direct) {
        const history = await ctx.cdp.send<{ currentIndex: number; entries: { id: number }[] }>(tab.id, 'Page.getNavigationHistory');
        const entry = history.entries[history.currentIndex + (action === 'back' ? -1 : 1)];
        if (!entry) throw new ToolError(`Tab ${tab.id} has no page to go ${action} to.`);
        await ctx.cdp.send(tab.id, 'Page.navigateToHistoryEntry', { entryId: entry.id });
      } else if (action === 'back') await chrome.tabs.goBack(tab.id);
      else await chrome.tabs.goForward(tab.id);
    } else if (action === 'reload') {
      await chrome.tabs.reload(tab.id);
    } else {
      const url = destination(target);
      if (direct) {
        const result = await ctx.cdp.send<{ errorText?: string }>(tab.id, 'Page.navigate', { url, transitionType: 'typed' });
        if (result.errorText) throw new ToolError(`Tab ${tab.id} could not load ${url}: ${result.errorText}.`);
      } else {
        await chrome.tabs.update(tab.id, { url });
      }
    }
    return textResult(`Tab ${tab.id} is at ${await loaded(tab.id)}.`);
  }
};
