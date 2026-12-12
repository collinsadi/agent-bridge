import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { textResult, type ToolCall } from '@agent-bridge/protocol';
import { Hub } from '../src/host/hub.ts';
import { silentLogger } from '../src/log.ts';
import { BridgeConnection } from '../src/mcp/connection.ts';
import { createServer } from '../src/mcp/server.ts';
import { TOOLS } from '../src/mcp/tools.ts';
import type { Paths } from '../src/paths.ts';
import { FakeExtension, temporaryHome, until } from './helpers.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A browser whose extension answers every call by describing it. */
async function startBrowser(paths: Paths, name = 'Dia', pid = process.pid) {
  const extension = new FakeExtension();
  const hub = new Hub({
    paths,
    pid,
    browserName: name,
    hostVersion: '0.1.0',
    input: extension.toHost,
    output: extension.fromHost,
    log: silentLogger
  });
  const finished = hub.run();
  extension.fromHost.on('data', () => {
    for (const message of extension.received.splice(0)) {
      if (message.type === 'call') answer(extension, message, name);
      else extension.received.push(message);
    }
  });
  extension.hello();
  await until(() => (hub.socketPath && extension.received.some((m) => m.type === 'welcome') ? true : undefined), 'the browser to connect');
  const stop = () => {
    hub.close('test over');
    return finished;
  };
  cleanups.push(stop);
  return { extension, hub, stop };
}

function answer(extension: FakeExtension, call: ToolCall, browser: string) {
  extension.send({ type: 'result', id: call.id, result: textResult(`${browser} ran ${call.tool} ${JSON.stringify(call.args)}`) });
}

async function startAgent(paths: Paths, options: { prefer?: string; discoverTimeoutMs?: number } = {}) {
  let server: ReturnType<typeof createServer> | null = null;
  const connection = new BridgeConnection({
    paths,
    log: silentLogger,
    discoverTimeoutMs: options.discoverTimeoutMs ?? 500,
    ...(options.prefer ? { prefer: options.prefer } : {}),
    client: () => ({ name: server?.server.getClientVersion()?.name ?? 'unknown', pid: process.pid })
  });
  server = createServer({ connection, uploadLimitMb: 1 });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(clientSide);
  cleanups.push(async () => {
    connection.close();
    await client.close();
  });
  return { client, connection };
}

const textOf = (result: Awaited<ReturnType<Client['callTool']>>) =>
  (result.content as { type: string; text?: string }[]).map((block) => block.text ?? '').join('\n');

