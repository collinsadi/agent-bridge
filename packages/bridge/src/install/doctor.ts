// `agent-bridge doctor` checks each link in the chain, in the order a call travels, and says
// what to do about the first one that is missing.

import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { EXTENSION_ID, NATIVE_HOST_NAME } from '@agent-bridge/protocol';
import { listHosts } from '../host/registry.ts';
import { watchHost } from '../host/watch.ts';
import type { Paths } from '../paths.ts';
import { BROWSERS, isInstalled, manifestDir, type Environment } from './browsers.ts';
import { CLI_SCRIPT, HOST_SCRIPT, MANIFEST_FILE, RUNTIME_FILE, type HostManifest } from './install.ts';

export type Level = 'ok' | 'note' | 'warn' | 'fail';

export interface Finding {
  level: Level;
  subject: string;
  detail: string;
}

export interface DoctorOptions {
  paths: Paths;
  env: Environment;
  nodeVersion: string;
}

function checkManifest(file: string, wrapper: string): Finding['detail'] | null {
  let manifest: Partial<HostManifest>;
  try {
    manifest = JSON.parse(readFileSync(file, 'utf8')) as Partial<HostManifest>;
  } catch {
    return 'its host manifest cannot be read; run `agent-bridge install` again';
  }
  if (manifest.name !== NATIVE_HOST_NAME) return `its host manifest names "${manifest.name}"; run \`agent-bridge install\` again`;
  if (manifest.path !== wrapper) return `its host manifest points at ${manifest.path}; run \`agent-bridge install\` again`;
  if (!manifest.allowed_origins?.includes(`chrome-extension://${EXTENSION_ID}/`)) return 'its host manifest does not allow the extension';
  return null;
}

export async function doctor({ paths, env, nodeVersion }: DoctorOptions): Promise<Finding[]> {
  const findings: Finding[] = [];
  const add = (level: Level, subject: string, detail: string) => findings.push({ level, subject, detail });

  const major = Number(/^v?(\d+)/.exec(nodeVersion)?.[1] ?? 0);
  add(major >= 20 ? 'ok' : 'fail', 'node', major >= 20 ? nodeVersion : `${nodeVersion}; Node 20 or newer is needed`);

  const runtime = path.join(paths.lib, RUNTIME_FILE);
  const wrapper = path.join(paths.bin, HOST_SCRIPT);
  const cli = path.join(paths.bin, CLI_SCRIPT);
  if (!existsSync(runtime)) add('fail', 'program', `not installed at ${runtime}; run \`agent-bridge install\``);
  else add('ok', 'program', runtime);

  if (!existsSync(wrapper)) {
    add('fail', 'host script', `missing at ${wrapper}; run \`agent-bridge install\``);
  } else {
    try {
      accessSync(wrapper, constants.X_OK);
      const node = /exec '((?:[^']|'\\'')+)'/.exec(readFileSync(wrapper, 'utf8'))?.[1]?.replace(/'\\''/g, "'");
      if (node && !existsSync(node)) add('fail', 'host script', `starts ${node}, which is gone; run \`agent-bridge install\` again`);
      else add('ok', 'host script', wrapper);
    } catch {
      add('fail', 'host script', `${wrapper} cannot be run; run \`agent-bridge install\` again`);
    }
  }

  if (existsSync(cli)) add('ok', 'command', cli);
  else add('warn', 'command', `missing at ${cli}; run \`agent-bridge install\``);

  if (existsSync(path.join(paths.extension, 'manifest.json'))) add('ok', 'extension files', `${paths.extension} (Load unpacked from here)`);
  else add('warn', 'extension files', `not at ${paths.extension}; load the extension from a build of the repository instead`);

  let installedFor = 0;
  const without: string[] = [];
  // Browsers that read the same folder are reported once, under the first: Dia reads another browser's folder.
  const checked = new Set<string>();
  for (const browser of BROWSERS) {
    const dir = manifestDir(browser, env);
    if (!dir || checked.has(dir)) continue;
    checked.add(dir);
    const file = path.join(dir, MANIFEST_FILE);
    if (!existsSync(file)) {
      if (isInstalled(browser, env)) without.push(browser.id);
      continue;
    }
    const problem = checkManifest(file, wrapper);
    if (problem) add('fail', browser.name, problem);
    else {
      add('ok', browser.name, 'host file in place');
      installedFor += 1;
    }
  }
  if (!installedFor)
    add(
      'fail',
      'browsers',
      `no browser has the host file; run \`agent-bridge install --browser <id>\`${without.length ? ` (found: ${without.join(', ')})` : ''}`
    );
  else if (without.length)
    add('note', 'other browsers', `${without.join(', ')} have no host file; \`agent-bridge install --browser <id>\` adds one`);

  const hosts = listHosts(paths);
  if (!hosts.length) {
    add(
      'warn',
      'connection',
      'no browser is connected. Open the browser and check that Agent Bridge is enabled on its extensions page (dia://extensions or chrome://extensions); its popup says what it sees.'
    );
  }
  for (const host of hosts) {
    try {
      const welcome = await watchHost(host);
      const sessions = welcome.sessions.map((session) => session.client.name);
      add(
        'ok',
        'connection',
        `${welcome.browser.name}, extension ${welcome.browser.extensionVersion}${welcome.paused ? ', paused by the person' : ''}; ${
          sessions.length ? `sessions: ${sessions.join(', ')}` : 'no agent sessions'
        }`
      );
    } catch (error) {
      add('fail', 'connection', `${host.browser.name} (pid ${host.pid}) does not answer: ${(error as Error).message}`);
    }
  }
  return findings;
}

export function formatFindings(findings: Finding[]): string {
  const width = Math.max(...findings.map((finding) => finding.subject.length));
  return findings.map((finding) => `${finding.level.padEnd(4)}  ${finding.subject.padEnd(width)}  ${finding.detail}`).join('\n');
}
