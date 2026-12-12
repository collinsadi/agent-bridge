// What the extension keeps about each tab it is attached to: how the latest screenshot maps to the
// page, a dialog that is blocking the page, the isolated world it reads the page from, element
// references, and the console messages and network requests it has collected.

import type { Cdp } from './cdp.ts';
import type { Geometry } from './tools/geometry.ts';

export interface DialogInfo {
  type: string;
  message: string;
  defaultPrompt: string;
}

/** "an alert dialog", "a confirm dialog". */
export function aDialog(dialog: DialogInfo | null): string {
  const type = dialog?.type ?? 'JavaScript';
  return `${/^[aeiou]/i.test(type) ? 'an' : 'a'} ${type} dialog`;
}

export interface ConsoleEntry {
  level: string;
  text: string;
  /** Where it was logged from: address and line. */
  where: string;
}

export interface NetworkEntry {
  method: string;
  url: string;
  type: string;
  status?: number;
  statusText?: string;
  mimeType?: string;
  failure?: string;
}

const MAX_CONSOLE = 1000;
const MAX_NETWORK = 500;

interface RemoteObject {
  type: string;
  subtype?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  preview?: { description?: string; subtype?: string; overflow?: boolean; properties?: { name: string; value?: string }[] };
}

interface StackTrace {
  callFrames?: { url: string; lineNumber: number }[];
}

/** One console argument as text, the way the DevTools console shows it, roughly. */
function formatArgument(arg: RemoteObject): string {
  if (arg.type === 'string') return String(arg.value);
  if (arg.unserializableValue) return arg.unserializableValue;
  if (arg.value !== undefined) return JSON.stringify(arg.value);
  if (arg.preview?.properties) {
    const array = arg.preview.subtype === 'array';
    const body = arg.preview.properties.map((property) => (array ? property.value : `${property.name}: ${property.value}`)).join(', ');
    const more = arg.preview.overflow ? ', …' : '';
    return array ? `[${body}${more}]` : `${arg.preview.description === 'Object' ? '' : `${arg.preview.description} `}{${body}${more}}`;
  }
  return arg.description ?? arg.type;
}

const place = (url: string | undefined, line: number | undefined): string =>
  url ? `${url}${line === undefined ? '' : `:${line + 1}`}` : '';

export class PageState {
  /** The latest screenshot's geometry: the agent's coordinates are in its pixels. */
  geometry: Geometry | null = null;
  dialog: DialogInfo | null = null;
  /** An execution context of the extension's own, apart from the page's scripts. */
  world: number | null = null;
  /** Console messages, once read_console has started collecting them; null before. */
  console: ConsoleEntry[] | null = null;
  readonly network = new Map<string, NetworkEntry>();
  readonly #dialogListeners = new Set<(dialog: DialogInfo) => void>();
  readonly #refs = new Map<string, number>();
  readonly #refOf = new Map<number, string>();
  #nextRef = 1;
  #redirects = 0;
  #queue: Promise<unknown> = Promise.resolve();

  /** The reference for a DOM node: the same for the same node, until the page navigates. */
  refFor(backendNodeId: number): string {
    let ref = this.#refOf.get(backendNodeId);
    if (!ref) {
      ref = `e${this.#nextRef++}`;
      this.#refOf.set(backendNodeId, ref);
      this.#refs.set(ref, backendNodeId);
    }
    return ref;
  }

  nodeFor(ref: string): number | undefined {
    return this.#refs.get(ref);
  }

  onDialog(listener: (dialog: DialogInfo) => void): () => void {
    this.#dialogListeners.add(listener);
    return () => this.#dialogListeners.delete(listener);
  }

