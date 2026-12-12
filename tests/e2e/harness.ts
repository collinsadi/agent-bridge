// Runs the real thing: the built bridge installed into a temporary home, Chrome for Testing with a
// temporary profile and the built extension, a local site to work on, and agents that speak MCP
// over stdio. Nothing touches the person's own browsers or settings.

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
export const BUNDLE = path.join(ROOT, 'packages/bridge/dist/agent-bridge.mjs');
const FIXTURES = path.join(import.meta.dirname, 'fixtures');

/** Chrome for Testing: AGENT_BRIDGE_CHROME, or the newest in the Playwright cache. */
export function findChrome(): string | null {
  const named = process.env.AGENT_BRIDGE_CHROME;
  if (named) return existsSync(named) ? named : null;
  const cache =
    process.platform === 'darwin' ? path.join(homedir(), 'Library/Caches/ms-playwright') : path.join(homedir(), '.cache/ms-playwright');
  if (!existsSync(cache)) return null;
  const builds = readdirSync(cache)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
  for (const build of builds) {
    const candidates =
      process.platform === 'darwin'
        ? ['chrome-mac-arm64', 'chrome-mac-x64', 'chrome-mac'].map((dir) =>
            path.join(cache, build, dir, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')
          )
        : ['chrome-linux64/chrome', 'chrome-linux/chrome'].map((dir) => path.join(cache, build, dir));
    const found = candidates.find((candidate) => existsSync(candidate));
    if (found) return found;
  }
  return null;
}

export interface Browser {
  home: string;
  process: ChildProcess;
  /**
   * Evaluates an expression in the page whose address contains urlPart, over a DevTools connection
   * of the test's own: an oracle that does not go through the extension.
   */
  evaluate<T = unknown>(urlPart: string, expression: string): Promise<T>;
  /** Opens a tab at the address, over the same DevTools connection, and waits for its page to load. */
  open(url: string): Promise<void>;
  stop(): Promise<void>;
}

async function devtoolsPort(profile: string, child: ChildProcess): Promise<number> {
  const file = path.join(profile, 'DevToolsActivePort');
  for (let waited = 0; waited < 20_000; waited += 100) {
    if (child.exitCode !== null) throw new Error(`Chrome exited with code ${child.exitCode}.`);
    if (existsSync(file)) {
      const port = Number(readFileSync(file, 'utf8').split('\n')[0]);
      if (port) return port;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Chrome did not open its DevTools port.');
}

async function evaluateOver(port: number, urlPart: string, expression: string): Promise<unknown> {
  const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {
    type: string;
    url: string;
    webSocketDebuggerUrl: string;
  }[];
  const page = targets.find((target) => target.type === 'page' && target.url.includes(urlPart));
  if (!page) throw new Error(`No page at ${urlPart}.`);
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  try {
    type Reply = {
      id?: number;
      result?: { result: { value?: unknown }; exceptionDetails?: { text: string; exception?: { description?: string } } };
    };
    const reply = await new Promise<Reply>((resolve) => {
      socket.onmessage = (event) => {
        const message = JSON.parse(String(event.data)) as Reply;
        if (message.id === 1) resolve(message);
      };
      socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    });
    const thrown = reply.result?.exceptionDetails;
    if (thrown) throw new Error(`${page.url}: ${thrown.exception?.description ?? thrown.text}`);
    return reply.result?.result.value;
  } finally {
    socket.close();
  }
}

export async function startBrowser(chrome: string): Promise<Browser> {
  if (!existsSync(BUNDLE)) throw new Error('Build first: npm run build.');
  const root = mkdtempSync(path.join(tmpdir(), 'ab-e2e-'));
  const home = path.join(root, 'bridge');
  const profile = path.join(root, 'profile');
  mkdirSync(profile, { recursive: true });
  // With --user-data-dir, Chrome looks for host files in the profile's own NativeMessagingHosts folder.
  execFileSync(process.execPath, [BUNDLE, 'install', '--manifest-dir', path.join(profile, 'NativeMessagingHosts')], {
    env: { ...process.env, AGENT_BRIDGE_HOME: home },
    stdio: 'pipe'
  });
  const extension = path.join(home, 'extension');
  const args = [
    `--user-data-dir=${profile}`,
    `--load-extension=${extension}`,
    `--disable-extensions-except=${extension}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-search-engine-choice-screen',
    '--window-size=1280,900',
    '--remote-debugging-port=0',
    ...(process.env.AGENT_BRIDGE_E2E_HEADFUL ? [] : ['--headless=new']),
    'about:blank'
  ];
  const child = spawn(chrome, args, { stdio: 'ignore' });
  const port = await devtoolsPort(profile, child);
  return {
    home,
    process: child,
    evaluate: <T>(urlPart: string, expression: string) => evaluateOver(port, urlPart, expression) as Promise<T>,
    async open(url: string) {
      const response = await fetch(`http://127.0.0.1:${port}/json/new?${url}`, { method: 'PUT' });
      if (!response.ok) throw new Error(`Chrome would not open ${url}: ${response.status}`);
      // The tab lists the address at once, while its document is still the empty one it opened with.
      const loaded = `location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`;
      for (const deadline = Date.now() + 15_000; (await evaluateOver(port, url, loaded).catch(() => false)) !== true;) {
        if (Date.now() > deadline) throw new Error(`${url} did not load.`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },
    async stop() {
      if (child.exitCode === null) {
        const exited = new Promise((resolve) => child.once('exit', resolve));
        child.kill('SIGTERM');
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
        if (child.exitCode === null) child.kill('SIGKILL');
      }
      rmSync(root, { recursive: true, force: true });
    }
  };
}

export interface Answer {
  text: string;
  isError: boolean;
  images: { data: string; mimeType: string }[];
}

export class Agent {
  readonly client: Client;

  private constructor(client: Client) {
    this.client = client;
  }

  static async start(home: string, name = 'e2e-agent'): Promise<Agent> {
    const client = new Client({ name, version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [BUNDLE, 'mcp'],
        env: { ...getDefaultEnvironment(), AGENT_BRIDGE_HOME: home },
        stderr: 'ignore'
      })
    );
    return new Agent(client);
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<Answer> {
    const result = await this.client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
    const content = result.content as { type: string; text?: string; data?: string; mimeType?: string }[];
    return {
      text: content
        .filter((block) => block.type === 'text')
        .map((block) => block.text ?? '')
        .join('\n'),
      isError: result.isError === true,
      images: content.filter((block) => block.type === 'image').map((block) => ({ data: block.data ?? '', mimeType: block.mimeType ?? '' }))
    };
  }

  /** Calls the tool and wants it to succeed. */
  async ok(name: string, args: Record<string, unknown> = {}): Promise<Answer> {
    const answer = await this.call(name, args);
    if (answer.isError) throw new Error(`${name} failed: ${answer.text}`);
    return answer;
  }

  /** Waits until the browser has connected to the bridge. */
  async waitForBrowser(timeoutMs = 45_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let last = '';
    while (Date.now() < deadline) {
      const answer = await this.call('tabs_context');
      if (!answer.isError) return;
      last = answer.text;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`The browser did not connect: ${last}`);
  }

  close(): Promise<void> {
    return this.client.close();
  }
}

/** The tab IDs listed in a tabs_context answer. */
export const tabIds = (text: string): number[] => [...text.matchAll(/- tab (\d+):/g)].map((match) => Number(match[1]));

export interface Site {
  url(page: string): string;
  close(): Promise<void>;
}

/** Serves the fixture pages, and a small API for them to call. */
export async function serveSite(): Promise<Site> {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    if (pathname === '/api/ping') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"pong":true}');
      return;
    }
    const file = path.join(FIXTURES, path.normalize(pathname).replace(/^[/\\]+/, ''));
    if (!file.startsWith(FIXTURES + path.sep) || !existsSync(file)) {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not found');
      return;
    }
    response.writeHead(200, { 'content-type': file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/plain' });
    response.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: (page) => `http://127.0.0.1:${port}/${page}`,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  };
}
