// The computer tool: screenshots, the mouse and the keyboard. Input goes through the DevTools
// protocol as trusted events, the same as a person's, at CSS pixels mapped from the latest screenshot.

import { textResult, type ToolResult } from '@agent-bridge/protocol';
import type { PageState } from '../pages.ts';
import { settle, sleep, TimeoutError } from '../wait.ts';
import { requireString, ToolError, usableTab, type Args, type ToolContext } from './context.ts';
import { evaluateIsolated } from './evaluate.ts';
import { fitSize, GeometryError, regionShare, toCss, type Geometry } from './geometry.ts';
import { decode, render } from './image.ts';
import { KeyError, parseChord, parseKeys, type KeyDefinition, type KeyPress } from './keys.ts';

type Tab = chrome.tabs.Tab & { id: number };

/** One call's hold on a tab. */
interface Use {
  ctx: ToolContext;
  tab: Tab;
  state: PageState;
}

interface View {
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

const FOCUSED = `(() => {
  let element = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement) element = element.shadowRoot.activeElement;
  if (!element || element === document.body || element === document.documentElement) return '';
  const label =
    element.getAttribute('aria-label') ||
    (element.labels && element.labels[0] && element.labels[0].innerText) ||
    element.getAttribute('placeholder') ||
    element.getAttribute('name') ||
    element.id ||
    '';
  const kind = element.isContentEditable ? 'editable area' : element.tagName.toLowerCase();
  return label ? kind + ' ' + JSON.stringify(label.trim().replace(/\\s+/g, ' ').slice(0, 60)) : kind;
})()`;

const BUTTON_BITS = { left: 1, right: 2, middle: 4 } as const;
type Button = keyof typeof BUTTON_BITS;

const MODIFIER_BITS: Record<string, number> = {
  alt: 1,
  option: 1,
  opt: 1,
  ctrl: 2,
  control: 2,
  cmd: 4,
  command: 4,
  meta: 4,
  super: 4,
  win: 4,
  shift: 8
};
const HELD_BITS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

const INTERESTING_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'option',
  'listbox',
  'treeitem',
  'heading',
  'image',
  'img',
  'cell',
  'columnheader',
  'rowheader',
  'listitem',
  'dialog',
  'alertdialog'
]);

interface AXNode {
  nodeId: string;
  ignored: boolean;
  role?: { value?: string };
  name?: { value?: string };
  parentId?: string;
  backendDOMNodeId?: number;
}

function modifierBits(value: unknown): number {
  if (value === undefined || value === '') return 0;
  if (typeof value !== 'string') throw new ToolError('modifiers must be a string, such as "shift" or "cmd+shift".');
  let bits = 0;
  for (const part of value.split('+').map((piece) => piece.trim().toLowerCase())) {
    if (!part) continue;
    const bit = MODIFIER_BITS[part];
    if (bit === undefined) throw new ToolError(`"${part}" is not a modifier. Use cmd, ctrl, alt or shift.`);
    bits |= bit;
  }
  return bits;
}

const clip = (text: string, length = 80): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat;
};

