import { chmodSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/** Where the bridge keeps its files. Everything lives under one folder, `~/.agent-bridge` unless AGENT_BRIDGE_HOME says otherwise. */
export interface Paths {
  home: string;
  /** One socket and one record per running host. */
  run: string;
  logs: string;
  /** The installed copy of the bridge program, which the browser starts as the host. */
  lib: string;
  /** The small script named in each browser's host manifest. */
  bin: string;
  /** The installed copy of the extension, for "Load unpacked". */
  extension: string;
}

export function resolvePaths(env: NodeJS.ProcessEnv = process.env): Paths {
  const home = env.AGENT_BRIDGE_HOME ? path.resolve(env.AGENT_BRIDGE_HOME) : path.join(homedir(), '.agent-bridge');
  return {
    home,
    run: path.join(home, 'run'),
    logs: path.join(home, 'logs'),
    lib: path.join(home, 'lib'),
    bin: path.join(home, 'bin'),
    extension: path.join(home, 'extension')
  };
}

/** Creates a folder that only this user can enter. */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}
