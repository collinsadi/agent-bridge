import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTENSION_ID, NATIVE_HOST_NAME } from '@agent-bridge/protocol';
import type { Environment } from '../src/install/browsers.ts';
import { chooseTargets, install, MANIFEST_FILE, uninstall, type InstallOptions } from '../src/install/install.ts';
import { resolvePaths } from '../src/paths.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A made-up computer: a person's home with some browsers in it, and a bridge home. */
function computer(bridgeHomeName = 'bridge') {
  const root = mkdtempSync(path.join(tmpdir(), 'ab-install-'));
  roots.push(root);
  const env: Environment = { home: path.join(root, 'person'), platform: 'darwin', appDirs: [path.join(root, 'Applications')] };
  const paths = resolvePaths({ AGENT_BRIDGE_HOME: path.join(root, bridgeHomeName) });
  const support = (...parts: string[]) => path.join(env.home, 'Library', 'Application Support', ...parts);
  // The program to install: it says how it was started.
  const runtimeSource = path.join(root, 'agent-bridge.mjs');
  writeFileSync(runtimeSource, 'console.log(JSON.stringify({ args: process.argv.slice(2), home: process.env.AGENT_BRIDGE_HOME }));\n');
  const options = (extra: Partial<InstallOptions> = {}): InstallOptions => ({
    paths,
    env,
    browsers: [],
    nodePath: process.execPath,
    runtimeSource,
    ...extra
  });
  return { root, env, paths, support, options };
}

describe('choosing browsers', () => {
  it('finds the browsers installed on macOS by their application, not by data left behind', () => {
    const { root, env, support } = computer();
    mkdirSync(path.join(root, 'Applications', 'Dia.app'), { recursive: true });
    mkdirSync(path.join(root, 'Applications', 'Google Chrome.app'), { recursive: true });
    mkdirSync(support('Microsoft Edge'), { recursive: true });
    expect(chooseTargets({ browsers: [], env })).toEqual([
      { name: 'Dia', dir: support('Dia', 'User Data', 'NativeMessagingHosts') },
      { name: 'Google Chrome', dir: support('Google', 'Chrome', 'NativeMessagingHosts') }
    ]);
  });

  it('finds the browsers on Linux by their data folder', () => {
    const { env } = computer();
    mkdirSync(path.join(env.home, '.config', 'chromium'), { recursive: true });
    expect(chooseTargets({ browsers: [], env: { ...env, platform: 'linux' } })).toEqual([
      { name: 'Chromium', dir: path.join(env.home, '.config', 'chromium', 'NativeMessagingHosts') }
    ]);
  });

  it('takes browsers by ID or name, and refuses one it does not know', () => {
    const { env, support } = computer();
    expect(chooseTargets({ browsers: ['brave', 'Dia'], env }).map((target) => target.dir)).toEqual([
      support('BraveSoftware', 'Brave-Browser', 'NativeMessagingHosts'),
      support('Dia', 'User Data', 'NativeMessagingHosts')
    ]);
    expect(() => chooseTargets({ browsers: ['netscape'], env })).toThrow(/Unknown browser "netscape"/);
  });

  it('touches no browser at all when only folders are named', () => {
    const { root, env } = computer();
    mkdirSync(path.join(root, 'Applications', 'Dia.app'), { recursive: true });
    const dir = path.join(root, 'profile', 'NativeMessagingHosts');
    expect(chooseTargets({ browsers: [], manifestDirs: [dir], env })).toEqual([{ name: dir, dir }]);
  });

  it('knows the Linux folders', () => {
    const { env } = computer();
    const linux = { ...env, platform: 'linux' as const };
    expect(chooseTargets({ browsers: ['chromium'], env: linux })[0]?.dir).toBe(
      path.join(env.home, '.config', 'chromium', 'NativeMessagingHosts')
    );
    expect(() => chooseTargets({ browsers: ['dia'], env: linux })).toThrow(/no known host folder/);
  });
});

