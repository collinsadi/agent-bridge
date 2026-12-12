// Each agent session works in tabs of its own, kept together in a tab group named after the agent.
// A tab the person drags into a session's group becomes that session's; one dragged out stops being.
// Ownership is remembered for the browser's lifetime, so an agent whose connection drops, or that
// outlives a reload of the extension, finds its tabs again.

import type { ClientInfo, SessionInfo } from '@agent-bridge/protocol';

const COLORS = ['blue', 'purple', 'cyan', 'green', 'orange', 'pink', 'yellow', 'red', 'grey'] as const;
type GroupColor = (typeof COLORS)[number];

const OWNERS = 'owners';
const ownerKey = (client: ClientInfo): string => `${client.name}#${client.pid}`;

export interface Session {
  id: string;
  client: ClientInfo;
  openedAt: number;
  /** The client's name, numbered when another session already has it. */
  label: string;
  color: GroupColor;
  tabIds: Set<number>;
  groupId: number | null;
  /** Stopped by the person: its calls are refused until the agent goes. */
  stopped: boolean;
}

export class Sessions {
  readonly #sessions = new Map<string, Session>();
  readonly #opening = new Map<string, Promise<Session>>();
  readonly #changed: () => void;
  #nextColor = 0;

  constructor(changed: () => void) {
    this.#changed = changed;
  }

  list(): Session[] {
    return [...this.#sessions.values()];
  }

  /** The session, once it has opened. Calls can arrive while it is still opening. */
  async get(id: string): Promise<Session | undefined> {
    return this.#sessions.get(id) ?? (await this.#opening.get(id));
  }

  ownerOf(tabId: number): Session | undefined {
    return this.list().find((session) => session.tabIds.has(tabId));
  }

  open(info: SessionInfo): Promise<Session> {
    const opening = this.#open(info).finally(() => this.#opening.delete(info.id));
    this.#opening.set(info.id, opening);
    return opening;
  }

  async #open(info: SessionInfo): Promise<Session> {
    const labels = new Set(this.list().map((session) => session.label));
    let label = info.client.name;
    for (let n = 2; labels.has(label); n += 1) label = `${info.client.name} ${n}`;
    const session: Session = {
      id: info.id,
      client: info.client,
      openedAt: info.openedAt,
      label,
      color: COLORS[this.#nextColor++ % COLORS.length] ?? 'grey',
      tabIds: new Set(),
      groupId: null,
      stopped: false
    };
    this.#sessions.set(session.id, session);

    const owners = await this.#owners();
    for (const tabId of owners[ownerKey(info.client)] ?? []) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab && !this.ownerOf(tabId)) await this.adopt(session, tab);
    }
    this.#changed();
    return session;
  }

  close(id: string): Session | undefined {
    const session = this.#sessions.get(id);
    this.#sessions.delete(id);
    if (session) this.#changed();
    return session;
  }

  /** Whether the session may use the tab: it opened it, or the tab is in its group. */
  owns(session: Session, tab: chrome.tabs.Tab): boolean {
    if (tab.id === undefined) return false;
    if (session.tabIds.has(tab.id)) return true;
    if (session.groupId !== null && tab.groupId === session.groupId) {
      session.tabIds.add(tab.id);
      return true;
    }
    return false;
  }

  /** Makes the tab the session's, and puts it in the session's group. */
  async adopt(session: Session, tab: chrome.tabs.Tab): Promise<void> {
    if (tab.id === undefined) return;
    for (const other of this.list()) if (other !== session) other.tabIds.delete(tab.id);
    session.tabIds.add(tab.id);
    await this.#group(session, tab);
    await this.#remember();
    this.#changed();
  }

  async forgetTab(tabId: number): Promise<void> {
    let changed = false;
    for (const session of this.list()) changed = session.tabIds.delete(tabId) || changed;
    const owners = await this.#owners();
    for (const key of Object.keys(owners)) owners[key] = (owners[key] ?? []).filter((id) => id !== tabId);
    await chrome.storage.session.set({ [OWNERS]: owners });
    if (changed) this.#changed();
  }

  /** Follows the person moving a tab into or out of a session's group. */
  async regroup(tab: chrome.tabs.Tab): Promise<void> {
    if (tab.id === undefined) return;
    const owner = this.ownerOf(tab.id);
    const group = this.list().find((session) => session.groupId !== null && session.groupId === tab.groupId);
    if (owner === group) return;
    if (owner && owner.groupId !== null) owner.tabIds.delete(tab.id);
    if (group) group.tabIds.add(tab.id);
    await this.#remember();
    this.#changed();
  }

  async #group(session: Session, tab: chrome.tabs.Tab): Promise<void> {
    if (tab.id === undefined) return;
    // Some browsers built on Chromium have no tab groups, or none in every window. The session then
    // keeps its tabs by ID alone.
    try {
      if (session.groupId !== null && tab.groupId === session.groupId) return;
      const live =
        session.groupId !== null &&
        (await chrome.tabGroups.get(session.groupId).then(
          () => true,
          () => false
        ));
      if (live && session.groupId !== null) {
        await chrome.tabs.group({ groupId: session.groupId, tabIds: [tab.id] });
        return;
      }
      const groupId = await chrome.tabs.group({ tabIds: [tab.id], createProperties: { windowId: tab.windowId } });
      session.groupId = groupId;
      await chrome.tabGroups.update(groupId, { title: session.label, color: session.color });
    } catch {
      // The tab stays the session's without a group.
    }
  }

  async #owners(): Promise<Record<string, number[]>> {
    const stored = (await chrome.storage.session.get(OWNERS))[OWNERS] as Record<string, number[]> | undefined;
    return stored ?? {};
  }

  async #remember(): Promise<void> {
    const owners = await this.#owners();
    for (const session of this.list()) owners[ownerKey(session.client)] = [...session.tabIds];
    await chrome.storage.session.set({ [OWNERS]: owners });
  }
}
