// An MCP server's link to a running host: finds one in the run folder, connects to its socket,
// opens a session, and turns tool calls into messages and answers back into results.
// It connects on the first call, and again after the browser goes and comes back.

import { existsSync } from 'node:fs';
import net from 'node:net';
import {
  encodeLine,
  errorResult,
  LineReader,
  parseHostToClient,
  PROTOCOL_VERSION,
  type BrowserInfo,
  type ClientInfo,
  type ClientWelcome,
  type HostRecord,
  type HostToClient,
  type Notice,
  type ToolResult
} from '@agent-bridge/protocol';
import { listHosts, recordPathFor } from '../host/registry.ts';
import { cliCommand } from '../install/install.ts';
import type { Logger } from '../log.ts';
import type { Paths } from '../paths.ts';

export class NotConnectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotConnectedError';
  }
}

export interface ConnectionOptions {
  paths: Paths;
  /** Who this MCP server works for; read when connecting, once the MCP client has introduced itself. */
  client: () => ClientInfo;
  /** A browser to prefer when more than one is connected, by name, such as "Dia". */
  prefer?: string;
  log: Logger;
  /** How long to look for a host before saying none is there. A browser that is starting needs a moment. */
  discoverTimeoutMs?: number;
}

interface PendingCall {
  resolve: (result: ToolResult) => void;
  timer: NodeJS.Timeout;
}

export class BridgeConnection {
  readonly #options: ConnectionOptions;
  #socket: net.Socket | null = null;
  #welcome: ClientWelcome | null = null;
  #host: HostRecord | null = null;
  #connecting: Promise<ClientWelcome> | null = null;
  #pending = new Map<string, PendingCall>();
  #nextId = 1;
  #noticeListeners = new Set<(notice: Notice) => void>();

  constructor(options: ConnectionOptions) {
    this.#options = options;
  }

  get browser(): BrowserInfo | null {
    return this.#welcome?.browser ?? null;
  }

  get sessionId(): string | null {
    return this.#welcome?.sessionId ?? null;
  }

  onNotice(listener: (notice: Notice) => void): void {
    this.#noticeListeners.add(listener);
  }

  /** Connects if not connected. Rejects with NotConnectedError, worded for the agent, when no browser is there. */
  ensure(): Promise<ClientWelcome> {
    if (this.#welcome && this.#socket && !this.#socket.destroyed) {
      // A host removes its record as it closes, before this side may have heard the socket close.
      if (this.#host && existsSync(recordPathFor(this.#options.paths, this.#host.pid))) return Promise.resolve(this.#welcome);
      this.close();
    }
    this.#connecting ??= this.#connect().finally(() => {
      this.#connecting = null;
    });
    return this.#connecting;
  }

  /** Calls a tool in the browser. Every failure comes back as an error result, never as a throw. */
  async call(tool: string, args: Record<string, unknown>, timeoutMs: number): Promise<ToolResult> {
    try {
      await this.ensure();
    } catch (error) {
      return errorResult((error as Error).message);
    }
    const socket = this.#socket;
    if (!socket) return errorResult('The browser connection closed. Try again.');
    const id = String(this.#nextId++);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        resolve(
          errorResult(
            `The browser did not answer within ${Math.round(timeoutMs / 1000)} seconds. The page may be busy, or a dialog may be open.`
          )
        );
      }, timeoutMs);
      this.#pending.set(id, { resolve, timer });
      socket.write(encodeLine({ type: 'call', id, tool, args }));
    });
  }

  close(): void {
    this.#socket?.destroy();
    this.#socket = null;
    this.#welcome = null;
    this.#host = null;
  }

  async #connect(): Promise<ClientWelcome> {
    const host = await this.#discover();
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const s = net.connect(host.socket, () => resolve(s));
      s.once('error', (error) => reject(new NotConnectedError(`Could not reach the ${host.browser.name} bridge: ${error.message}`)));
    });
    socket.setEncoding('utf8');
    const reader = new LineReader();

    const welcome = await new Promise<ClientWelcome>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new NotConnectedError(`The ${host.browser.name} bridge did not answer. Is the browser busy?`));
      }, 5000);
      let greeted = false;
      socket.on('data', (chunk: string) => {
        let messages: unknown[];
        try {
          messages = reader.push(chunk);
        } catch {
          socket.destroy();
          return;
        }
        for (const raw of messages) {
          const message = parseHostToClient(raw);
          if (!message) continue;
          if (!greeted && message.type === 'welcome') {
            greeted = true;
            clearTimeout(timer);
            resolve(message);
          } else if (!greeted && message.type === 'refused') {
            clearTimeout(timer);
            socket.destroy();
            reject(new NotConnectedError(message.reason));
          } else {
            this.#onMessage(message);
          }
        }
      });
      socket.on('close', () => {
        clearTimeout(timer);
        if (!greeted) reject(new NotConnectedError(`The ${host.browser.name} bridge closed the connection.`));
        this.#onClose(socket);
      });
      socket.on('error', () => socket.destroy());
      socket.write(encodeLine({ type: 'hello', protocol: PROTOCOL_VERSION, client: this.#options.client() }));
    });

    this.#socket = socket;
    this.#welcome = welcome;
    this.#host = host;
    this.#options.log.info(
      `connected to ${welcome.browser.name} (extension ${welcome.browser.extensionVersion}), session ${welcome.sessionId}`
    );
    return welcome;
  }

  async #discover(): Promise<HostRecord> {
    const { paths, prefer } = this.#options;
    const deadline = Date.now() + (this.#options.discoverTimeoutMs ?? 2000);
    let hosts: HostRecord[];
    for (;;) {
      hosts = listHosts(paths);
      const chosen = prefer ? hosts.find((host) => host.browser.name.toLowerCase().includes(prefer.toLowerCase())) : hosts[0];
      if (chosen) return chosen;
      if (Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (prefer && hosts.length) {
      throw new NotConnectedError(
        `${prefer} is not connected, but ${hosts.map((host) => host.browser.name).join(' and ')} is. Open ${prefer}, or unset AGENT_BRIDGE_BROWSER to use what is connected.`
      );
    }
    throw new NotConnectedError(
      `No browser is connected to Agent Bridge. Ask the person to open their browser${prefer ? ` (${prefer})` : ''} with the Agent Bridge extension enabled. If it is open, \`${cliCommand(paths)} doctor\` says what is missing.`
    );
  }

  #onMessage(message: HostToClient): void {
    if (message.type === 'result') {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.#pending.delete(message.id);
      pending.resolve(message.result);
    } else if (message.type === 'notice') {
      if (this.#welcome) this.#welcome = { ...this.#welcome, paused: message.notice.kind === 'paused' };
      for (const listener of this.#noticeListeners) listener(message.notice);
    }
  }

  #onClose(socket: net.Socket): void {
    if (this.#socket !== socket) return;
    this.#socket = null;
    this.#welcome = null;
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.resolve(
        errorResult('The browser closed the connection before answering. It may have quit or reloaded the extension; try again.')
      );
      this.#pending.delete(id);
    }
    this.#options.log.info('the browser connection closed');
  }
}
