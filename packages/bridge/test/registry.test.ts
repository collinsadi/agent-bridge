import { existsSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION, type HostRecord } from '@agent-bridge/protocol';
import { browserNameFromPath } from '../src/host/parent.ts';
import { isAlive, listHosts, recordPathFor, removeRecord, socketPathFor, writeRecord } from '../src/host/registry.ts';
import { ensurePrivateDir } from '../src/paths.ts';
import { temporaryHome } from './helpers.ts';

const homes: (() => void)[] = [];
afterEach(() => {
  for (const remove of homes.splice(0)) remove();
});

const record = (pid: number, startedAt: number, socket: string): HostRecord => ({
  protocol: PROTOCOL_VERSION,
  pid,
  socket,
  hostVersion: '0.1.0',
  browser: { name: 'Dia', userAgent: 'UA', brands: [], extensionVersion: '0.1.0' },
  startedAt
});

describe('the run folder', () => {
  it('lists running hosts newest first and removes the records of hosts that are gone', () => {
    const { paths, remove } = temporaryHome();
    homes.push(remove);
    writeRecord(paths, record(process.pid, 1, socketPathFor(paths, process.pid)));
    writeRecord(paths, record(process.ppid, 2, socketPathFor(paths, process.ppid)));
    const gone = 2 ** 22 + 12345;
    writeRecord(paths, record(gone, 3, socketPathFor(paths, gone)));
    writeFileSync(recordPathFor(paths, 7), 'not json');

    expect(listHosts(paths).map((host) => host.pid)).toEqual([process.ppid, process.pid]);
    expect(existsSync(recordPathFor(paths, gone))).toBe(false);
    expect(existsSync(recordPathFor(paths, 7))).toBe(false);
  });

  it('is private to this user', () => {
    const { paths, remove } = temporaryHome();
    homes.push(remove);
    ensurePrivateDir(paths.run);
    writeRecord(paths, record(process.pid, 1, socketPathFor(paths, process.pid)));
    removeRecord(paths, process.pid);
    expect(listHosts(paths)).toEqual([]);
  });

  it('knows a live process from a dead one', () => {
    expect(isAlive(process.pid)).toBe(true);
    expect(isAlive(2 ** 22 + 54321)).toBe(false);
  });
});

describe('naming the browser from its executable', () => {
  it('reads the application on macOS', () => {
    expect(browserNameFromPath('/Applications/Dia.app/Contents/MacOS/Dia')).toBe('Dia');
    expect(browserNameFromPath('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')).toBe('Google Chrome');
    expect(browserNameFromPath('/Applications/Arc.app/Contents/MacOS/Arc')).toBe('Arc');
  });

  it('knows the usual executables on Linux and Windows', () => {
    expect(browserNameFromPath('/opt/google/chrome/chrome')).toBe('Chrome');
    expect(browserNameFromPath('/usr/lib/brave-browser/brave')).toBe('Brave');
    expect(browserNameFromPath('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')).toBe('Edge');
    expect(browserNameFromPath('/usr/bin/zsh')).toBeNull();
  });
});
