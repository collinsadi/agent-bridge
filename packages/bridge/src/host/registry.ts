// Each running host announces itself with two files in the run folder:
//   <pid>.sock  the socket MCP servers connect to
//   <pid>.json  who it is: which browser, which extension version, since when
// A record whose process is gone is stale and is removed by whoever finds it.

import { readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseHostRecord, type HostRecord } from '@agent-bridge/protocol';
import { ensurePrivateDir, type Paths } from '../paths.ts';

/** The longest socket path the platforms allow, less one for the terminating zero (macOS has the smallest). */
export const MAX_SOCKET_PATH = 103;

export const socketPathFor = (paths: Paths, pid: number): string => path.join(paths.run, `${pid}.sock`);
export const recordPathFor = (paths: Paths, pid: number): string => path.join(paths.run, `${pid}.json`);

export function writeRecord(paths: Paths, record: HostRecord): void {
  ensurePrivateDir(paths.run);
  const file = recordPathFor(paths, record.pid);
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
}

const removeQuietly = (file: string) => {
  try {
    unlinkSync(file);
  } catch {
    // Already gone.
  }
};

export function removeRecord(paths: Paths, pid: number): void {
  removeQuietly(recordPathFor(paths, pid));
  removeQuietly(socketPathFor(paths, pid));
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Running hosts, newest first. Stale records are removed on the way. */
export function listHosts(paths: Paths): HostRecord[] {
  let names: string[];
  try {
    names = readdirSync(paths.run);
  } catch {
    return [];
  }
  const hosts: HostRecord[] = [];
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue;
    const pid = Number(name.slice(0, -'.json'.length));
    let record: HostRecord | null;
    try {
      record = parseHostRecord(JSON.parse(readFileSync(path.join(paths.run, name), 'utf8')));
    } catch {
      record = null;
    }
    if (!record || record.pid !== pid || !isAlive(pid)) {
      removeRecord(paths, pid);
      continue;
    }
    hosts.push(record);
  }
  return hosts.sort((a, b) => b.startedAt - a.startedAt);
}
