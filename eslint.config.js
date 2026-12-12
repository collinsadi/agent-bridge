import { existsSync, readFileSync } from 'node:fs';
import { defineConfig } from 'eslint/config';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

/**
 * Turns the lines of a gitignore-style file into flat-config globs, so that whatever git
 * leaves alone, lint leaves alone too.
 */
function ignoredBy(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !line.startsWith('!'))
    .flatMap((line) => {
      const directory = line.endsWith('/');
      const bare = line.replace(/^\/+|\/+$/g, '');
      const anchored = line.startsWith('/') || bare.includes('/');
      const glob = anchored ? bare : `**/${bare}`;
      return directory ? [`${glob}/**`] : [glob, `${glob}/**`];
    });
}

export default defineConfig(
  { ignores: ['**/dist/**', '**/coverage/**', ...ignoredBy('.gitignore'), ...ignoredBy('.git/info/exclude')] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs,ts}'],
    languageOptions: { globals: { ...globals.node } }
  },
  {
    files: ['packages/extension/src/**/*.ts'],
    languageOptions: { globals: { ...globals.browser, ...globals.serviceworker, chrome: 'readonly' } }
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }]
    }
  }
);
