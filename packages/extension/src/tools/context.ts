import type { Cdp } from '../cdp.ts';
import type { Pages } from '../pages.ts';
import type { Session, Sessions } from '../sessions.ts';
import { unusableTab } from '../urls.ts';

/** What the extension knows about the browser it runs in. */
export interface Facts {
  browserName: string;
  brands: string[];
  /** As chrome.runtime.getPlatformInfo gives it: mac, win, linux, cros. */
  os: string;
}

export interface ToolContext {
  session: Session;
  sessions: Sessions;
  cdp: Cdp;
  pages: Pages;
  facts: Facts;
  /** Why the session may not go on, if the person paused agents or stopped it since the call began. */
  halted: () => string | null;
}

export type Args = Record<string, unknown>;

/** A failure worded for the agent: its message is the whole answer. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}

export function requireNumber(args: Args, name: string): number {
  const value = args[name];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new ToolError(`${name} is required, as a number.`);
  return value;
}

export function requireString(args: Args, name: string): string {
  const value = args[name];
  if (typeof value !== 'string' || !value) throw new ToolError(`${name} is required.`);
  return value;
}

/** The tab, if it is this session's. */
export async function sessionTab(ctx: ToolContext, args: Args): Promise<chrome.tabs.Tab & { id: number }> {
  const tabId = requireNumber(args, 'tab_id');
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || tab.id === undefined) {
    await ctx.sessions.forgetTab(tabId);
    throw new ToolError(`Tab ${tabId} is gone. Call tabs_context to see this session's tabs.`);
  }
  if (!ctx.sessions.owns(ctx.session, tab)) {
    throw new ToolError(`Tab ${tabId} is not one of this session's tabs. Call tabs_context, or open one with tabs_create.`);
  }
  return tab as chrome.tabs.Tab & { id: number };
}

/** The tab, if it is this session's and shows a page an extension can use. */
export async function usableTab(ctx: ToolContext, args: Args): Promise<chrome.tabs.Tab & { id: number }> {
  const tab = await sessionTab(ctx, args);
  const reason = unusableTab(tab.url ?? tab.pendingUrl);
  if (reason) throw new ToolError(`Tab ${tab.id} cannot be used. ${reason}`);
  return tab;
}
