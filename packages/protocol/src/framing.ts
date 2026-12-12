// Two ways of cutting a byte stream into messages.
//
// Native messaging (browser <-> host): each message is a 32-bit length in the platform's byte
// order, which is little-endian on every platform Chromium runs on, followed by that many bytes
// of UTF-8 JSON. A host may send the browser at most 1 MB at a time; the browser may send a
// host up to 64 MiB.
//
// The host's socket (host <-> MCP server): one JSON object per line. JSON.stringify never
// writes a raw newline, so a newline always ends a message.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The most a native host may send the browser in one message. */
export const MAX_TO_BROWSER = 1024 * 1024;

/** The most the browser sends a native host in one message. */
export const MAX_FROM_BROWSER = 64 * 1024 * 1024;

/** The most this bridge accepts on one line of its socket. */
export const MAX_LINE = 64 * 1024 * 1024;

export class FrameTooLargeError extends Error {
  readonly bytes: number;
  readonly limit: number;

  constructor(bytes: number, limit: number) {
    super(`A message of ${bytes} bytes is over the limit of ${limit} bytes.`);
    this.name = 'FrameTooLargeError';
    this.bytes = bytes;
    this.limit = limit;
  }
}

export function encodeNativeMessage(message: unknown, limit = MAX_TO_BROWSER): Uint8Array {
  const body = encoder.encode(JSON.stringify(message));
  if (body.length > limit) throw new FrameTooLargeError(body.length, limit);
  const frame = new Uint8Array(4 + body.length);
  new DataView(frame.buffer).setUint32(0, body.length, true);
  frame.set(body, 4);
  return frame;
}

/** Collects bytes from a native messaging stream and hands back each whole message. */
export class NativeMessageReader {
  #buffer = new Uint8Array(0);
  readonly #limit: number;

  constructor(limit = MAX_FROM_BROWSER) {
    this.#limit = limit;
  }

  push(chunk: Uint8Array): unknown[] {
    const joined = new Uint8Array(this.#buffer.length + chunk.length);
    joined.set(this.#buffer, 0);
    joined.set(chunk, this.#buffer.length);
    this.#buffer = joined;

    const messages: unknown[] = [];
    while (this.#buffer.length >= 4) {
      const length = new DataView(this.#buffer.buffer, this.#buffer.byteOffset, 4).getUint32(0, true);
      if (length > this.#limit) throw new FrameTooLargeError(length, this.#limit);
      if (this.#buffer.length < 4 + length) break;
      messages.push(JSON.parse(decoder.decode(this.#buffer.subarray(4, 4 + length))));
      this.#buffer = this.#buffer.slice(4 + length);
    }
    return messages;
  }

  /** Bytes received that do not yet make a whole message. */
  get pending(): number {
    return this.#buffer.length;
  }
}

export function encodeLine(message: unknown): string {
  return `${JSON.stringify(message)}\n`;
}

/** Collects text from a line-per-message stream and hands back each whole message. */
export class LineReader {
  #pending = '';
  readonly #decoder = new TextDecoder();
  readonly #limit: number;

  constructor(limit = MAX_LINE) {
    this.#limit = limit;
  }

  push(chunk: string | Uint8Array): unknown[] {
    this.#pending += typeof chunk === 'string' ? chunk : this.#decoder.decode(chunk, { stream: true });
    const messages: unknown[] = [];
    let end = this.#pending.indexOf('\n');
    while (end !== -1) {
      const line = this.#pending.slice(0, end).replace(/\r$/, '');
      this.#pending = this.#pending.slice(end + 1);
      if (line.trim() !== '') messages.push(JSON.parse(line));
      end = this.#pending.indexOf('\n');
    }
    if (this.#pending.length > this.#limit) throw new FrameTooLargeError(this.#pending.length, this.#limit);
    return messages;
  }
}
