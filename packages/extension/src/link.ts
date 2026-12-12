// The extension's connection to the bridge program, through native messaging. The browser starts
// the program when the extension connects and stops it when the connection closes. While connected,
// the open port also keeps this service worker alive.

import {
  NATIVE_HOST_NAME,
  parseHostToExtension,
  PROTOCOL_VERSION,
  type ExtensionHello,
  type ExtensionMessage,
  type HostToExtension,
  type HostWelcome
} from '@agent-bridge/protocol';

export type LinkStatus =
  | { state: 'connecting' }
  | { state: 'connected'; hostVersion: string; browserName: string }
  | { state: 'not-installed' | 'refused' | 'down'; detail: string };

export interface LinkOptions {
  hello: () => ExtensionHello;
  onWelcome: (welcome: HostWelcome) => void;
  onMessage: (message: HostToExtension) => void;
  /** The connection closed: every session it carried is gone. */
  onDown: () => void;
  onStatus: (status: LinkStatus) => void;
}

const RETRY_SECONDS = [1, 2, 5, 10, 30];
const WELCOME_TIMEOUT_MS = 10_000;

function explain(detail: string): LinkStatus {
  if (/not found/i.test(detail)) {
    return { state: 'not-installed', detail: 'The agent-bridge program is not installed for this browser. Run `agent-bridge install`.' };
  }
  if (/forbidden/i.test(detail)) {
    return {
      state: 'refused',
      detail: 'The installed agent-bridge does not allow this copy of the extension. Run `agent-bridge install` again.'
    };
  }
  return { state: 'down', detail };
}

export class Link {
  readonly #options: LinkOptions;
  #port: chrome.runtime.Port | null = null;
  #status: LinkStatus = { state: 'connecting' };
  #attempt = 0;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #welcomeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: LinkOptions) {
    this.#options = options;
  }

  get status(): LinkStatus {
    return this.#status;
  }

  get connected(): boolean {
    return this.#status.state === 'connected';
  }

  /** Connects, unless connected or connecting already. */
  connect(): void {
    if (this.#port) return;
    clearTimeout(this.#retry);
    this.#set({ state: 'connecting' });
    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    } catch (error) {
      this.#down((error as Error).message);
      return;
    }
    this.#port = port;
    port.onMessage.addListener((raw: unknown) => this.#receive(port, raw));
    port.onDisconnect.addListener(() => {
      if (this.#port !== port) return;
      this.#port = null;
      this.#down(chrome.runtime.lastError?.message ?? 'The agent-bridge program closed the connection.');
    });
    this.#welcomeTimer = setTimeout(() => {
      if (this.#port === port && !this.connected) this.#drop(port, 'The agent-bridge program did not answer.');
    }, WELCOME_TIMEOUT_MS);
    this.send(this.#options.hello());
  }

  /** Connects again now, without waiting for the next retry. */
  reconnect(): void {
    this.#attempt = 0;
    if (!this.#port) this.connect();
  }

  send(message: ExtensionMessage): void {
    try {
      this.#port?.postMessage(message);
    } catch {
      // The port has closed; its onDisconnect says so.
    }
  }

  #receive(port: chrome.runtime.Port, raw: unknown): void {
    const message = parseHostToExtension(raw);
    if (!message || this.#port !== port) return;
    if (message.type === 'welcome') {
      clearTimeout(this.#welcomeTimer);
      if (message.protocol !== PROTOCOL_VERSION) {
        this.#drop(
          port,
          `agent-bridge ${message.hostVersion} speaks protocol ${message.protocol}; this extension speaks ${PROTOCOL_VERSION}. Update whichever is older.`,
          'refused'
        );
        return;
      }
      this.#attempt = 0;
      this.#set({ state: 'connected', hostVersion: message.hostVersion, browserName: message.browserName });
      this.#options.onWelcome(message);
      return;
    }
    if (this.connected) this.#options.onMessage(message);
  }

  #drop(port: chrome.runtime.Port, detail: string, state: 'refused' | 'down' = 'down'): void {
    this.#port = null;
    port.disconnect();
    this.#down(detail, state);
  }

  #down(detail: string, state?: 'refused' | 'down'): void {
    clearTimeout(this.#welcomeTimer);
    this.#set(state ? { state, detail } : explain(detail));
    this.#options.onDown();
    const delay = RETRY_SECONDS[Math.min(this.#attempt, RETRY_SECONDS.length - 1)] ?? 30;
    this.#attempt += 1;
    this.#retry = setTimeout(() => this.connect(), delay * 1000);
  }

  #set(status: LinkStatus): void {
    this.#status = status;
    this.#options.onStatus(status);
  }
}
