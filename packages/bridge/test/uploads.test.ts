import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkUploads } from '../src/mcp/uploads.ts';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'ab-files-'));
  folders.push(dir);
  return dir;
}

function file(dir: string, name: string, bytes = 3): string {
  const full = path.join(dir, name);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, 'x'.repeat(bytes));
  return full;
}

describe('which files may be uploaded', () => {
  it('allows ordinary files, by their real path', () => {
    const dir = folder();
    const result = checkUploads([file(dir, 'report.pdf'), file(dir, 'photo.jpg')]);
    expect(result).toEqual({ ok: true, files: [realpathSync(path.join(dir, 'report.pdf')), realpathSync(path.join(dir, 'photo.jpg'))] });
  });

  it('wants absolute paths to files that exist', () => {
    expect(checkUploads(['report.pdf'])).toMatchObject({ ok: false, reason: expect.stringMatching(/absolute/) });
    expect(checkUploads([path.join(folder(), 'missing.pdf')])).toMatchObject({ ok: false, reason: expect.stringMatching(/no such file/) });
    expect(checkUploads([folder()])).toMatchObject({ ok: false, reason: expect.stringMatching(/not a file/) });
  });

  it('refuses files that look like credentials or keys', () => {
    const dir = folder();
    for (const name of ['.env', '.env.production', 'server.pem', 'id_ed25519', 'id_rsa.pub', '.npmrc', 'vault.kdbx', 'credentials']) {
      expect(checkUploads([file(dir, name)]), name).toMatchObject({ ok: false });
    }
    expect(checkUploads([file(dir, '.ssh/config')])).toMatchObject({ ok: false, reason: expect.stringMatching(/\.ssh/) });
    expect(checkUploads([file(dir, '.aws/config')])).toMatchObject({ ok: false });
  });

  it('follows a link to see what it points at', () => {
    const dir = folder();
    const secret = file(dir, '.env');
    const innocent = path.join(dir, 'notes.txt');
    symlinkSync(secret, innocent);
    expect(checkUploads([innocent])).toMatchObject({ ok: false, reason: expect.stringMatching(/credential/) });
  });

  it('refuses a file with a second name on disk', () => {
    const dir = folder();
    const original = file(dir, 'a.txt');
    linkSync(original, path.join(dir, 'b.txt'));
    expect(checkUploads([original])).toMatchObject({ ok: false, reason: expect.stringMatching(/hard link/) });
  });

  it('keeps the files under the size limit', () => {
    const dir = folder();
    const big = file(dir, 'big.bin', 700 * 1024);
    const bigger = file(dir, 'bigger.bin', 700 * 1024);
    expect(checkUploads([big], 1)).toMatchObject({ ok: true });
    expect(checkUploads([big, bigger], 1)).toMatchObject({ ok: false, reason: expect.stringMatching(/limit is 1 MB/) });
  });
});
