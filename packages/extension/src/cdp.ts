// The DevTools protocol, through chrome.debugger. The extension attaches to a tab the first time an
// agent's call needs it, and stays attached until the session ends, the tab closes, or the person
// cancels debugging from the bar the browser shows meanwhile.

import { withTimeout } from './wait.ts';

const PROTOCOL_VERSION = '1.3';

export type CdpListener = (method: string, params: Record<string, unknown>) => void;

export interface CdpOptions {
  /** Runs once after each attach, before any command is sent: enables the domains the tab needs. */
  onAttach: (tabId: number) => Promise<void>;
  /** The browser detached from the tab: it closed or navigated somewhere off limits, or the person cancelled. */
  onDetach: (tabId: number, reason: string) => void;
}

export class Cdp {
  readonly #options: CdpOptions;
  readonly #attached = new Map<number, Promise<void>>();
  readonly #listeners = new Map<number, Set<CdpListener>>();

  constructor(options: CdpOptions) {
    this.#options = options;
    chrome.debugger.onEvent.addListener((source, method, params) => {
      if (source.tabId === undefined || source.sessionId) return;
      for (const listener of this.#listeners.get(source.tabId) ?? []) listener(method, (params ?? {}) as Record<string, unknown>);
    });
    chrome.debugger.onDetach.addListener((source, reason) => {
      if (source.tabId === undefined || !this.#attached.has(source.tabId)) return;
      this.#attached.delete(source.tabId);
      this.#listeners.delete(source.tabId);
      this.#options.onDetach(source.tabId, reason);
    });
  }

  isAttached(tabId: number): boolean {
    return this.#attached.has(tabId);
  }

  attached(): number[] {
    return [...this.#attached.keys()];
  }

  attach(tabId: number): Promise<void> {
    let attaching = this.#attached.get(tabId);
    if (!attaching) {
      attaching = (async () => {
        try {
          await chrome.debugger.attach({ tabId }, PROTOCOL_VERSION);
        } catch (error) {
          const message = (error as Error).message;
          // Attached already, by an earlier life of this service worker: carry on with that.
          if (!/already attached/i.test(message)) throw new Error(describeAttachError(message), { cause: error });
        }
        await this.#options.onAttach(tabId);
      })();
      this.#attached.set(tabId, attaching);
      attaching.catch(() => this.#attached.delete(tabId));
    }
    return attaching;
  }

  async send<T = Record<string, unknown>>(
    tabId: number,
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30_000
  ): Promise<T> {
    await this.attach(tabId);
    return this.raw<T>(tabId, method, params, timeoutMs);
  }

  /** Sends without attaching first: for use while attaching. */
  async raw<T = Record<string, unknown>>(
    tabId: number,
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30_000
  ): Promise<T> {
    const result = await withTimeout(
      chrome.debugger.sendCommand({ tabId }, method, params),
      timeoutMs,
      `The page did not answer within ${Math.round(timeoutMs / 1000)} seconds (${method}). It may be busy, or a dialog may be open.`
    );
    return (result ?? {}) as T;
  }

  on(tabId: number, listener: CdpListener): () => void {
    let listeners = this.#listeners.get(tabId);
    if (!listeners) {
      listeners = new Set();
      this.#listeners.set(tabId, listeners);
    }
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  async detach(tabId: number): Promise<void> {
    if (!this.#attached.delete(tabId)) return;
    this.#listeners.delete(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => undefined);
  }

  async detachAll(): Promise<void> {
    await Promise.all(this.attached().map((tabId) => this.detach(tabId)));
  }
}

function describeAttachError(message: string): string {
  if (/cannot access|cannot attach/i.test(message)) return `The browser does not let extensions use this page (${message}).`;
  if (/no tab with/i.test(message)) return 'The tab is gone.';
  return message;
}
