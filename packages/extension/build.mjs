// Builds the extension into dist/, ready for "Load unpacked": the service worker bundled by esbuild,
// and the manifest with the version from package.json.

import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));

rmSync('dist', { recursive: true, force: true });
await build({
  entryPoints: { background: 'src/background.ts' },
  outdir: 'dist',
  bundle: true,
  format: 'esm',
  target: 'chrome116',
  legalComments: 'none',
  logLevel: 'warning'
});

const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
manifest.version = pkg.version;
writeFileSync('dist/manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);

console.log(`Built the extension ${pkg.version} in packages/extension/dist.`);
