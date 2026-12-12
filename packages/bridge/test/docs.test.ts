import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TOOLS } from '../src/mcp/tools.ts';

const read = (file: string): string => readFileSync(fileURLToPath(new URL(`../../../${file}`, import.meta.url)), 'utf8');

/** The reference's sections, by the tool each describes. */
function sections(): Map<string, string> {
  const found = new Map<string, string>();
  for (const part of read('docs/tools.md').split(/^## /m).slice(1)) {
    const [heading = '', ...body] = part.split('\n');
    found.set(heading.trim(), body.join('\n'));
  }
  return found;
}

describe('the documentation', () => {
  it('describes every tool and each of its parameters', () => {
    const reference = sections();
    for (const tool of TOOLS) {
      const section = reference.get(tool.name);
      expect(section, `docs/tools.md has no section for ${tool.name}`).toBeDefined();
      for (const parameter of Object.keys(tool.input)) {
        expect(section, `docs/tools.md does not describe ${tool.name}'s ${parameter}`).toContain(`\`${parameter}\``);
      }
    }
  });

  it('describes no tool the server does not have', () => {
    const names = new Set(TOOLS.map((tool) => tool.name));
    expect([...sections().keys()].filter((name) => !names.has(name))).toEqual([]);
  });

  it('lists every tool in the README', () => {
    const readme = read('README.md');
    for (const tool of TOOLS) expect(readme, `the README does not list ${tool.name}`).toContain(`| \`${tool.name}\``);
  });
});
