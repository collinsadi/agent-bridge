// read_page, find and form_input: the page as its accessibility tree, the elements that match a
// description, and setting a form field's value the way the page expects to hear of it.

import { textResult, type ToolResult } from '@agent-bridge/protocol';
import { requireString, ToolError, type Args, type ToolContext } from './context.ts';
import { aboutNode, boxCentre, callOn, nodeOf } from './elements.ts';
import { Tree, nameOf, roleOf, type AXNode } from './ax.ts';
import { toImage } from './geometry.ts';
import { geometry, view, withTab, type Use } from './view.ts';

const numberOr = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

async function tree(use: Use): Promise<Tree> {
  const { nodes } = await use.ctx.cdp.send<{ nodes: AXNode[] }>(use.tab.id, 'Accessibility.getFullAXTree', {}, 30_000);
  return new Tree(nodes);
}

const heading = (use: Use): string => `Tab ${use.tab.id}: ${JSON.stringify(use.tab.title ?? '')} ${use.tab.url ?? ''}`;

/**
 * Sets a form field from the extension's isolated world. It uses the element's own value setter and
 * then fires input and change, so pages built on frameworks that watch those events see the change.
 */
const SET_VALUE = `function (value) {
  const element = this;
  const labelText = () => {
    const label = element.labels && element.labels[0];
    if (!label) return '';
    const copy = label.cloneNode(true);
    copy.querySelectorAll('input, select, textarea, button').forEach((control) => control.remove());
    return copy.textContent.trim();
  };
  const label = labelText() || element.getAttribute('aria-label') || element.name || element.id || '';
  const named = (kind) => kind + (label ? ' ' + JSON.stringify(label.replace(/\\s+/g, ' ').slice(0, 60)) : '');
  const fire = (type) => element.dispatchEvent(new Event(type, { bubbles: true }));
  const tag = element.tagName;
  if (element.disabled) return { error: named(tag.toLowerCase()) + ' is disabled.' };
  if (tag === 'SELECT') {
    const wanted = (Array.isArray(value) ? value : [value]).map(String);
    const options = [...element.options];
    const pick = (want) =>
      options.find((option) => option.value === want) ||
      options.find((option) => option.label.trim() === want || option.text.trim() === want) ||
      options.find((option) => option.label.trim().toLowerCase() === want.toLowerCase());
    const chosen = wanted.map(pick);
    const missing = wanted.find((want, index) => !chosen[index]);
    if (missing !== undefined) return { error: 'No option ' + JSON.stringify(missing) + '. The options are ' + options.map((option) => JSON.stringify(option.label.trim())).join(', ') + '.' };
    if (!element.multiple && chosen.length > 1) return { error: named('select') + ' takes one option.' };
    for (const option of options) option.selected = chosen.includes(option);
    fire('input');
    fire('change');
    return { done: 'Chose ' + chosen.map((option) => JSON.stringify(option.label.trim())).join(', ') + ' in ' + named('select') + '.' };
  }
  if (tag === 'INPUT' && (element.type === 'checkbox' || element.type === 'radio')) {
    const want = value === true || value === 'true' || value === 'on' || value === 'checked' || value === 1;
    if (element.checked !== want) element.click();
    if (element.checked !== want) return { error: 'The page did not let ' + named(element.type) + ' change.' };
    return { done: (want ? 'Checked ' : 'Unchecked ') + named(element.type) + '.' };
  }
  if (tag === 'INPUT' && element.type === 'file') return { error: 'It is a file input: use upload_file.' };
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    if (element.readOnly) return { error: named(tag.toLowerCase()) + ' is read-only.' };
    const prototype = tag === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    element.focus();
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, String(value));
    fire('input');
    fire('change');
    return { done: 'Set ' + named(tag === 'INPUT' ? 'input' : 'textarea') + ' to ' + JSON.stringify(element.value) + '.' };
  }
  if (element.isContentEditable) {
    element.focus();
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand('insertText', false, String(value));
    return { done: 'Replaced the text of ' + named('editable area') + '.' };
  }
  return { error: 'It is a ' + tag.toLowerCase() + ', not a form field. Click it, or type into it, instead.' };
}`;

export const pageTools = {
  read_page(ctx: ToolContext, args: Args): Promise<ToolResult> {
    return withTab(ctx, args, async (use) => {
      const root = args.ref === undefined ? undefined : nodeOf(use, args.ref);
      const page = await tree(use);
      if (root !== undefined && !page.byBackendId(root))
        throw new ToolError(`${String(args.ref)} is no longer in the page. Call read_page again.`);
      const filter = args.filter === 'interactive' ? 'interactive' : 'all';
      const rendered = page.render({
        filter,
        maxDepth: numberOr(args.max_depth, 100),
        maxChars: numberOr(args.max_chars, 40_000),
        refFor: (node) => use.state.refFor(node),
        ...(root === undefined ? {} : { root })
      });
      const lines = [
        heading(use),
        rendered.text || (filter === 'interactive' ? 'Nothing on it can be clicked or typed into.' : 'It is empty.')
      ];
      if (rendered.omitted) lines.push(`… ${rendered.omitted} more lines left out at max_chars. Read one part with ref, or use find.`);
      if (rendered.frames)
        lines.push('Frames on the page are listed, not their content: screenshots show it, and clicks at coordinates reach it.');
      return textResult(lines.join('\n'));
    });
  },

  find(ctx: ToolContext, args: Args): Promise<ToolResult> {
    const query = requireString(args, 'query');
    return withTab(ctx, args, async (use) => {
      const matches = (await tree(use)).find(query, numberOr(args.limit, 10));
      if (!matches.length)
        return textResult(`Nothing in tab ${use.tab.id} matches ${JSON.stringify(query)}. Try other words, or read_page.`);
      const shape = await geometry(use);
      const { width, height } = await view(use);
      const lines = [`${matches.length} match${matches.length === 1 ? '' : 'es'} in tab ${use.tab.id}, best first:`];
      for (const node of matches) {
        const name = nameOf(node);
        let line = `- ${roleOf(node)}${name ? ` ${JSON.stringify(name)}` : ''}`;
        if (node.backendDOMNodeId !== undefined) {
          const ref = use.state.refFor(node.backendDOMNodeId);
          line += ` [ref=${ref}]`;
          const point = await boxCentre(use, ref, node.backendDOMNodeId).catch(() => null);
          if (!point) line += ' (not drawn)';
          else if (point.x < 0 || point.y < 0 || point.x > width || point.y > height) line += ' (out of view: scroll_to it)';
          else line += ` at ${JSON.stringify(toImage(point.x, point.y, shape))}`;
        }
        lines.push(line);
      }
      return textResult(lines.join('\n'));
    });
  },

  form_input(ctx: ToolContext, args: Args): Promise<ToolResult> {
    return withTab(ctx, args, async (use) => {
      const ref = String(args.ref);
      const node = nodeOf(use, args.ref);
      if (args.value === undefined) throw new ToolError('value is required.');
      await aboutNode(use, ref, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: node }).catch((error: Error) => {
        if (error instanceof ToolError) throw error;
      });
      const outcome = await callOn<{ done?: string; error?: string }>(use, ref, node, SET_VALUE, [args.value]);
      if (outcome?.error) throw new ToolError(outcome.error);
      return textResult(outcome?.done ?? 'Set.');
    });
  }
};
