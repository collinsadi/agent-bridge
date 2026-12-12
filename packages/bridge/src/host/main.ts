import path from 'node:path';
import { fileLogger } from '../log.ts';
import { resolvePaths } from '../paths.ts';
import { VERSION } from '../version.ts';
import { Hub } from './hub.ts';
import { detectBrowserName } from './parent.ts';

/**
 * `agent-bridge host`: what the browser runs when the extension connects. The browser passes
 * the extension's origin as an argument and talks to the host over stdin and stdout.
 */
export async function runHost(args: string[]): Promise<number> {
  const paths = resolvePaths();
  const log = fileLogger(path.join(paths.logs, 'host.log'), 'host');
  const origin = args.find((arg) => arg.startsWith('chrome-extension://')) ?? 'an unknown origin';
  const hub = new Hub({
    paths,
    pid: process.pid,
    browserName: detectBrowserName(),
    hostVersion: VERSION,
    input: process.stdin,
    output: process.stdout,
    log
  });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => hub.close(`received ${signal}`));
  process.on('uncaughtException', (error) => {
    log.error(`uncaught: ${error.stack ?? error.message}`);
    hub.close('an unexpected error');
  });
  log.info(`launched by ${origin}`);
  await hub.run();
  return 0;
}
