import { describe, expect, it } from 'vitest';
import { encodeLine, encodeNativeMessage, FrameTooLargeError, LineReader, MAX_TO_BROWSER, NativeMessageReader } from '../src/index.ts';

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

describe('native messaging frames', () => {
  it('prefixes the UTF-8 body with its length, little-endian', () => {
    const frame = encodeNativeMessage({ type: 'hello' });
    const body = new TextEncoder().encode('{"type":"hello"}');
    expect(new DataView(frame.buffer).getUint32(0, true)).toBe(body.length);
    expect(frame.subarray(4)).toEqual(body);
  });

  it('counts bytes, not characters, for text outside ASCII', () => {
    const frame = encodeNativeMessage({ text: 'café ☕ 日本' });
    const length = new DataView(frame.buffer).getUint32(0, true);
    expect(length).toBe(frame.length - 4);
    expect(new NativeMessageReader().push(frame)).toEqual([{ text: 'café ☕ 日本' }]);
  });

  it('reads messages however the stream is cut', () => {
    const stream = concat(encodeNativeMessage({ n: 1 }), encodeNativeMessage({ n: 2, s: 'x'.repeat(300) }), encodeNativeMessage({ n: 3 }));
    const reader = new NativeMessageReader();
    const seen: unknown[] = [];
    for (const byte of stream) seen.push(...reader.push(Uint8Array.of(byte)));
    expect(seen).toEqual([{ n: 1 }, { n: 2, s: 'x'.repeat(300) }, { n: 3 }]);
    expect(reader.pending).toBe(0);
  });

  it('reads several messages from one chunk', () => {
    const reader = new NativeMessageReader();
    expect(reader.push(concat(encodeNativeMessage('a'), encodeNativeMessage('b')))).toEqual(['a', 'b']);
  });

  it('refuses to send the browser more than 1 MB', () => {
    expect(() => encodeNativeMessage({ data: 'x'.repeat(MAX_TO_BROWSER) })).toThrow(FrameTooLargeError);
  });

  it('refuses a frame whose declared length is over its limit, before buffering it', () => {
    const reader = new NativeMessageReader(16);
    const header = new Uint8Array(4);
    new DataView(header.buffer).setUint32(0, 17, true);
    expect(() => reader.push(header)).toThrow(FrameTooLargeError);
  });
});

describe('line frames', () => {
  it('writes one JSON object and a newline', () => {
    expect(encodeLine({ a: 'line\nbreak' })).toBe('{"a":"line\\nbreak"}\n');
  });

  it('reads lines however the stream is cut, and skips blank lines', () => {
    const reader = new LineReader();
    const text = `${encodeLine({ n: 1 })}\n${encodeLine({ n: 2 })}`;
    const seen: unknown[] = [];
    for (const char of text) seen.push(...reader.push(char));
    expect(seen).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it('accepts bytes, including a character split between chunks', () => {
    const reader = new LineReader();
    const bytes = new TextEncoder().encode(encodeLine({ word: 'naïve' }));
    const split = bytes.indexOf(0xc3) + 1;
    expect(reader.push(bytes.subarray(0, split))).toEqual([]);
    expect(reader.push(bytes.subarray(split))).toEqual([{ word: 'naïve' }]);
  });

  it('tolerates a carriage return before the newline', () => {
    expect(new LineReader().push('{"ok":true}\r\n')).toEqual([{ ok: true }]);
  });

  it('refuses a line that grows past its limit without ending', () => {
    const reader = new LineReader(8);
    expect(() => reader.push('{"long":"line"')).toThrow(FrameTooLargeError);
  });
});
