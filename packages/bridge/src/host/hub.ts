// The native messaging host. The browser starts it when the extension connects, and it lives
// exactly as long as that connection. It relays between the extension (over stdin/stdout,
// length-prefixed) and any number of MCP servers (over a private socket, one line per
// message), giving each MCP server a session of its own.

import { randomUUID } from 'node:crypto';
import { chmodSync, unlinkSync } from 'node:fs';
import net from 'node:net';
import type { Readable, Writable } from 'node:stream';
import {
  encodeLine,
  encodeNativeMessage,
  errorResult,
  FrameTooLargeError,
  LineReader,
  NativeMessageReader,
  parseClientMessage,
  parseExtensionMessage,
  PROTOCOL_VERSION,
  type BrowserInfo,
  type ClientMessage,
  type ExtensionHello,
  type ExtensionMessage,
  type HostToClient,
  type HostToExtension,
  type SessionInfo
} from '@agent-bridge/protocol';
import type { Logger } from '../log.ts';
import { ensurePrivateDir, type Paths } from '../paths.ts';
import { MAX_SOCKET_PATH, removeRecord, socketPathFor, writeRecord } from './registry.ts';

export interface HubOptions {
  paths: Paths;
  pid: number;
  browserName: string;
  hostVersion: string;
  /** From the browser: the extension's messages. */
  input: Readable;
  /** To the browser. */
  output: Writable;
  log: Logger;
  /** How long the extension has to say hello before the host gives up. */
  helloTimeoutMs?: number;
  /** How long an MCP server has to say hello after connecting. */
  clientHelloTimeoutMs?: number;
}

interface Client {
  socket: net.Socket;
  reader: LineReader;
  greeted: boolean;
  session: SessionInfo | null;
  timer: NodeJS.Timeout | null;
}

interface Pending {
  client: Client;
  callId: string;
}

export class Hub {
  readonly #options: HubOptions;
  readonly #reader = new NativeMessageReader();
  readonly #clients = new Set<Client>();
  readonly #pending = new Map<string, Pending>();
  readonly #socketPath: string;
  #server: net.Server | null = null;
  #browser: BrowserInfo | null = null;
  #extensionProtocol = PROTOCOL_VERSION;
  #paused = false;
  #nextId = 1;
  #closed = false;
  #helloTimer: NodeJS.Timeout | null = null;
  #finish: () => void = () => {};
  readonly #finished: Promise<void>;

  constructor(options: HubOptions) {
    this.#options = options;
    this.#socketPath = socketPathFor(options.paths, options.pid);
    this.#finished = new Promise((resolve) => (this.#finish = resolve));
  }

