// Bundles the bridge into one file, dist/agent-bridge.mjs, that needs nothing but Node. Beside it go
// the notices of the packages bundled into it, and a copy of the built extension for `agent-bridge install`.
// Then it starts the bundle, as a version check and as an MCP server, to prove the bundle loads.

import { chmodSync, cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const OUT = 'dist/agent-bridge.mjs';
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));

rmSync('dist', { recursive: true, force: true });
const result = await build({
  entryPoints: ['src/cli.ts'],
  outfile: OUT,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  define: { __AGENT_BRIDGE_VERSION__: JSON.stringify(pkg.version) },
  // Some bundled packages are CommonJS and call require for Node's own modules.
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire as __bridgeRequire } from 'node:module';\nconst require = __bridgeRequire(import.meta.url);"
  },
  legalComments: 'none',
  metafile: true,
  logLevel: 'warning'
});
chmodSync(OUT, 0o755);

// The notices of every package in the bundle, as their licences ask.
const packages = new Map();
for (const input of Object.keys(result.metafile.inputs)) {
  const match = /^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(input);
  if (match && !packages.has(match[2])) packages.set(match[2], match[1]);
}
const notices = [...packages.entries()]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([name, dir]) => {
    const meta = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const file = readdirSync(dir).find((entry) => /^licen[cs]e(\.(md|txt))?$/i.test(entry));
    const text = file ? readFileSync(path.join(dir, file), 'utf8').trim() : `Licence: ${meta.license}`;
    return `${name} ${meta.version} (${meta.license})\n\n${text}`;
  });
writeFileSync('dist/THIRD-PARTY-NOTICES.txt', `agent-bridge.mjs bundles these packages.\n\n${notices.join(`\n\n${'-'.repeat(72)}\n\n`)}\n`);

const extension = '../extension/dist';
if (existsSync(path.join(extension, 'manifest.json'))) cpSync(extension, 'dist/extension', { recursive: true });

// Prove the bundle loads: it knows its version, and it answers as an MCP server.
const version = execFileSync(process.execPath, [OUT, '--version'], { encoding: 'utf8' }).trim();
if (version !== pkg.version) throw new Error(`The bundle says it is ${version}, not ${pkg.version}.`);
const home = mkdtempSync(path.join(tmpdir(), 'ab-build-'));
const client = new Client({ name: 'build-check', version: pkg.version });
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [OUT, 'mcp'],
      env: { ...getDefaultEnvironment(), AGENT_BRIDGE_HOME: home }
    })
  );
  const { tools } = await client.listTools();
  if (!tools.some((tool) => tool.name === 'computer')) throw new Error('The bundled MCP server offers no computer tool.');
  console.log(`Built ${OUT} (${Math.round(statSync(OUT).size / 1024)} kB, ${packages.size} packages bundled, ${tools.length} tools).`);
} finally {
  await client.close();
  rmSync(home, { recursive: true, force: true });
}
