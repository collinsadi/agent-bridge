// Files an agent may hand to a web page. The browser reads the files itself; this decides which
// it may read. A page is somebody else's server, so keys and credentials never go, whatever the
// file is called and wherever a link points.

import { lstatSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export const DEFAULT_UPLOAD_LIMIT_MB = 10;

const SENSITIVE_NAMES = [
  /^\.env(\..*)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|asc|gpg|ovpn)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^(credentials|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.pgpass|\.htpasswd|known_hosts|authorized_keys)$/i,
  /^(cookies|login data|web data)$/i,
  /\.(keychain|keychain-db)$/i
];

const SENSITIVE_FOLDERS = ['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.azure', '.config/gcloud', 'Library/Keychains', '.agent-bridge'];

function sensitive(file: string): string | null {
  const name = path.basename(file);
  if (SENSITIVE_NAMES.some((pattern) => pattern.test(name))) return `${name} looks like a credential or key`;
  const parts = file.split(path.sep).join('/');
  for (const folder of SENSITIVE_FOLDERS) if (parts.includes(`/${folder}/`)) return `${folder} holds credentials`;
  return null;
}

export type UploadCheck = { ok: true; files: string[] } | { ok: false; reason: string };

export function checkUploads(files: string[], limitMb = DEFAULT_UPLOAD_LIMIT_MB): UploadCheck {
  let total = 0;
  const resolved: string[] = [];
  for (const file of files) {
    if (!path.isAbsolute(file)) return { ok: false, reason: `${file}: use an absolute path.` };
    let real: string;
    try {
      lstatSync(file);
      real = realpathSync(file);
    } catch {
      return { ok: false, reason: `${file}: no such file.` };
    }
    for (const candidate of new Set([file, real])) {
      const why = sensitive(candidate);
      if (why) return { ok: false, reason: `${file}: refused, ${why}.` };
    }
    const stat = statSync(real);
    if (!stat.isFile()) return { ok: false, reason: `${file}: not a file.` };
    if (stat.nlink > 1) return { ok: false, reason: `${file}: refused, it has more than one name on disk (a hard link).` };
    total += stat.size;
    resolved.push(real);
  }
  if (total > limitMb * 1024 * 1024) {
    return {
      ok: false,
      reason: `The files come to ${(total / 1048576).toFixed(1)} MB; the limit is ${limitMb} MB (AGENT_BRIDGE_UPLOAD_LIMIT_MB).`
    };
  }
  return { ok: true, files: resolved };
}