describe('the MCP server', () => {
  it('offers the browser tools, with usage instructions', async () => {
    const { paths, remove } = temporaryHome();
    cleanups.push(remove);
    const { client } = await startAgent(paths);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(TOOLS.map((tool) => tool.name).sort());
    const computer = tools.find((tool) => tool.name === 'computer');
    expect(computer?.inputSchema.required).toEqual(['tab_id', 'action']);
    expect(client.getInstructions()).toMatch(/tabs_context first/);
  });

  it('opens a session named for its client and relays a call to the browser', async () => {
    const { paths, remove } = temporaryHome();
    cleanups.push(remove);
    const { extension } = await startBrowser(paths);
    const { client } = await startAgent(paths);
    const result = await client.callTool({ name: 'tabs_context', arguments: { create_if_empty: true } });
    expect(textOf(result)).toBe('Dia ran tabs_context {"create_if_empty":true}');
    expect(result.isError).toBeFalsy();
    const opened = await until(() => extension.received.find((m) => m.type === 'session.open'), 'a session');
    expect(opened.type === 'session.open' && opened.session.client.name).toBe('test-agent');
  });

  it('refuses arguments that do not fit the schema before the browser sees them', async () => {
    const { paths, remove } = temporaryHome();
    cleanups.push(remove);
    await startBrowser(paths);
    const { client } = await startAgent(paths);
    const result = await client.callTool({ name: 'navigate', arguments: { url: 'https://example.com' } }).catch((error: Error) => ({
      isError: true,
      content: [{ type: 'text', text: error.message }]
    }));
    expect(result.isError).toBe(true);
    expect(textOf(result as never)).toMatch(/tab_id/);
  });

  it('says what to do when no browser is connected', async () => {
    const { paths, remove } = temporaryHome();
    cleanups.push(remove);
    const { client } = await startAgent(paths, { discoverTimeoutMs: 50 });
    const result = await client.callTool({ name: 'tabs_context', arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/No browser is connected/);
    expect(textOf(result)).toContain('`agent-bridge doctor`');
  });

  it('gives the installed command by its full path, since its folder is seldom on PATH', async () => {
    const { paths, remove } = temporaryHome();
    cleanups.push(remove);
    mkdirSync(paths.bin, { recursive: true });
    writeFileSync(path.join(paths.bin, 'agent-bridge'), '#!/bin/sh\n', { mode: 0o755 });
    const { client } = await startAgent(paths, { discoverTimeoutMs: 50 });
    const result = await client.callTool({ name: 'tabs_context', arguments: {} });
    expect(textOf(result)).toContain(`\`${path.join(paths.bin, 'agent-bridge')} doctor\``);
  });

  it('finds the browser again after it goes and comes back', async () => {
    const { paths, remove } = temporaryHome();
    cleanups.push(remove);
    const first = await startBrowser(paths);
    const { client } = await startAgent(paths);
    expect(textOf(await client.callTool({ name: 'tabs_context', arguments: {} }))).toMatch(/^Dia ran/);
    await first.stop();
    await startBrowser(paths, 'Dia');
    expect(textOf(await client.callTool({ name: 'tabs_context', arguments: {} }))).toMatch(/^Dia ran/);
  });

  it('prefers the browser it is told to when two are connected', async () => {
    const { paths, remove } = temporaryHome();
    cleanups.push(remove);
    await startBrowser(paths, 'Dia', process.pid);
    await startBrowser(paths, 'Google Chrome', process.ppid);
    const { client } = await startAgent(paths, { prefer: 'dia' });
    expect(textOf(await client.callTool({ name: 'tabs_context', arguments: {} }))).toMatch(/^Dia ran/);
    const other = await startAgent(paths, { prefer: 'chrome' });
    expect(textOf(await other.client.callTool({ name: 'tabs_context', arguments: {} }))).toMatch(/^Google Chrome ran/);
  });

  it('refuses to upload credentials, and sends real paths for other files', async () => {
    const { paths, remove } = temporaryHome();
    cleanups.push(remove);
    await startBrowser(paths);
    const { client } = await startAgent(paths);
    const folder = mkdtempSync(path.join(tmpdir(), 'ab-up-'));
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
    writeFileSync(path.join(folder, '.env'), 'SECRET=1');
    writeFileSync(path.join(folder, 'photo.png'), 'png');

    const refused = await client.callTool({ name: 'upload_file', arguments: { tab_id: 1, ref: 'e3', paths: [path.join(folder, '.env')] } });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toMatch(/credential/);

    const sent = await client.callTool({
      name: 'upload_file',
      arguments: { tab_id: 1, ref: 'e3', paths: [path.join(folder, 'photo.png')] }
    });
    expect(sent.isError).toBeFalsy();
    expect(textOf(sent)).toContain('photo.png');
  });

  it('checks each step of a batch against its own tool', async () => {
    const { paths, remove } = temporaryHome();
    cleanups.push(remove);
    await startBrowser(paths);
    const { client } = await startAgent(paths);
    const bad = await client.callTool({ name: 'batch', arguments: { steps: [{ tool: 'navigate', args: { tab_id: 1 } }] } });
    expect(bad.isError).toBe(true);
    expect(textOf(bad)).toMatch(/Step "navigate": url/);

    const good = await client.callTool({
      name: 'batch',
      arguments: {
        steps: [
          { tool: 'navigate', args: { tab_id: 1, url: 'example.com' } },
          { tool: 'computer', args: { tab_id: 1, action: 'screenshot' } }
        ]
      }
    });
    expect(good.isError).toBeFalsy();
    expect(textOf(good)).toMatch(/^Dia ran batch/);
  });
});
