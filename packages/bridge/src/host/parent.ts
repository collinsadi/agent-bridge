// The browser starts the host as its own child, so the parent process says which browser
// this is. The extension cannot tell: Dia, Arc and Chrome report much the same user agent.

import { execFileSync } from 'node:child_process';

const KNOWN_BINARIES: Record<string, string> = {
  chrome: 'Chrome',
  'google-chrome': 'Chrome',
  chromium: 'Chromium',
  'chromium-browser': 'Chromium',
  brave: 'Brave',
  'brave-browser': 'Brave',
  msedge: 'Edge',
  'microsoft-edge': 'Edge',
  vivaldi: 'Vivaldi',
  'vivaldi-bin': 'Vivaldi',
  opera: 'Opera'
};

/** Names a browser from the path of its executable. */
export function browserNameFromPath(executable: string): string | null {
  const app = /([^/]+)\.app\/Contents\/MacOS\//.exec(executable);
  if (app?.[1]) return app[1];
  const base = executable
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.exe$/i, '')
    .toLowerCase();
  if (!base) return null;
  return KNOWN_BINARIES[base] ?? null;
}

/** The parent process's executable, or null where that cannot be read. */
export function parentExecutable(ppid = process.ppid): string | null {
  if (process.platform === 'win32') return null;
  try {
    return execFileSync('ps', ['-o', 'comm=', '-p', String(ppid)], { encoding: 'utf8', timeout: 2000 }).trim() || null;
  } catch {
    return null;
  }
}

export function detectBrowserName(ppid = process.ppid): string {
  const executable = parentExecutable(ppid);
  return (executable && browserNameFromPath(executable)) || 'Browser';
}
