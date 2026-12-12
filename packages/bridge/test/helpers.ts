import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import {
  encodeLine,
  encodeNativeMessage,
  LineReader,
  NativeMessageReader,
  parseHostToClient,
  parseHostToExtension,
  PROTOCOL_VERSION,
  type ClientMessage,
  type ExtensionMessage,
  type HostToClient,
  type HostToExtension
} from '@agent-bridge/protocol';
import { resolvePaths, type Paths } from '../src/paths.ts';

/** A home folder of its own, short enough for a socket path. */
export function temporaryHome(): { paths: Paths; remove: () => void } {
  const home = mkdtempSync(path.join(tmpdir(), 'ab-'));
  return { paths: resolvePaths({ AGENT_BRIDGE_HOME: home }), remove: () => rmSync(home, { recursive: true, force: true }) };
}

export async function until<T>(read: () => T | undefined, what: string, timeoutMs = 2000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Stands in for the browser and the extension on the other end of the host's stdin and stdout. */
export class FakeExtension {
  readonly toHost = new PassThrough();
  readonly fromHost = new PassThrough();
  readonly received: HostToExtension[] = [];
  readonly #reader = new NativeMessageReader();

  constructor() {
    this.fromHost.on('data', (chunk: Uint8Array) => {
      for (const raw of this.#reader.push(chunk)) {
        const message = parseHostToExtension(raw);
        if (!message) throw new Error(`the host sent something unreadable: ${JSON.stringify(raw)}`);
        this.received.push(message);
      }
    });
  }

  send(message: ExtensionMessage): void {
    this.toHost.write(encodeNativeMessage(message, Number.MAX_SAFE_INTEGER));
  }

  hello(paused = false): void {
    this.send({
      type: 'hello',
      protocol: PROTOCOL_VERSION,
      extensionVersion: '0.1.0',
      userAgent: 'Mozilla/5.0 Test',
      brands: ['Chromium 159'],
      paused
    });
  }

  next<K extends HostToExtension['type']>(type: K, where: (message: Extract<HostToExtension, { type: K }>) => boolean = () => true) {
    return until(
      () =>
        this.received.find((message): message is Extract<HostToExtension, { type: K }> => message.type === type && where(message as never)),
      `the extension to receive ${type}`
    );
  }
}

/** An MCP server's connection to the host's socket. */
export class FakeClient {
  readonly socket: net.Socket;
  readonly received: HostToClient[] = [];
  readonly #reader = new LineReader();
  closed = false;

  private constructor(socket: net.Socket) {
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      for (const raw of this.#reader.push(chunk)) {
        const message = parseHostToClient(raw);
        if (message) this.received.push(message);
      }
    });
    socket.on('close', () => (this.closed = true));
  }

  static connect(socketPath: string): Promise<FakeClient> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(socketPath, () => resolve(new FakeClient(socket)));
      socket.once('error', reject);
    });
  }

  send(message: ClientMessage): void {
    this.socket.write(encodeLine(message));
  }

  hello(name = 'test-client', watch = false): void {
    this.send({ type: 'hello', protocol: PROTOCOL_VERSION, client: { name, pid: process.pid }, watch });
  }

  next<K extends HostToClient['type']>(type: K, where: (message: Extract<HostToClient, { type: K }>) => boolean = () => true) {
    return until(
      () =>
        this.received.find((message): message is Extract<HostToClient, { type: K }> => message.type === type && where(message as never)),
      `the client to receive ${type}`
    );
  }

  close(): void {
    this.socket.destroy();
  }
}
