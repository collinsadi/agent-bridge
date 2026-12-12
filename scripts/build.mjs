// Builds the packages that have a build step, in the order they depend on each other:
// the extension first, since the bridge carries a copy of it for `agent-bridge install`.

import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const ORDER = ['packages/extension', 'packages/bridge'];
let built = 0;

for (const dir of ORDER) {
  if (!existsSync(`${dir}/build.mjs`)) continue;
  const run = spawnSync(process.execPath, ['build.mjs'], { cwd: dir, stdio: 'inherit' });
  if (run.status !== 0) {
    console.error(`Build failed in ${dir}.`);
    process.exit(run.status ?? 1);
  }
  built += 1;
}
console.log(`Built ${built} package${built === 1 ? '' : 's'}.`);