/** Brings the tab to the front of its window: a background tab is not drawn, nor does it take input. */
async function activate(use: Use): Promise<void> {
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

function view(use: Use): Promise<View> {
  return evaluateIsolated<View>(use.ctx.cdp, use.tab.id, use.state, VIEW);
}

/** The latest screenshot's geometry, or the one a screenshot taken now would have. */
async function geometry(use: Use): Promise<Geometry> {
  if (use.state.geometry) return use.state.geometry;
  const { width, height } = await view(use);
  const size = fitSize({ width, height });
  return { imageWidth: size.width, imageHeight: size.height, cssWidth: width, cssHeight: height };
}

async function capture(use: Use): Promise<{ bitmap: ImageBitmap; data: string; view: View }> {
  await activate(use);
  const current = await view(use);
  let shot: { data: string };
  try {
    shot = await use.ctx.cdp.send<{ data: string }>(use.tab.id, 'Page.captureScreenshot', { format: 'jpeg', quality: 90 }, 20_000);
  } catch (error) {
    if (error instanceof TimeoutError) {
      throw new ToolError(
        `The browser is not drawing tab ${use.tab.id}. Its window may be hidden behind others, minimized, or on another desktop.`
      );
    }
    throw error;
  }
  return { bitmap: await decode(shot.data, 'image/jpeg'), data: shot.data, view: current };
}

async function screenshot(use: Use): Promise<ToolResult> {
  const { bitmap, data, view: shown } = await capture(use);
  try {
    const size = fitSize({ width: shown.width, height: shown.height });
    const same = bitmap.width === size.width && bitmap.height === size.height;
    const image = same ? data : await render(bitmap, { left: 0, top: 0, width: 1, height: 1 }, size);
    use.state.geometry = { imageWidth: size.width, imageHeight: size.height, cssWidth: shown.width, cssHeight: shown.height };
    const scrolled =
      shown.pageHeight > shown.height || shown.pageWidth > shown.width
        ? ` The page is ${shown.pageWidth}×${shown.pageHeight} CSS pixels, scrolled to x=${shown.scrollX}, y=${shown.scrollY}.`
        : '';
    return {
      content: [
        { type: 'text', text: `Screenshot of tab ${use.tab.id}, ${size.width}×${size.height}.${scrolled}` },
        { type: 'image', data: image, mimeType: 'image/jpeg' }
      ]
    };
  } finally {
    bitmap.close();
  }
}

async function zoom(use: Use, args: Args): Promise<ToolResult> {
  const share = regionShare(args.region, await geometry(use));
  const { bitmap } = await capture(use);
  try {
    const native = { width: share.width * bitmap.width, height: share.height * bitmap.height };
    const grow = Math.max(1, Math.min(4, 1000 / Math.max(native.width, native.height)));
    const size = fitSize({ width: Math.round(native.width * grow), height: Math.round(native.height * grow) });
    const data = await render(bitmap, share, size);
    return {
      content: [
        {
          type: 'text',
          text: `Region ${JSON.stringify(args.region)} of tab ${use.tab.id}, enlarged to ${size.width}×${size.height}. Keep using the screenshot's coordinates, not this image's.`
        },
        { type: 'image', data, mimeType: 'image/jpeg' }
      ]
    };
  } finally {
    bitmap.close();
  }
}

/** The point an action is aimed at, in CSS pixels. */
async function target(use: Use, args: Args, name = 'coordinate'): Promise<{ x: number; y: number }> {
  if (name === 'coordinate' && args.ref !== undefined) throw new ToolError('Element references come from read_page and find.');
  if (args[name] === undefined) throw new ToolError(`${name} is required: [x, y] in the pixels of the latest screenshot.`);
  return toCss(args[name], await geometry(use), name);
}

/** Sends an input event. True if a dialog opened, which leaves the page waiting for an answer. */
async function send(use: Use, method: string, params: Record<string, unknown>): Promise<boolean> {
  if (use.state.dialog) return true;
  let stop: () => void = () => undefined;
  const opened = new Promise<boolean>((resolve) => {
    stop = use.state.onDialog(() => resolve(true));
  });
  try {
    return await Promise.race([use.ctx.cdp.send(use.tab.id, method, params).then(() => false), opened]);
  } finally {
    stop();
  }
}

const mouse = (use: Use, type: string, x: number, y: number, extra: Record<string, unknown> = {}): Promise<boolean> =>
  send(use, 'Input.dispatchMouseEvent', { type, x, y, ...extra });

async function click(use: Use, x: number, y: number, button: Button, count: number, modifiers: number): Promise<boolean> {
  if (await mouse(use, 'mouseMoved', x, y, { modifiers })) return true;
  for (let n = 1; n <= count; n += 1) {
    if (await mouse(use, 'mousePressed', x, y, { button, buttons: BUTTON_BITS[button], clickCount: n, modifiers })) return true;
    if (await mouse(use, 'mouseReleased', x, y, { button, buttons: 0, clickCount: n, modifiers })) return true;
  }
  return false;
}

function keyEvent(type: string, key: KeyDefinition, modifiers: number): Record<string, unknown> {
  return {
    type,
    key: key.key,
    code: key.code,
    windowsVirtualKeyCode: key.keyCode,
    nativeVirtualKeyCode: key.keyCode,
    modifiers,
    location: key.location ?? 0,
    autoRepeat: false,
    isKeypad: false
  };
}

async function press(use: Use, key: KeyPress): Promise<boolean> {
  let bits = 0;
  for (const held of key.held) {
    bits |= HELD_BITS[held.key] ?? 0;
    if (await send(use, 'Input.dispatchKeyEvent', keyEvent('rawKeyDown', held, bits))) return true;
  }
  const down = {
    ...keyEvent(key.text === undefined ? 'rawKeyDown' : 'keyDown', key.definition, key.modifiers),
    ...(key.text === undefined ? {} : { text: key.text, unmodifiedText: key.text }),
    ...(key.commands.length ? { commands: key.commands } : {})
  };
  if (await send(use, 'Input.dispatchKeyEvent', down)) return true;
  if (await send(use, 'Input.dispatchKeyEvent', keyEvent('keyUp', key.definition, key.modifiers))) return true;
  for (const held of [...key.held].reverse()) {
    bits &= ~(HELD_BITS[held.key] ?? 0);
    if (await send(use, 'Input.dispatchKeyEvent', keyEvent('keyUp', held, bits))) return true;
  }
  return false;
}

/** What is at a point, as the accessibility tree names it: button "Sign in". */
async function describeAt(use: Use, x: number, y: number): Promise<string> {
  try {
    const { backendNodeId } = await use.ctx.cdp.send<{ backendNodeId: number }>(
      use.tab.id,
      'DOM.getNodeForLocation',
      { x: Math.round(x), y: Math.round(y), includeUserAgentShadowDOM: false, ignorePointerEventsNone: true },
      3000
    );
    const { nodes } = await use.ctx.cdp.send<{ nodes: AXNode[] }>(
      use.tab.id,
      'Accessibility.getPartialAXTree',
      { backendNodeId, fetchRelatives: true },
      3000
    );
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    const start = nodes.find((node) => node.backendDOMNodeId === backendNodeId);
    for (let node = start; node; node = node.parentId ? byId.get(node.parentId) : undefined) {
      const role = node.role?.value;
      if (!node.ignored && role && INTERESTING_ROLES.has(role)) {
        const name = clip(node.name?.value ?? '');
        return name ? `${role} ${JSON.stringify(name)}` : role;
      }
    }
    const text = clip(start?.name?.value ?? '');
    return text ? `text ${JSON.stringify(text)}` : '';
  } catch {
    return '';
  }
}

/** Ends an input action: reports a dialog it opened, or waits for a navigation it started. */
async function finish(use: Use, done: string, dialogOpened: boolean): Promise<ToolResult> {
  if (dialogOpened || use.state.dialog) {
    const dialog = use.state.dialog;
    return textResult(
      `${done} A ${dialog?.type ?? 'JavaScript'} dialog opened${dialog?.message ? ` saying ${JSON.stringify(dialog.message)}` : ''}. The page waits until it is answered with handle_dialog.`
    );
  }
  await sleep(120);
  const tab = await chrome.tabs.get(use.tab.id).catch(() => null);
  if (tab && (tab.status === 'loading' || tab.pendingUrl)) {
    const { tab: after, loaded } = await settle(use.tab.id, 10_000);
    return textResult(`${done} Tab ${use.tab.id} went to ${after.url ?? ''}${loaded ? '' : ', which is still loading'}.`);
  }
  return textResult(done);
}

const at = (args: Args): string => (args.coordinate ? `at ${JSON.stringify(args.coordinate)}` : '');

async function act(use: Use, action: string, args: Args): Promise<ToolResult> {
  if (use.state.dialog && action !== 'wait') {
    throw new ToolError(
      `A ${use.state.dialog.type} dialog is open in tab ${use.tab.id}, and the page waits for it. Answer it with handle_dialog first.`
    );
  }
  switch (action) {
    case 'screenshot':
      return screenshot(use);
    case 'zoom':
      return zoom(use, args);
    case 'left_click':
    case 'right_click':
    case 'middle_click':
    case 'double_click':
    case 'triple_click': {
      await activate(use);
      const { x, y } = await target(use, args);
      const button: Button = action === 'right_click' ? 'right' : action === 'middle_click' ? 'middle' : 'left';
      const count = action === 'double_click' ? 2 : action === 'triple_click' ? 3 : 1;
      const what = await describeAt(use, x, y);
      const dialog = await click(use, x, y, button, count, modifierBits(args.modifiers));
      const verb = {
        left_click: 'Clicked',
        right_click: 'Right-clicked',
        middle_click: 'Middle-clicked',
        double_click: 'Double-clicked',
        triple_click: 'Triple-clicked'
      }[action];
      return finish(use, `${verb} ${at(args)}${what ? ` on ${what}` : ''}.`, dialog);
    }
    case 'hover': {
      await activate(use);
      const { x, y } = await target(use, args);
      const what = await describeAt(use, x, y);
      const dialog = await mouse(use, 'mouseMoved', x, y, { modifiers: modifierBits(args.modifiers) });
      return finish(use, `Moved the mouse ${at(args)}${what ? ` over ${what}` : ''}.`, dialog);
    }
    case 'left_click_drag': {
      await activate(use);
      const from = await target(use, args, 'start_coordinate');
      const to = await target(use, args);
      const modifiers = modifierBits(args.modifiers);
      let dialog = await mouse(use, 'mouseMoved', from.x, from.y, { modifiers });
      if (!dialog) dialog = await mouse(use, 'mousePressed', from.x, from.y, { button: 'left', buttons: 1, clickCount: 1, modifiers });
      for (let step = 1; step <= 10 && !dialog; step += 1) {
        const x = from.x + ((to.x - from.x) * step) / 10;
        const y = from.y + ((to.y - from.y) * step) / 10;
        dialog = await mouse(use, 'mouseMoved', x, y, { button: 'left', buttons: 1, modifiers });
      }
      if (!dialog) dialog = await mouse(use, 'mouseReleased', to.x, to.y, { button: 'left', buttons: 0, clickCount: 1, modifiers });
      return finish(use, `Dragged from ${JSON.stringify(args.start_coordinate)} to ${JSON.stringify(args.coordinate)}.`, dialog);
    }
    case 'scroll': {
      await activate(use);
      const direction = args.scroll_direction ?? 'down';
      const steps = typeof args.scroll_amount === 'number' ? args.scroll_amount : 3;
      const deltas: Record<string, [number, number]> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
      const delta = deltas[String(direction)];
      if (!delta) throw new ToolError('scroll_direction must be up, down, left or right.');
      let point: { x: number; y: number };
      if (args.coordinate !== undefined) point = await target(use, args);
      else {
        const current = await view(use);
        point = { x: current.width / 2, y: current.height / 2 };
      }
      const dialog = await mouse(use, 'mouseWheel', point.x, point.y, {
        deltaX: delta[0] * steps * 100,
        deltaY: delta[1] * steps * 100,
        modifiers: modifierBits(args.modifiers)
      });
      if (dialog) return finish(use, `Scrolled ${String(direction)}.`, true);
      await sleep(300);
      const after = await view(use);
      return finish(
        use,
        `Scrolled ${String(direction)} ${at(args)}. The document is now scrolled to x=${after.scrollX}, y=${after.scrollY}.`,
        false
      );
    }
    case 'scroll_to':
      throw new ToolError('scroll_to needs a ref from read_page or find.');
    case 'type': {
      const text = args.text;
      if (typeof text !== 'string' || !text) throw new ToolError('text is required: what to type.');
      await activate(use);
      const focus = await evaluateIsolated<string>(use.ctx.cdp, use.tab.id, use.state, FOCUSED).catch(() => '');
      const lines = text.split(/\r?\n/);
      let dialog = false;
      for (let index = 0; index < lines.length && !dialog; index += 1) {
        if (index > 0) dialog = await press(use, parseChord('Enter', use.ctx.facts.os));
        const line = lines[index];
        if (!dialog && line) dialog = await send(use, 'Input.insertText', { text: line });
      }
      const into = focus ? ` into ${focus}` : '. Nothing had focus, so it may have gone nowhere: click the field first';
      return finish(use, `Typed ${text.length} character${text.length === 1 ? '' : 's'}${into}.`, dialog);
    }
    case 'key': {
      const keys = requireString(args, 'text');
      let presses: KeyPress[];
      try {
        presses = parseKeys(keys, use.ctx.facts.os);
      } catch (error) {
        if (error instanceof KeyError) throw new ToolError(error.message);
        throw error;
      }
      await activate(use);
      let dialog = false;
      for (const key of presses) {
        dialog = await press(use, key);
        if (dialog) break;
      }
      return finish(use, `Pressed ${keys}.`, dialog);
    }
    case 'wait': {
      const seconds = typeof args.duration === 'number' ? Math.min(30, Math.max(0, args.duration)) : 1;
      await sleep(seconds * 1000);
      return textResult(`Waited ${seconds} second${seconds === 1 ? '' : 's'}.`);
    }
    default:
      throw new ToolError(`"${action}" is not an action of computer.`);
  }
}

export const computerTools = {
  async computer(ctx: ToolContext, args: Args): Promise<ToolResult> {
    const tab = await usableTab(ctx, args);
    const action = requireString(args, 'action');
    const state = ctx.pages.state(tab.id);
    return state.exclusive(async () => {
      try {
        return await act({ ctx, tab, state }, action, args);
      } catch (error) {
        if (error instanceof GeometryError) throw new ToolError(error.message);
        throw error;
      }
    });
  }
};
