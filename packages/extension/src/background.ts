// The service worker: connects to the bridge program, keeps the sessions it announces, and carries
// out their tool calls.

import { errorResult, PROTOCOL_VERSION, type ExtensionHello, type HostToExtension, type ToolResult } from '@agent-bridge/protocol';
import { Cdp } from './cdp.ts';
import { Link } from './link.ts';
import { Pages } from './pages.ts';
import { Sessions } from './sessions.ts';
import type { Args, Facts } from './tools/context.ts';
import { runTool } from './tools/index.ts';

type UserAgentData = { brands?: { brand: string; version: string }[] };

const facts: Facts = { browserName: 'this browser', brands: [], os: 'unknown' };
let paused = false;

function brands(): string[] {
  const data = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData;
  return (data?.brands ?? []).filter(({ brand }) => !/not.?a.?brand/i.test(brand)).map(({ brand, version }) => `${brand} ${version}`);
}

function hello(): ExtensionHello {
  return {
    type: 'hello',
    protocol: PROTOCOL_VERSION,
    extensionVersion: chrome.runtime.getManifest().version,
    userAgent: navigator.userAgent,
    brands: facts.brands,
    paused
  };
}

const sessions = new Sessions(() => undefined);

const pages = new Pages();

const cdp: Cdp = new Cdp({
  onAttach: (tabId) => pages.attached(cdp, tabId),
  onDetach: (tabId, reason) => {
    pages.forget(tabId);
    // The person cancelled debugging from the browser's bar: no session may carry on.
    if (reason === 'canceled_by_user') for (const session of sessions.list()) session.stopped = true;
  }
});

/** Lets go of the tabs of a session that has ended. */
async function release(sessionId: string): Promise<void> {
  const session = sessions.close(sessionId);
  if (session) await Promise.all([...session.tabIds].map((tabId) => cdp.detach(tabId)));
}

const link = new Link({
  hello,
  onWelcome: (welcome) => {
    facts.browserName = welcome.browserName;
  },
  onMessage: (message) => void handle(message),
  onDown: () => {
    for (const session of sessions.list()) sessions.close(session.id);
    void cdp.detachAll();
  },
  onStatus: () => undefined
});

const PAUSED = 'The person has paused agents in this browser. Stop, and wait for them to resume, or ask them.';
const STOPPED = 'The person stopped this session in the browser. Do not use the browser again unless they ask.';

async function call(sessionId: string, tool: string, args: Args): Promise<ToolResult> {
  const session = await sessions.get(sessionId);
  if (!session) return errorResult('The extension does not know this session. Try again.');
  const halted = () => (paused ? PAUSED : session.stopped ? STOPPED : null);
  const reason = halted();
  if (reason) return errorResult(reason);
  return runTool({ session, sessions, cdp, pages, facts, halted }, tool, args);
}

async function handle(message: HostToExtension): Promise<void> {
  switch (message.type) {
    case 'session.open':
      await sessions.open(message.session);
      break;
    case 'session.close':
      await release(message.sessionId);
      break;
    case 'call': {
      const result = await call(message.sessionId, message.tool, message.args);
      link.send({ type: 'result', id: message.id, result });
      break;
    }
    case 'welcome':
      break;
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  pages.forget(tabId);
  void sessions.forgetTab(tabId);
});
chrome.tabs.onUpdated.addListener((_tabId, change, tab) => {
  if (change.groupId !== undefined) void sessions.regroup(tab);
});
// The worker may be stopped while the program is not installed; this wakes it to try again.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'reconnect' && !link.connected) link.connect();
});

async function start(): Promise<void> {
  facts.brands = brands();
  paused = (await chrome.storage.local.get('paused')).paused === true;
  facts.os = (await chrome.runtime.getPlatformInfo()).os;
  await chrome.alarms.create('reconnect', { periodInMinutes: 0.5 });
  link.connect();
}

void start();
