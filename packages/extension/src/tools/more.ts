// handle_dialog, upload_file and resize_viewport.

import { textResult, type ToolResult } from '@agent-bridge/protocol';
import { aDialog } from '../pages.ts';
import { ToolError, usableTab, type Args, type ToolContext } from './context.ts';
import { aboutNode, callOn, nodeOf } from './elements.ts';
import { view, withTab } from './view.ts';

const FILE_INPUT = `function (count) {
  const label = (this.labels && this.labels[0] && this.labels[0].textContent.trim()) || this.getAttribute('aria-label') || this.name || this.id || '';
  if (this.tagName !== 'INPUT' || this.type !== 'file') return { error: 'It is not a file input. Find the input itself; read_page lists it.' };
  if (this.disabled) return { error: 'The file input is disabled.' };
  if (count > 1 && !this.multiple) return { error: 'The file input takes one file.' };
  return { label };
}`;

const size = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : undefined);

export const moreTools = {
  /** Not queued behind the tab's other calls: a call can be stuck behind the very dialog this answers. */
  async handle_dialog(ctx: ToolContext, args: Args): Promise<ToolResult> {
    const tab = await usableTab(ctx, args);
    const state = ctx.pages.state(tab.id);
    const dialog = state.dialog;
    if (!dialog) throw new ToolError(`No dialog is open in tab ${tab.id}.`);
    const accept = args.accept === true;
    const promptText = typeof args.prompt_text === 'string' ? args.prompt_text : undefined;
    await ctx.cdp.send(tab.id, 'Page.handleJavaScriptDialog', { accept, ...(promptText === undefined ? {} : { promptText }) });
    state.dialog = null;
    const answered = dialog.type === 'prompt' && accept && promptText !== undefined ? `, answering ${JSON.stringify(promptText)}` : '';
    return textResult(
      `${accept ? 'Accepted' : 'Dismissed'} ${aDialog(dialog)}${dialog.message ? ` saying ${JSON.stringify(dialog.message)}` : ''}${answered}.`
    );
  },

  upload_file(ctx: ToolContext, args: Args): Promise<ToolResult> {
    return withTab(ctx, args, async (use) => {
      const ref = String(args.ref);
      const node = nodeOf(use, args.ref);
      const paths = Array.isArray(args.paths) ? args.paths.filter((item): item is string => typeof item === 'string') : [];
      if (!paths.length) throw new ToolError('paths is required: the files to put into the input.');
      const check = await callOn<{ error?: string; label?: string }>(use, ref, node, FILE_INPUT, [paths.length]);
      if (check?.error) throw new ToolError(check.error);
      await aboutNode(use, ref, 'DOM.setFileInputFiles', { files: paths, backendNodeId: node });
      const names = paths.map((file) => file.split(/[\\/]/).pop()).join(', ');
      return textResult(`Put ${names} into the file input${check?.label ? ` ${JSON.stringify(check.label)}` : ''}.`);
    });
  },

  resize_viewport(ctx: ToolContext, args: Args): Promise<ToolResult> {
    return withTab(ctx, args, async (use) => {
      use.state.geometry = null;
      if (args.reset === true) {
        await ctx.cdp.send(use.tab.id, 'Emulation.clearDeviceMetricsOverride');
        const now = await view(use);
        return textResult(`Tab ${use.tab.id} lays out at its window's size again, ${now.width}×${now.height} CSS pixels.`);
      }
      const current = await view(use);
      const width = size(args.width) ?? current.width;
      const height = size(args.height) ?? current.height;
      await ctx.cdp.send(use.tab.id, 'Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false });
      return textResult(
        `Tab ${use.tab.id} now lays out at ${width}×${height} CSS pixels. Take a screenshot to see it; reset goes back to the window's size.`
      );
    });
  }
};
