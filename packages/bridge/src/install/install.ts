// `agent-bridge install` puts three things in place:
//   1. a copy of this program in ~/.agent-bridge/lib, so the browser does not depend on where it was run from;
//   2. two small scripts in ~/.agent-bridge/bin: one the browser starts as the host, one for agents and people;
//   3. a host manifest in each browser's NativeMessagingHosts folder, allowing only the extension.
// It also copies the extension to ~/.agent-bridge/extension, for "Load unpacked".

import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { EXTENSION_ID, NATIVE_HOST_NAME } from '@agent-bridge/protocol';
import { ensurePrivateDir, type Paths } from '../paths.ts';
import { BROWSERS, findBrowser, isInstalled, manifestDir, type Browser, type Environment } from './browsers.ts';

export const MANIFEST_FILE = `${NATIVE_HOST_NAME}.json`;
export const RUNTIME_FILE = 'agent-bridge.mjs';
/** Named by the host manifests. A manifest cannot pass arguments, so this one adds `host`. */
export const HOST_SCRIPT = 'agent-bridge-host';
/** The command for MCP clients and for people: `agent-bridge mcp`, `agent-bridge doctor`. */
export const CLI_SCRIPT = 'agent-bridge';

export interface HostManifest {
  name: string;
  description: string;
  path: string;
  type: 'stdio';
  allowed_origins: string[];
}

export interface Target {
  name: string;
  dir: string;
}

export interface InstallOptions {
  paths: Paths;
  env: Environment;
  /** Browsers to install for, by ID or name. With neither these nor manifestDirs, every browser that seems installed. */
  browsers: string[];
  /** Extra manifest folders, for browsers this program does not know. */
  manifestDirs?: string[];
  extensionIds?: string[];
  /** The node that runs the host. */
  nodePath: string;
  /** This program, as built. */
  runtimeSource: string;
  /** The built extension, if it is beside this program. */
  extensionSource?: string;
}

export interface InstallReport {
  runtime: string;
  hostScript: string;
  cli: string;
  /** The extension to load, or null where no built extension was at hand. */
  extension: string | null;
  manifests: Target[];
}

/** Quotes a string for sh, so paths with spaces or quotes in them survive. */
export const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/** Quotes a string for sh only where it needs quoting, so commands stay readable. */
export const forShell = (value: string): string => (/^[\w@%+=:,./-]+$/.test(value) ? value : shellQuote(value));

/** This program as a shell runs it: the installed command by its full path, since its folder is seldom on PATH. */
export function cliCommand(paths: Paths): string {
  const cli = path.join(paths.bin, CLI_SCRIPT);
  return existsSync(cli) ? forShell(cli) : CLI_SCRIPT;
}

export function hostManifest(hostScript: string, extensionIds: string[]): HostManifest {
  return {
    name: NATIVE_HOST_NAME,
    description: 'Agent Bridge: lets coding agents use this browser through the Agent Bridge extension.',
    path: hostScript,
    type: 'stdio',
    allowed_origins: extensionIds.map((id) => `chrome-extension://${id}/`)
  };
}

/** A script that runs this program with a fixed node and home, so it works whatever PATH the caller has. */
export function launcher(nodePath: string, runtime: string, home: string, command: 'host' | null): string {
  return [
    '#!/bin/sh',
    command === 'host'
      ? '# Started by the browser when the Agent Bridge extension connects. Written by `agent-bridge install`.'
      : '# Agent Bridge. Written by `agent-bridge install`.',
    `export AGENT_BRIDGE_HOME=${shellQuote(home)}`,
    `exec ${shellQuote(nodePath)} ${shellQuote(runtime)}${command ? ` ${command}` : ''} "$@"`,
    ''
  ].join('\n');
}