describe('installing', () => {
  it('writes the program, its scripts, and host files that allow only the extension', () => {
    const { paths, support, options } = computer();
    const report = install(options({ browsers: ['dia'] }));

    const file = path.join(support('Dia', 'User Data', 'NativeMessagingHosts'), MANIFEST_FILE);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      name: NATIVE_HOST_NAME,
      description: expect.any(String),
      path: report.hostScript,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${EXTENSION_ID}/`]
    });
    expect(report.runtime).toBe(path.join(paths.lib, 'agent-bridge.mjs'));
    expect(statSync(report.hostScript).mode & 0o777).toBe(0o755);
    expect(statSync(paths.lib).mode & 0o777).toBe(0o700);
    expect(report.extension).toBeNull();
  });

  it('starts the host from scripts that survive spaces and quotes in the path', () => {
    const { paths, options } = computer("it's a bridge");
    const report = install(options({ browsers: ['dia'] }));
    const run = (file: string, args: string[]) => JSON.parse(execFileSync(file, args, { encoding: 'utf8', env: {} })) as unknown;
    expect(run(report.hostScript, [`chrome-extension://${EXTENSION_ID}/`])).toEqual({
      args: ['host', `chrome-extension://${EXTENSION_ID}/`],
      home: paths.home
    });
    expect(run(report.cli, ['mcp'])).toEqual({ args: ['mcp'], home: paths.home });
  });

  it('copies the extension for Load unpacked, replacing an older copy', () => {
    const { root, paths, options } = computer();
    const built = path.join(root, 'extension-build');
    mkdirSync(built);
    writeFileSync(path.join(built, 'manifest.json'), '{"manifest_version":3}');
    mkdirSync(paths.extension, { recursive: true });
    writeFileSync(path.join(paths.extension, 'old.js'), '');

    const report = install(options({ browsers: ['dia'], extensionSource: built }));
    expect(report.extension).toBe(paths.extension);
    expect(existsSync(path.join(paths.extension, 'manifest.json'))).toBe(true);
    expect(existsSync(path.join(paths.extension, 'old.js'))).toBe(false);
  });

  it('allows other extension IDs when asked, for a copy loaded from elsewhere', () => {
    const { root, options } = computer();
    const dir = path.join(root, 'hosts');
    install(options({ manifestDirs: [dir], extensionIds: ['abcdefghijklmnopabcdefghijklmnop'] }));
    expect(JSON.parse(readFileSync(path.join(dir, MANIFEST_FILE), 'utf8')).allowed_origins).toEqual([
      'chrome-extension://abcdefghijklmnopabcdefghijklmnop/'
    ]);
  });

  it('says so when there is no browser to install for', () => {
    const { options } = computer();
    expect(() => install(options())).toThrow(/No supported browser/);
  });
});

describe('uninstalling', () => {
  it('removes what install put in place and nothing else', () => {
    const { root, paths, support, options } = computer();
    const extra = path.join(root, 'hosts');
    install(options({ browsers: ['dia', 'chrome'], manifestDirs: [extra] }));
    const diaHosts = support('Dia', 'User Data', 'NativeMessagingHosts');
    writeFileSync(path.join(diaHosts, 'someone.else.json'), '{}');
    mkdirSync(paths.logs, { recursive: true });

    const { removed } = uninstall({ paths, env: options().env, manifestDirs: [extra] });
    expect(removed).toContain(path.join(diaHosts, MANIFEST_FILE));
    expect(removed).toContain(path.join(extra, MANIFEST_FILE));
    expect(existsSync(path.join(diaHosts, MANIFEST_FILE))).toBe(false);
    expect(existsSync(path.join(diaHosts, 'someone.else.json'))).toBe(true);
    expect(existsSync(paths.lib)).toBe(false);
    expect(existsSync(paths.bin)).toBe(false);
    expect(existsSync(paths.logs)).toBe(true);
  });
});
