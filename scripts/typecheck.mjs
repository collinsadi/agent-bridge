// Type-checks each package, and the end-to-end tests, against its own tsconfig.json.
// The packages target different worlds (Node, an extension service worker), so they are
// checked one program at a time rather than as one.

import { existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const packages = existsSync('packages')
  ? readdirSync('packages', { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `packages/${entry.name}`)
  : [];
const projects = [...packages, 'tests'].filter((dir) => existsSync(`${dir}/tsconfig.json`));

for (const project of projects) {
  const run = spawnSync('tsc', ['-p', project, '--noEmit'], { stdio: 'inherit', shell: process.platform === 'win32' });
  if (run.status !== 0) {
    console.error(`Type check failed in ${project}.`);
    process.exit(run.status ?? 1);
  }
}
console.log(`Types are sound in ${projects.length} project${projects.length === 1 ? '' : 's'}.`);
