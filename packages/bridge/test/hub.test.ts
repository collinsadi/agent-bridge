import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { textResult } from '@agent-bridge/protocol';
import { Hub } from '../src/host/hub.ts';
import { listHosts, recordPathFor } from '../src/host/registry.ts';
import { silentLogger } from '../src/log.ts';
import { FakeClient, FakeExtension, temporaryHome, until } from './helpers.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function startHub(options: { helloTimeoutMs?: number } = {}) {
  const home = temporaryHome();
  const extension = new FakeExtension();
  const hub = new Hub({
    paths: home.paths,
    pid: process.pid,
    browserName: 'Dia',
    hostVersion: '0.1.0',
    input: extension.toHost,
    output: extension.fromHost,
    log: silentLogger,
    ...options
  });
  const finished = hub.run();
  cleanups.push(() => {
    hub.close('test over');
    home.remove();
  });
  return { home, extension, hub, finished };
}

async function connected() {
  const started = startHub();
  started.extension.hello();
  await started.extension.next('welcome');
  const record = await until(() => listHosts(started.home.paths)[0], 'the host record');
  return { ...started, record };
}

describe('the host', () => {
  it('announces itself only once the extension has said hello', async () => {
    const { home, extension } = startHub();
    expect(listHosts(home.paths)).toEqual([]);
    extension.hello();
    const welcome = await extension.next('welcome');
    expect(welcome.browserName).toBe('Dia');
    const record = await until(() => listHosts(home.paths)[0], 'the host record');
    expect(record.browser).toMatchObject({ name: 'Dia', extensionVersion: '0.1.0', brands: ['Chromium 159'] });
    expect(existsSync(record.socket)).toBe(true);
  });

  it('opens a session for an MCP server and relays its calls and their results', async () => {
    const { extension, record } = await connected();
    const client = await FakeClient.connect(record.socket);
    client.hello('claude-code');
    const welcome = await client.next('welcome');
    expect(welcome.sessionId).toEqual(expect.any(String));
    expect(welcome.browser.name).toBe('Dia');

    const opened = await extension.next('session.open');
    expect(opened.session).toMatchObject({ id: welcome.sessionId, client: { name: 'claude-code', pid: process.pid } });

    client.send({ type: 'call', id: 'c1', tool: 'navigate', args: { url: 'https://example.com' } });
    const call = await extension.next('call');
    expect(call).toMatchObject({ sessionId: welcome.sessionId, tool: 'navigate', args: { url: 'https://example.com' } });

    extension.send({ type: 'result', id: call.id, result: textResult('Navigated.') });
    const result = await client.next('result');
    expect(result).toEqual({ type: 'result', id: 'c1', result: textResult('Navigated.') });
    client.close();
  });

  it('keeps two sessions apart', async () => {
    const { extension, record } = await connected();
    const first = await FakeClient.connect(record.socket);
    const second = await FakeClient.connect(record.socket);
    first.hello('first');
    second.hello('second');
    const [a, b] = await Promise.all([first.next('welcome'), second.next('welcome')]);
    expect(a.sessionId).not.toBe(b.sessionId);

    first.send({ type: 'call', id: 'same', tool: 'tabs_context', args: {} });
    second.send({ type: 'call', id: 'same', tool: 'tabs_context', args: {} });
    const callA = await extension.next('call', (call) => call.sessionId === a.sessionId);
    const callB = await extension.next('call', (call) => call.sessionId === b.sessionId);
    expect(callA.id).not.toBe(callB.id);

    extension.send({ type: 'result', id: callB.id, result: textResult('for second') });
    extension.send({ type: 'result', id: callA.id, result: textResult('for first') });
    expect((await first.next('result')).result).toEqual(textResult('for first'));
    expect((await second.next('result')).result).toEqual(textResult('for second'));
    first.close();
    second.close();
  });

  it('closes the session in the browser when its MCP server goes', async () => {
    const { extension, record } = await connected();
    const client = await FakeClient.connect(record.socket);
    client.hello();
    const { sessionId } = await client.next('welcome');
    client.close();
    const closed = await extension.next('session.close');
    expect(closed.sessionId).toBe(sessionId);
  });

  it('lets a watcher read status without opening a session or calling tools', async () => {
    const { extension, record } = await connected();
    const worker = await FakeClient.connect(record.socket);
    worker.hello('worker');
    await worker.next('welcome');
    const watcher = await FakeClient.connect(record.socket);
    watcher.hello('doctor', true);
    const welcome = await watcher.next('welcome');
    expect(welcome.sessionId).toBeNull();
    expect(welcome.sessions.map((session) => session.client.name)).toEqual(['worker']);
    expect(extension.received.filter((message) => message.type === 'session.open')).toHaveLength(1);

    watcher.send({ type: 'call', id: 'w1', tool: 'tabs_context', args: {} });
    expect((await watcher.next('result')).result.isError).toBe(true);
    worker.close();
    watcher.close();
  });

  it('refuses an MCP server that speaks another protocol version', async () => {
    const { record } = await connected();
    const client = await FakeClient.connect(record.socket);
    client.send({ type: 'hello', protocol: 999, client: { name: 'future', pid: 1 } });
    const refusal = await client.next('refused');
    expect(refusal.reason).toMatch(/protocol/);
    await until(() => (client.closed ? true : undefined), 'the socket to close');
  });

  it('tells every session when the person pauses or resumes agents', async () => {
    const { extension, record } = await connected();
    const client = await FakeClient.connect(record.socket);
    client.hello();
    await client.next('welcome');
    extension.send({ type: 'notice', notice: { kind: 'paused' } });
    expect((await client.next('notice')).notice).toEqual({ kind: 'paused' });
    const late = await FakeClient.connect(record.socket);
    late.hello('late');
    expect((await late.next('welcome')).paused).toBe(true);
    client.close();
    late.close();
  });

  it('answers with an error, not silence, when the arguments are too large for the browser', async () => {
    const { record } = await connected();
    const client = await FakeClient.connect(record.socket);
    client.hello();
    await client.next('welcome');
    client.send({ type: 'call', id: 'big', tool: 'javascript', args: { code: 'x'.repeat(1024 * 1024) } });
    const result = await client.next('result');
    expect(result.result.isError).toBe(true);
    client.close();
  });

  it('cleans up after itself when the browser closes the connection', async () => {
    const { home, extension, finished, record } = await connected();
    const client = await FakeClient.connect(record.socket);
    client.hello();
    await client.next('welcome');
    extension.toHost.end();
    await finished;
    expect(existsSync(record.socket)).toBe(false);
    expect(existsSync(recordPathFor(home.paths, process.pid))).toBe(false);
    await until(() => (client.closed ? true : undefined), 'the client socket to close');
  });

  it('gives up when the extension never says hello', async () => {
    const { home, finished } = startHub({ helloTimeoutMs: 30 });
    await finished;
    expect(listHosts(home.paths)).toEqual([]);
  });
});
