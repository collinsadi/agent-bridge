// A tool call's hold on one tab, and what it needs to know about the tab's viewport.

import type { ToolResult } from '@agent-bridge/protocol';
import { aDialog, type PageState } from '../pages.ts';
import { sleep } from '../wait.ts';
import { ToolError, usableTab, type Args, type ToolContext } from './context.ts';
import { evaluateIsolated } from './evaluate.ts';
import { fitSize, GeometryError, type Geometry } from './geometry.ts';

export type Tab = chrome.tabs.Tab & { id: number };

export interface Use {
  ctx: ToolContext;
  tab: Tab;
  state: PageState;
}

export interface View {
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
  pageWidth: number;
  pageHeight: number;
}

const VIEW = `({
  width: innerWidth,
  height: innerHeight,
  scrollX: Math.round(scrollX),
  scrollY: Math.round(scrollY),
  pageWidth: document.documentElement.scrollWidth,
  pageHeight: document.documentElement.scrollHeight
})`;

/**
 * Runs a call on a tab of the session that an extension can use, one call at a time per tab, and
 * refuses while a dialog blocks the page.
 */
export async function withTab(
  ctx: ToolContext,
  args: Args,
  work: (use: Use) => Promise<ToolResult>,
  allowDialog = false
): Promise<ToolResult> {
  const tab = await usableTab(ctx, args);
  const state = ctx.pages.state(tab.id);
  return state.exclusive(async () => {
    if (state.dialog && !allowDialog) {
      throw new ToolError(
        `There is ${aDialog(state.dialog)} open in tab ${tab.id}, and the page waits for it. Answer it with handle_dialog first.`
      );
    }
    try {
      return await work({ ctx, tab, state });
    } catch (error) {
      if (error instanceof GeometryError) throw new ToolError(error.message);
      throw error;
    }
  });
}

/** Brings the tab to the front of its window: a background tab is not drawn, nor does it take input. */
export async function activate(use: Use): Promise<void> {
  const window = await chrome.windows.get(use.tab.windowId);
  if (window.state === 'minimized') {
    throw new ToolError(`The window of tab ${use.tab.id} is minimized, so the browser is not drawing it. Ask the person to restore it.`);
  }
  if (!use.tab.active) {
    await chrome.tabs.update(use.tab.id, { active: true });
    use.tab.active = true;
    await sleep(150);
  }
}

export function view(use: Use): Promise<View> {
  return evaluateIsolated<View>(use.ctx.cdp, use.tab.id, use.state, VIEW);
}

/**
 * The latest screenshot's geometry, or the one a screenshot taken now would have. Coordinates are in the
 * pixels of the latest screenshot: once the page has changed size (the window was resized, or zoomed),
 * they would land in the wrong place, so they are refused until a new screenshot is taken.
 */
export async function geometry(use: Use): Promise<Geometry> {
  const { width, height } = await view(use);
  const kept = use.state.geometry;
  if (kept) {
    if (Math.abs(kept.cssWidth - width) <= 1 && Math.abs(kept.cssHeight - height) <= 1) return kept;
    throw new GeometryError(
      `The page is ${width}×${height} CSS pixels now, not ${kept.cssWidth}×${kept.cssHeight} as in the latest screenshot, so its coordinates no longer fit. Take a new screenshot.`
    );
  }
  const size = fitSize({ width, height });
  return { imageWidth: size.width, imageHeight: size.height, cssWidth: width, cssHeight: height };
}
