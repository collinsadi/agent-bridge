import { describe, expect, it } from 'vitest';
import {
  errorResult,
  parseClientMessage,
  parseExtensionMessage,
  parseHostRecord,
  parseHostToClient,
  parseHostToExtension,
  PROTOCOL_VERSION,
  textResult
} from '../src/index.ts';

const client = { name: 'test-client', pid: 42 };
const browser = { name: 'Dia', userAgent: 'Mozilla/5.0', brands: ['Chromium 159'], extensionVersion: '0.1.0' };

describe('messages from the extension', () => {
  it('accepts a hello, a result and a notice', () => {
    const hello = { type: 'hello', protocol: PROTOCOL_VERSION, extensionVersion: '0.1.0', userAgent: 'UA', brands: [], paused: false };
    expect(parseExtensionMessage(hello)).toEqual(hello);
    expect(parseExtensionMessage({ type: 'result', id: '1', result: textResult('done') })).not.toBeNull();
    expect(parseExtensionMessage({ type: 'notice', notice: { kind: 'paused' } })).not.toBeNull();
  });

  it('refuses what is malformed', () => {
    expect(parseExtensionMessage(null)).toBeNull();
    expect(parseExtensionMessage([])).toBeNull();
    expect(parseExtensionMessage({ type: 'hello' })).toBeNull();
    expect(parseExtensionMessage({ type: 'result', id: 1, result: textResult('x') })).toBeNull();
    expect(parseExtensionMessage({ type: 'result', id: '1', result: { content: [{ type: 'image', data: 'x' }] } })).toBeNull();
    expect(parseExtensionMessage({ type: 'notice', notice: { kind: 'exploded' } })).toBeNull();
    expect(parseExtensionMessage({ type: 'unknown' })).toBeNull();
  });
});

describe('messages to the extension', () => {
  it('accepts each kind', () => {
    expect(parseHostToExtension({ type: 'welcome', protocol: 1, hostVersion: '0.1.0', browserName: 'Dia' })).not.toBeNull();
    expect(parseHostToExtension({ type: 'session.open', session: { id: 's', client, openedAt: 1 } })).not.toBeNull();
    expect(parseHostToExtension({ type: 'session.close', sessionId: 's' })).not.toBeNull();
    expect(parseHostToExtension({ type: 'call', id: '1', sessionId: 's', tool: 'navigate', args: {} })).not.toBeNull();
  });

  it('refuses a call without arguments as an object', () => {
    expect(parseHostToExtension({ type: 'call', id: '1', sessionId: 's', tool: 'navigate', args: [] })).toBeNull();
    expect(parseHostToExtension({ type: 'session.open', session: { id: 's', client: { name: 'x' }, openedAt: 1 } })).toBeNull();
  });
});

describe('messages between an MCP server and the host', () => {
  it('accepts a hello, a watcher hello and a call', () => {
    expect(parseClientMessage({ type: 'hello', protocol: 1, client })).not.toBeNull();
    expect(parseClientMessage({ type: 'hello', protocol: 1, client, watch: true })).not.toBeNull();
    expect(parseClientMessage({ type: 'call', id: 'a', tool: 'computer', args: { action: 'screenshot' } })).not.toBeNull();
    expect(parseClientMessage({ type: 'hello', protocol: 1, client, watch: 'yes' })).toBeNull();
  });

  it('accepts what the host answers', () => {
    expect(parseHostToClient({ type: 'welcome', protocol: 1, sessionId: 's', browser, sessions: [], paused: false })).not.toBeNull();
    expect(parseHostToClient({ type: 'welcome', protocol: 1, sessionId: null, browser, sessions: [], paused: false })).not.toBeNull();
    expect(parseHostToClient({ type: 'result', id: 'a', result: errorResult('no') })).not.toBeNull();
    expect(parseHostToClient({ type: 'refused', reason: 'old protocol' })).not.toBeNull();
    expect(parseHostToClient({ type: 'refused' })).toBeNull();
  });

  it('reads a host record from the run folder', () => {
    const record = { protocol: 1, pid: 7, socket: '/tmp/7.sock', hostVersion: '0.1.0', browser, startedAt: 1 };
    expect(parseHostRecord(record)).toEqual(record);
    expect(parseHostRecord({ ...record, browser: { name: 'Dia' } })).toBeNull();
  });
});

describe('results', () => {
  it('marks errors', () => {
    expect(textResult('a')).toEqual({ content: [{ type: 'text', text: 'a' }] });
    expect(errorResult('b')).toEqual({ content: [{ type: 'text', text: 'b' }], isError: true });
  });
});