  dialogOpened(dialog: DialogInfo): void {
    this.dialog = dialog;
    for (const listener of this.#dialogListeners) listener(dialog);
  }

  /**
   * The main frame loaded a new document: its world and its references are gone. Numbering carries
   * on, so a reference from the old page never names an element of the new one.
   */
  navigated(url: string): void {
    this.world = null;
    this.#refs.clear();
    this.#refOf.clear();
    this.log({ level: 'info', text: `--- navigated to ${url} ---`, where: '' });
  }

  log(entry: ConsoleEntry): void {
    if (!this.console) return;
    this.console.push(entry);
    if (this.console.length > MAX_CONSOLE) this.console.splice(0, this.console.length - MAX_CONSOLE);
  }

  request(id: string, entry: NetworkEntry): void {
    this.network.set(id, entry);
    if (this.network.size > MAX_NETWORK) {
      const oldest = this.network.keys().next().value;
      if (oldest !== undefined) this.network.delete(oldest);
    }
  }

  event(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case 'Page.javascriptDialogOpening':
        this.dialogOpened({
          type: String(params.type ?? 'alert'),
          message: String(params.message ?? ''),
          defaultPrompt: String(params.defaultPrompt ?? '')
        });
        break;
      case 'Page.javascriptDialogClosed':
        this.dialog = null;
        break;
      case 'Page.frameNavigated': {
        const frame = params.frame as { parentId?: string; url?: string } | undefined;
        if (!frame?.parentId) this.navigated(frame?.url ?? '');
        break;
      }
      case 'Runtime.consoleAPICalled': {
        const args = (params.args as RemoteObject[] | undefined) ?? [];
        const frame = (params.stackTrace as StackTrace | undefined)?.callFrames?.[0];
        const type = String(params.type ?? 'log');
        const level =
          type === 'warning'
            ? 'warning'
            : type === 'error' || type === 'assert'
              ? 'error'
              : type === 'debug'
                ? 'debug'
                : type === 'info'
                  ? 'info'
                  : 'log';
        this.log({ level, text: args.map(formatArgument).join(' '), where: place(frame?.url, frame?.lineNumber) });
        break;
      }
      case 'Runtime.exceptionThrown': {
        const details = params.exceptionDetails as
          { text?: string; url?: string; lineNumber?: number; exception?: RemoteObject } | undefined;
        const text = details?.exception?.description?.split('\n')[0] ?? details?.text ?? 'Uncaught exception';
        this.log({ level: 'error', text: `Uncaught ${text.replace(/^Uncaught /, '')}`, where: place(details?.url, details?.lineNumber) });
        break;
      }
      case 'Log.entryAdded': {
        const entry = params.entry as { level?: string; text?: string; url?: string; lineNumber?: number } | undefined;
        const level = entry?.level === 'verbose' ? 'debug' : (entry?.level ?? 'info');
        this.log({ level, text: entry?.text ?? '', where: place(entry?.url, entry?.lineNumber) });
        break;
      }
      case 'Network.requestWillBeSent': {
        const request = params.request as { url: string; method: string } | undefined;
        if (!request || request.url.startsWith('data:')) break;
        const id = String(params.requestId);
        const redirect = params.redirectResponse as { status: number; statusText: string } | undefined;
        const before = this.network.get(id);
        if (redirect && before) {
          this.network.delete(id);
          this.request(`${id}~${(this.#redirects += 1)}`, { ...before, status: redirect.status, statusText: redirect.statusText });
        }
        this.request(id, { method: request.method, url: request.url, type: String(params.type ?? 'Other') });
        break;
      }
      case 'Network.responseReceived': {
        const entry = this.network.get(String(params.requestId));
        const response = params.response as { status: number; statusText: string; mimeType: string } | undefined;
        if (entry && response) {
          entry.status = response.status;
          entry.statusText = response.statusText;
          entry.mimeType = response.mimeType;
        }
        break;
      }
      case 'Network.loadingFailed': {
        const entry = this.network.get(String(params.requestId));
        if (entry)
          entry.failure = params.blockedReason
            ? `blocked (${String(params.blockedReason)})`
            : params.canceled
              ? 'canceled'
              : String(params.errorText ?? 'failed');
        break;
      }
    }
  }

  /** Runs one call at a time in this tab, so two calls never interleave their input. */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => undefined);
    return run;
  }
}

export class Pages {
  readonly #states = new Map<number, PageState>();

  state(tabId: number): PageState {
    let state = this.#states.get(tabId);
    if (!state) {
      state = new PageState();
      this.#states.set(tabId, state);
    }
    return state;
  }

  /** Prepares a tab just attached to: page and network events, and focus as if its window had it. */
  async attached(cdp: Cdp, tabId: number): Promise<void> {
    const state = this.state(tabId);
    cdp.on(tabId, (method, params) => state.event(method, params));
    await cdp.raw(tabId, 'Page.enable');
    // Keep only a little of each response in the browser: the requests are listed, not their bodies.
    await cdp.raw(tabId, 'Network.enable', { maxTotalBufferSize: 1_000_000, maxResourceBufferSize: 100_000 });
    // Pages that check for focus (menus that close on blur, for one) behave as if the window had it.
    // It also has the browser draw the tab as if it were in front, which an agent's tab is not: a tab
    // that is not drawn gets no animation frames, and can take seconds over its first input.
    await cdp.raw(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined);
  }

  forget(tabId: number): void {
    this.#states.delete(tabId);
  }
}
