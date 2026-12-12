import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { ClientWelcome, HostRecord } from '@agent-bridge/protocol';
import { runHost } from './host/main.ts';
import { listHosts } from './host/registry.ts';
import { watchHost } from './host/watch.ts';
import { BROWSER_IDS, defaultAppDirs, type Environment } from './install/browsers.ts';
import { doctor, formatFindings } from './install/doctor.ts';
import { chooseTargets, install, MANIFEST_FILE, shellQuote, uninstall } from './install/install.ts';
import { runMcp } from './mcp/server.ts';
import { resolvePaths } from './paths.ts';
import { VERSION } from './version.ts';

const HELP = `agent-bridge ${VERSION}: lets coding agents use your own browser.

Usage:
  agent-bridge install [--browser <id>]... [--manifest-dir <dir>]... [--dry-run]
  agent-bridge uninstall [--manifest-dir <dir>]...
  agent-bridge doctor             checks each link from agent to browser
  agent-bridge status [--json]    connected browsers and their agent sessions
  agent-bridge mcp [--browser <name>]
                                  the MCP server, for an agent to start
  agent-bridge host               the native host, for the browser to start

Browsers: ${BROWSER_IDS.join(', ')}.
Without --browser or --manifest-dir, install sets up every one it finds.
`;

function environment(): Environment {
  const home = homedir();
  return { home, platform: process.platform, appDirs: defaultAppDirs(home) };
}

const forShell = (value: string): string => (/^[\w@%+=:,./-]+$/.test(value) ? value : shellQuote(value));

function runInstall(args: string[]): number {
  const { values } = parseArgs({
    args,
    options: {
      browser: { type: 'string', multiple: true },
      'manifest-dir': { type: 'string', multiple: true },
      'extension-id': { type: 'string', multiple: true },
      'dry-run': { type: 'boolean' }
    }
  });
  const paths = resolvePaths();
  const runtimeSource = fileURLToPath(import.meta.url);
  if (!runtimeSource.endsWith('.mjs'))
    throw new Error('Install from the built program: npm run build, then node packages/bridge/dist/agent-bridge.mjs install.');
  const options = {
    paths,
    env: environment(),
    browsers: values.browser ?? [],
    manifestDirs: values['manifest-dir'] ?? [],
    extensionIds: values['extension-id'] ?? [],
    nodePath: process.execPath,
    runtimeSource,
    extensionSource: path.join(path.dirname(runtimeSource), 'extension')
  };

  if (values['dry-run']) {
    const targets = chooseTargets(options);
    console.log(`Would install into ${paths.home}, and write host files for:`);
    for (const target of targets) console.log(`  ${target.name}: ${path.join(target.dir, MANIFEST_FILE)}`);
    if (!targets.length) console.log('  no browser found');
    return 0;
  }

  const report = install(options);
  const cli = forShell(report.cli);
  console.log(
    [
      `Installed Agent Bridge ${VERSION} in ${paths.home}.`,
      `Host files for: ${report.manifests.map((target) => target.name).join(', ')}.`,
      '',
      'Next:',
      report.extension
        ? `  1. Load the extension: open dia://extensions (chrome://extensions elsewhere), turn on Developer mode,\n     choose Load unpacked and pick ${report.extension}\n     If it is loaded already, reload it there.`
        : '  1. Load the extension from a build of the repository: packages/extension/dist.',
      '  2. Give your agent the MCP server, for example:',
      `       claude mcp add --scope user agent-bridge -- ${cli} mcp`,
      `       codex mcp add agent-bridge -- ${cli} mcp`,
      `  3. Check the whole chain: ${cli} doctor`
    ].join('\n')
  );
  return 0;
}

function runUninstall(args: string[]): number {
  const { values } = parseArgs({ args, options: { 'manifest-dir': { type: 'string', multiple: true } } });
  const paths = resolvePaths();
  const { removed } = uninstall({ paths, env: environment(), manifestDirs: values['manifest-dir'] ?? [] });
  if (removed.length) console.log(['Removed:', ...removed.map((file) => `  ${file}`)].join('\n'));
  else console.log('Nothing to remove.');
  console.log(
    `Logs stay in ${paths.logs}. Remove the extension on the browser's extensions page, and the MCP server from your agent (claude mcp remove agent-bridge).`
  );
  return 0;
}

async function runDoctor(): Promise<number> {
  const findings = await doctor({ paths: resolvePaths(), env: environment(), nodeVersion: process.version });
  console.log(formatFindings(findings));
  return findings.some((finding) => finding.level === 'fail') ? 1 : 0;
}

type HostStatus = { host: HostRecord; welcome: ClientWelcome } | { host: HostRecord; error: string };

async function runStatus(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' } } });
  const statuses: HostStatus[] = await Promise.all(
    listHosts(resolvePaths()).map(async (host) => {
      try {
        return { host, welcome: await watchHost(host) };
      } catch (error) {
        return { host, error: (error as Error).message };
      }
    })
  );
  if (values.json) {
    console.log(JSON.stringify(statuses, null, 2));
    return 0;
  }
  if (!statuses.length) {
    console.log('No browser is connected.');
    return 1;
  }
  for (const status of statuses) {
    if ('error' in status) {
      console.log(`${status.host.browser.name} (host pid ${status.host.pid}) is not answering: ${status.error}`);
      continue;
    }
    const { browser, paused, sessions } = status.welcome;
    console.log(`${browser.name}, extension ${browser.extensionVersion}${paused ? ', paused by the person' : ''}`);
    if (!sessions.length) console.log('  no agent sessions');
    for (const session of sessions) {
      console.log(`  ${session.client.name} (pid ${session.client.pid}), since ${new Date(session.openedAt).toLocaleTimeString()}`);
    }
  }
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case 'host':
      return runHost(rest);
    case 'mcp': {
      const { values } = parseArgs({ args: rest, options: { browser: { type: 'string' } } });
      if (values.browser) process.env.AGENT_BRIDGE_BROWSER = values.browser;
      return runMcp();
    }
    case 'install':
      return runInstall(rest);
    case 'uninstall':
      return runUninstall(rest);
    case 'doctor':
      return runDoctor();
    case 'status':
      return runStatus(rest);
    case 'version':
    case '--version':
    case '-v':
      console.log(VERSION);
      return 0;
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(HELP);
      return 0;
    default:
      // A manifest that names this program directly, not the host script, starts it with the origin alone.
      if (command.startsWith('chrome-extension://')) return runHost(argv);
      process.stderr.write(`Unknown command "${command}".\n\n${HELP}`);
      return 2;
  }
}

const command = process.argv[2];
main(process.argv.slice(2)).then(
  (code) => {
    // The host and the MCP server are done when their peer has gone; nothing else should hold them open.
    if (command === 'host' || command === 'mcp') process.exit(code);
    process.exitCode = code;
  },
  (error: Error) => {
    process.stderr.write(`agent-bridge: ${error.message}\n`);
    process.exitCode = 1;
  }
);