  /** Starts relaying. Resolves once the extension has gone and the host has cleaned up after itself. */
  run(): Promise<void> {
    const { input, output, log } = this.#options;
    input.on('data', (chunk: Uint8Array) => this.#fromExtension(chunk));
    input.on('end', () => this.close('the browser closed the connection'));
    input.on('error', (error) => this.close(`reading from the browser failed: ${error.message}`));
    output.on('error', (error) => this.close(`writing to the browser failed: ${error.message}`));
    this.#helloTimer = setTimeout(() => {
      if (!this.#browser) this.close('the extension never said hello');
    }, this.#options.helloTimeoutMs ?? 10_000);
    log.info(`started for ${this.#options.browserName}`);
    return this.#finished;
  }

  get sessions(): SessionInfo[] {
    return [...this.#clients].flatMap((client) => (client.session ? [client.session] : []));
  }

  get socketPath(): string {
    return this.#socketPath;
  }

  close(reason: string): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#options.log.info(`closing: ${reason}`);
    if (this.#helloTimer) clearTimeout(this.#helloTimer);
    for (const client of this.#clients) {
      if (client.timer) clearTimeout(client.timer);
      client.socket.destroy();
    }
    this.#clients.clear();
    this.#pending.clear();
    this.#server?.close();
    removeRecord(this.#options.paths, this.#options.pid);
    this.#finish();
  }

  // The extension's side.

  #toExtension(message: HostToExtension): boolean {
    try {
      this.#options.output.write(encodeNativeMessage(message));
      return true;
    } catch (error) {
      if (error instanceof FrameTooLargeError) return false;
      throw error;
    }
  }

  #fromExtension(chunk: Uint8Array): void {
    let messages: unknown[];
    try {
      messages = this.#reader.push(chunk);
    } catch (error) {
      this.close(`the extension sent a frame that could not be read: ${(error as Error).message}`);
      return;
    }
    for (const raw of messages) {
      const message = parseExtensionMessage(raw);
      if (!message) {
        this.#options.log.warn('ignored a malformed message from the extension');
        continue;
      }
      this.#onExtensionMessage(message);
    }
  }

  #onExtensionMessage(message: ExtensionMessage): void {
    switch (message.type) {
      case 'hello':
        void this.#onHello(message);
        return;
      case 'result': {
        const pending = this.#pending.get(message.id);
        if (!pending) return;
        this.#pending.delete(message.id);
        this.#toClient(pending.client, { type: 'result', id: pending.callId, result: message.result });
        return;
      }
      case 'notice':
        this.#paused = message.notice.kind === 'paused';
        for (const client of this.#clients) if (client.greeted) this.#toClient(client, { type: 'notice', notice: message.notice });
        return;
    }
  }

  async #onHello(hello: ExtensionHello): Promise<void> {
    if (this.#helloTimer) clearTimeout(this.#helloTimer);
    const { paths, pid, browserName, hostVersion, log } = this.#options;
    this.#browser = { name: browserName, userAgent: hello.userAgent, brands: hello.brands, extensionVersion: hello.extensionVersion };
    this.#extensionProtocol = hello.protocol;
    this.#paused = hello.paused;
    this.#toExtension({ type: 'welcome', protocol: PROTOCOL_VERSION, hostVersion, browserName });
    log.info(`extension ${hello.extensionVersion} said hello (protocol ${hello.protocol})`);
    try {
      if (!this.#server) await this.#listen();
      writeRecord(paths, {
        protocol: PROTOCOL_VERSION,
        pid,
        socket: this.#socketPath,
        hostVersion,
        browser: this.#browser,
        startedAt: Date.now()
      });
    } catch (error) {
      this.close(`could not open the socket: ${(error as Error).message}`);
    }
  }

  #listen(): Promise<void> {
    ensurePrivateDir(this.#options.paths.run);
    if (Buffer.byteLength(this.#socketPath) > MAX_SOCKET_PATH) {
      return Promise.reject(new Error(`the socket path is too long for this system: ${this.#socketPath}`));
    }
    try {
      unlinkSync(this.#socketPath);
    } catch {
      // Nothing left over.
    }
    const server = net.createServer((socket) => this.#onConnection(socket));
    this.#server = server;
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.#socketPath, () => {
        server.off('error', reject);
        server.on('error', (error) => this.#options.log.error(`socket: ${error.message}`));
        chmodSync(this.#socketPath, 0o600);
        resolve();
      });
    });
  }

  // The MCP servers' side.

  #toClient(client: Client, message: HostToClient): void {
    if (!client.socket.destroyed) client.socket.write(encodeLine(message));
  }

  #onConnection(socket: net.Socket): void {
    const client: Client = { socket, reader: new LineReader(), greeted: false, session: null, timer: null };
    this.#clients.add(client);
    client.timer = setTimeout(() => {
      if (!client.greeted) socket.destroy();
    }, this.#options.clientHelloTimeoutMs ?? 5_000);
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      let messages: unknown[];
      try {
        messages = client.reader.push(chunk);
      } catch {
        socket.destroy();
        return;
      }
      for (const raw of messages) {
        const message = parseClientMessage(raw);
        if (message) this.#onClientMessage(client, message);
        else this.#toClient(client, { type: 'refused', reason: 'That message could not be read.' });
      }
    });
    socket.on('close', () => this.#dropClient(client));
    socket.on('error', () => socket.destroy());
  }

  #onClientMessage(client: Client, message: ClientMessage): void {
    if (message.type === 'hello') {
      if (client.greeted) return;
      if (client.timer) clearTimeout(client.timer);
      const browser = this.#browser;
      if (!browser) {
        this.#refuse(client, 'The browser has not finished connecting. Try again in a moment.');
        return;
      }
      if (message.protocol !== PROTOCOL_VERSION || this.#extensionProtocol !== PROTOCOL_VERSION) {
        this.#refuse(
          client,
          `Version mismatch: this host speaks protocol ${PROTOCOL_VERSION}, the MCP server ${message.protocol}, the extension ${this.#extensionProtocol}. Update them together.`
        );
        return;
      }
      client.greeted = true;
      if (!message.watch) {
        client.session = { id: randomUUID(), client: message.client, openedAt: Date.now() };
        this.#toExtension({ type: 'session.open', session: client.session });
        this.#options.log.info(`session ${client.session.id} opened for ${message.client.name} (pid ${message.client.pid})`);
      }
      this.#toClient(client, {
        type: 'welcome',
        protocol: PROTOCOL_VERSION,
        sessionId: client.session?.id ?? null,
        browser,
        sessions: this.sessions,
        paused: this.#paused
      });
      return;
    }

    if (!client.session) {
      this.#toClient(client, {
        type: 'result',
        id: message.id,
        result: errorResult(client.greeted ? 'This connection only watches; it cannot call tools.' : 'Say hello before calling a tool.')
      });
      return;
    }
    const id = String(this.#nextId++);
    this.#pending.set(id, { client, callId: message.id });
    const sent = this.#toExtension({ type: 'call', id, sessionId: client.session.id, tool: message.tool, args: message.args });
    if (!sent) {
      this.#pending.delete(id);
      this.#toClient(client, {
        type: 'result',
        id: message.id,
        result: errorResult('The arguments are too large to send to the browser (1 MB at most).')
      });
    }
  }

  #refuse(client: Client, reason: string): void {
    this.#toClient(client, { type: 'refused', reason });
    client.socket.end();
  }

  #dropClient(client: Client): void {
    if (client.timer) clearTimeout(client.timer);
    if (!this.#clients.delete(client)) return;
    for (const [id, pending] of this.#pending) if (pending.client === client) this.#pending.delete(id);
    if (client.session && !this.#closed) {
      this.#toExtension({ type: 'session.close', sessionId: client.session.id });
      this.#options.log.info(`session ${client.session.id} closed`);
    }
  }
}
