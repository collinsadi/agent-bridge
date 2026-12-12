// What the popup shows, and what it can ask the service worker to do. The popup keeps a port open to
// the worker while it is showing; the worker sends the whole state again whenever any of it changes.

import type { LinkStatus } from './link.ts';

export const POPUP_PORT = 'popup';

export interface SessionView {
  id: string;
  label: string;
  tabs: number;
  stopped: boolean;
}

export interface PopupState {
  version: string;
  paused: boolean;
  link: LinkStatus;
  sessions: SessionView[];
}

export type PopupCommand =
  | { do: 'pause' }
  | { do: 'resume' }
  | { do: 'reconnect' }
  /** stop refuses the session's calls and lets go of its tabs; allow undoes it; show brings its tab forward. */
  | { do: 'stop' | 'allow' | 'show'; sessionId: string };

export function isPopupCommand(value: unknown): value is PopupCommand {
  if (typeof value !== 'object' || value === null) return false;
  const command = value as { do?: unknown; sessionId?: unknown };
  if (command.do === 'pause' || command.do === 'resume' || command.do === 'reconnect') return true;
  return (command.do === 'stop' || command.do === 'allow' || command.do === 'show') && typeof command.sessionId === 'string';
}
