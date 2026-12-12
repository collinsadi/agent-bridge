// The service worker: connects to the bridge program, keeps the sessions it announces, carries out
// their tool calls, and answers the popup, where the person can pause agents or stop a session.

import { errorResult, PROTOCOL_VERSION, type ExtensionHello, type HostToExtension, type ToolResult } from '@agent-bridge/protocol';
import { Cdp } from './cdp.ts';
import { Link } from './link.ts';
import { Pages } from './pages.ts';
import { Sessions } from './sessions.ts';
import type { Args, Facts } from './tools/context.ts';
import { runTool } from './tools/index.ts';
import { isPopupCommand, POPUP_PORT, type PopupCommand, type PopupState } from './ui.ts';

type UserAgentData = { brands?: { brand: string; version: string }[] };

const INK = '#1A1A17';
const ACCENT = '#C23A08';

const facts: Facts = { browserName: 'this browser', brands: [], os: 'unknown' };
let paused = false;
const popups = new Set<chrome.runtime.Port>();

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

const sessions = new Sessions(() => changed());

const pages = new Pages();

const cdp: Cdp = new Cdp({
  onAttach: (tabId) => pages.attached(cdp, tabId),
  onDetach: (tabId, reason) => {
    pages.forget(tabId);
    // The person cancelled debugging from the browser's bar: that is the same as pausing agents.
    if (reason === 'canceled_by_user') void setPaused(true);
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
  onStatus: () => changed()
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

// The popup, and the toolbar button's badge.

function state(): PopupState {
  return {
    version: chrome.runtime.getManifest().version,
    paused,
    link: link.status,
    sessions: sessions
      .list()
      .map((session) => ({ id: session.id, label: session.label, tabs: session.tabIds.size, stopped: session.stopped }))
  };
}

/** Something the popup shows has changed: tell any open popup, and update the badge. */
function changed(): void {
  const now = state();
  for (const port of popups) port.postMessage(now);
  void badge(now);
}

async function badge({ paused: off, link: status, sessions: list }: PopupState): Promise<void> {
  const working = list.filter((session) => !session.stopped).length;
  const [text, color, title] = off
    ? ['OFF', ACCENT, 'Agent Bridge: agents are paused']
    : status.state === 'not-installed' || status.state === 'refused'
      ? ['!', ACCENT, 'Agent Bridge: needs the agent-bridge program']
      : working && status.state === 'connected'
        ? [String(working), INK, `Agent Bridge: ${working} agent${working === 1 ? '' : 's'} connected`]
        : ['', INK, 'Agent Bridge'];
  await Promise.all([
    chrome.action.setBadgeText({ text }),
    chrome.action.setBadgeBackgroundColor({ color }),
    chrome.action.setBadgeTextColor({ color: '#F7F6F3' }),
    chrome.action.setTitle({ title })
  ]).catch(() => undefined);
}

async function setPaused(value: boolean): Promise<void> {
  if (paused === value) return;
  paused = value;
  changed();
  link.send({ type: 'notice', notice: { kind: value ? 'paused' : 'resumed' } });
  // Paused agents hold on to nothing: the browser's debugging bar goes away with them.
  if (value) await cdp.detachAll();
  await chrome.storage.local.set({ paused: value });
}

async function command(order: PopupCommand): Promise<void> {
  switch (order.do) {
    case 'pause':
      return setPaused(true);
    case 'resume':
      return setPaused(false);
    case 'reconnect':
      link.reconnect();
      return;
  }
  const session = sessions.list().find((candidate) => candidate.id === order.sessionId);
  if (!session) return;
  if (order.do === 'show') {
    const tabId = [...session.tabIds].at(-1);
    const tab = tabId === undefined ? null : await chrome.tabs.update(tabId, { active: true }).catch(() => null);
    if (tab) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
    return;
  }
  session.stopped = order.do === 'stop';
  changed();
  if (session.stopped) await Promise.all([...session.tabIds].map((tabId) => cdp.detach(tabId)));
}

chrome.runtime.onConnect.addListener((port) => {
  // Only the extension's own pages can connect here; the popup is the only one that does.
  if (port.name !== POPUP_PORT || port.sender?.id !== chrome.runtime.id) return;
  popups.add(port);
  port.onDisconnect.addListener(() => popups.delete(port));
  port.onMessage.addListener((message: unknown) => {
    if (isPopupCommand(message)) void command(message);
  });
  port.postMessage(state());
});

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
  changed();
  link.connect();
}

void start();
