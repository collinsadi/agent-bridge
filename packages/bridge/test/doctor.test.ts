import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NATIVE_HOST_NAME } from '@agent-bridge/protocol';
import { Hub } from '../src/host/hub.ts';
import type { Environment } from '../src/install/browsers.ts';
import { doctor, formatFindings, type Finding } from '../src/install/doctor.ts';
import { install, MANIFEST_FILE } from '../src/install/install.ts';
import { silentLogger } from '../src/log.ts';
import { FakeClient, FakeExtension, temporaryHome, until } from './helpers.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function setup() {
  const bridge = temporaryHome();
  cleanups.push(bridge.remove);
  const env: Environment = {
    home: path.join(bridge.paths.home, 'person'),
    platform: 'darwin',
    appDirs: [path.join(bridge.paths.home, 'Applications')]
  };
  mkdirSync(path.join(bridge.paths.home, 'Applications', 'Dia.app'), { recursive: true });
  const runtimeSource = path.join(bridge.paths.home, 'agent-bridge.mjs');
  writeFileSync(runtimeSource, '');
  const hosts = path.join(env.home, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts');
  return { paths: bridge.paths, env, runtimeSource, hosts };
}

const levelOf = (findings: Finding[], subject: string) => findings.find((finding) => finding.subject === subject)?.level;

describe('the doctor', () => {
  it('says what is missing before anything is installed', async () => {
    const { paths, env } = setup();
    const findings = await doctor({ paths, env, nodeVersion: 'v24.0.0' });
    expect(levelOf(findings, 'node')).toBe('ok');
    expect(levelOf(findings, 'program')).toBe('fail');
    expect(levelOf(findings, 'browsers')).toBe('fail');
    expect(formatFindings(findings)).toMatch(/no browser has the host file; run `agent-bridge install --browser <id>` \(found: dia\)/);
  });

  it('reports a host folder once, under the first browser that reads it', async () => {
    const { paths, env, runtimeSource } = setup();
    mkdirSync(path.join(paths.home, 'Applications', 'Google Chrome.app'), { recursive: true });
    install({ paths, env, browsers: ['dia'], nodePath: process.execPath, runtimeSource });
    const findings = await doctor({ paths, env, nodeVersion: process.version });
    // Dia reads Chrome's folder, so one host file serves both.
    expect(levelOf(findings, 'Dia')).toBe('ok');
    expect(levelOf(findings, 'Google Chrome')).toBeUndefined();
    expect(formatFindings(findings)).not.toMatch(/chrome.*have no host file/);
  });

  it('wants a recent Node', async () => {
    const { paths, env } = setup();
    expect(levelOf(await doctor({ paths, env, nodeVersion: 'v18.19.0' }), 'node')).toBe('fail');
  });

  it('is content once installed, and names the connected browser and its sessions', async () => {
    const { paths, env, runtimeSource } = setup();
    install({ paths, env, browsers: ['dia'], nodePath: process.execPath, runtimeSource });

    const extension = new FakeExtension();
    const hub = new Hub({
      paths,
      pid: process.pid,
      browserName: 'Dia',
      hostVersion: '0.1.0',
      input: extension.toHost,
      output: extension.fromHost,
      log: silentLogger
    });
    void hub.run();
    cleanups.push(() => hub.close('test over'));
    extension.hello();
    await until(() => hub.socketPath ?? undefined, 'the host to listen');
    const client = await FakeClient.connect(hub.socketPath as string);
    cleanups.push(() => client.close());
    client.hello('agent-one');
    await client.next('welcome');

    const findings = await doctor({ paths, env, nodeVersion: process.version });
    expect(findings.filter((finding) => finding.level === 'fail')).toEqual([]);
    expect(findings.find((finding) => finding.subject === 'connection')?.detail).toMatch(/Dia, extension 0\.1\.0; sessions: agent-one/);
  });

  it('notices a host file that points somewhere else', async () => {
    const { paths, env, runtimeSource, hosts } = setup();
    install({ paths, env, browsers: ['dia'], nodePath: process.execPath, runtimeSource });
    writeFileSync(
      path.join(hosts, MANIFEST_FILE),
      JSON.stringify({ name: NATIVE_HOST_NAME, path: '/somewhere/else', type: 'stdio', allowed_origins: [] })
    );
    const findings = await doctor({ paths, env, nodeVersion: process.version });
    expect(findings.find((finding) => finding.subject === 'Dia')).toMatchObject({
      level: 'fail',
      detail: expect.stringMatching(/points at \/somewhere\/else/)
    });
  });
});
