import { appendFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ensurePrivateDir } from './paths.ts';

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

const MAX_LOG_BYTES = 1024 * 1024;

/**
 * Appends to a file. The host may not write to stdout (that is the browser's channel) and its
 * stderr goes nowhere anyone looks, so a file is where its story is told.
 */
export function fileLogger(file: string, tag: string): Logger {
  try {
    ensurePrivateDir(path.dirname(file));
    const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    if (size > MAX_LOG_BYTES) writeFileSync(file, '');
  } catch {
    // A log that cannot be written is not a reason to stop.
  }
  const write = (level: string, message: string) => {
    try {
      appendFileSync(file, `${new Date().toISOString()} ${tag}[${process.pid}] ${level} ${message}\n`);
    } catch {
      // As above.
    }
  };
  return {
    info: (message) => write('info', message),
    warn: (message) => write('warn', message),
    error: (message) => write('error', message)
  };
}

/** For the MCP server, whose stderr the MCP client keeps. */
export function stderrLogger(tag: string): Logger {
  const write = (level: string, message: string) => process.stderr.write(`${tag} ${level}: ${message}\n`);
  return {
    info: (message) => write('info', message),
    warn: (message) => write('warn', message),
    error: (message) => write('error', message)
  };
}

export const silentLogger: Logger = { info: () => {}, warn: () => {}, error: () => {} };