/** The browsers to install for: the ones named, or else every one that seems installed, unless only folders are named. */
export function chooseTargets(options: Pick<InstallOptions, 'browsers' | 'env' | 'manifestDirs'>): Target[] {
  const chosen: Browser[] = [];
  const dirs = options.manifestDirs ?? [];
  if (options.browsers.length) {
    for (const id of options.browsers) {
      const browser = findBrowser(id);
      if (!browser) throw new Error(`Unknown browser "${id}". Known: ${BROWSERS.map((b) => b.id).join(', ')}.`);
      chosen.push(browser);
    }
  } else if (!dirs.length) {
    chosen.push(...BROWSERS.filter((browser) => isInstalled(browser, options.env)));
  }
  const targets: Target[] = [];
  for (const browser of chosen) {
    const dir = manifestDir(browser, options.env);
    if (!dir) throw new Error(`${browser.name} has no known host folder on ${options.env.platform}. Use --manifest-dir.`);
    targets.push({ name: browser.name, dir });
  }
  for (const dir of dirs) targets.push({ name: path.resolve(dir), dir: path.resolve(dir) });
  return targets;
}

export function install(options: InstallOptions): InstallReport {
  const { paths } = options;
  if (options.env.platform === 'win32') throw new Error('Windows is not supported yet: its browsers find hosts through the registry.');
  const targets = chooseTargets(options);
  if (!targets.length) throw new Error('No supported browser was found. Name one with --browser, or a folder with --manifest-dir.');

  ensurePrivateDir(paths.home);
  ensurePrivateDir(paths.lib);
  ensurePrivateDir(paths.bin);

  const runtime = path.join(paths.lib, RUNTIME_FILE);
  if (path.resolve(options.runtimeSource) !== path.resolve(runtime)) copyFileSync(options.runtimeSource, runtime);
  chmodSync(runtime, 0o755);

  const hostScript = path.join(paths.bin, HOST_SCRIPT);
  const cli = path.join(paths.bin, CLI_SCRIPT);
  for (const [file, command] of [
    [hostScript, 'host'],
    [cli, null]
  ] as const) {
    writeFileSync(file, launcher(options.nodePath, runtime, paths.home, command), { mode: 0o755 });
    chmodSync(file, 0o755);
  }

  const source = options.extensionSource;
  if (source && existsSync(path.join(source, 'manifest.json')) && path.resolve(source) !== path.resolve(paths.extension)) {
    rmSync(paths.extension, { recursive: true, force: true });
    cpSync(source, paths.extension, { recursive: true });
  }
  const extension = existsSync(path.join(paths.extension, 'manifest.json')) ? paths.extension : null;

  const manifest = `${JSON.stringify(hostManifest(hostScript, options.extensionIds?.length ? options.extensionIds : [EXTENSION_ID]), null, 2)}\n`;
  for (const target of targets) {
    mkdirSync(target.dir, { recursive: true });
    writeFileSync(path.join(target.dir, MANIFEST_FILE), manifest, { mode: 0o644 });
  }
  return { runtime, hostScript, cli, extension, manifests: targets };
}

export interface UninstallReport {
  removed: string[];
}

/** Removes the host manifests from every known browser and the folders named, and the installed files. Logs stay. */
export function uninstall(options: Pick<InstallOptions, 'paths' | 'env' | 'manifestDirs'>): UninstallReport {
  const removed: string[] = [];
  const dirs = [
    ...BROWSERS.map((browser) => manifestDir(browser, options.env)).filter((dir): dir is string => dir !== null),
    ...(options.manifestDirs ?? []).map((dir) => path.resolve(dir))
  ];
  for (const dir of new Set(dirs)) {
    const file = path.join(dir, MANIFEST_FILE);
    if (!existsSync(file)) continue;
    try {
      const content = JSON.parse(readFileSync(file, 'utf8')) as Partial<HostManifest>;
      if (content.name !== NATIVE_HOST_NAME) continue;
    } catch {
      continue;
    }
    rmSync(file);
    removed.push(file);
  }
  for (const dir of [options.paths.lib, options.paths.bin, options.paths.extension, options.paths.run]) {
    if (!existsSync(dir)) continue;
    rmSync(dir, { recursive: true, force: true });
    removed.push(dir);
  }
  return { removed };
}
