// Where each Chromium browser looks for native messaging host manifests. A browser finds a host
// by its name in a folder of its own, or in Chrome's; the files are the same everywhere, only the folders differ.

import { existsSync } from 'node:fs';
import path from 'node:path';

export interface Browser {
  id: string;
  name: string;
  /** The application bundle on macOS. */
  macApp?: string;
  /**
   * The folder under ~/Library/Application Support whose NativeMessagingHosts folder the browser reads on macOS:
   * the folder of its profiles for most browsers, but Chrome's for Dia.
   */
  macData?: string;
  /** The same under ~/.config on Linux. */
  linuxData?: string;
}

export const BROWSERS: Browser[] = [
  // Dia keeps its profiles in Dia/User Data, but reads host files only from Chrome's folders, as Dia 1.61 does.
  { id: 'dia', name: 'Dia', macApp: 'Dia.app', macData: 'Google/Chrome' },
  { id: 'chrome', name: 'Google Chrome', macApp: 'Google Chrome.app', macData: 'Google/Chrome', linuxData: 'google-chrome' },
  {
    id: 'chrome-beta',
    name: 'Google Chrome Beta',
    macApp: 'Google Chrome Beta.app',
    macData: 'Google/Chrome Beta',
    linuxData: 'google-chrome-beta'
  },
  { id: 'chrome-canary', name: 'Google Chrome Canary', macApp: 'Google Chrome Canary.app', macData: 'Google/Chrome Canary' },
  { id: 'chromium', name: 'Chromium', macApp: 'Chromium.app', macData: 'Chromium', linuxData: 'chromium' },
  { id: 'arc', name: 'Arc', macApp: 'Arc.app', macData: 'Arc/User Data' },
  {
    id: 'brave',
    name: 'Brave',
    macApp: 'Brave Browser.app',
    macData: 'BraveSoftware/Brave-Browser',
    linuxData: 'BraveSoftware/Brave-Browser'
  },
  { id: 'edge', name: 'Microsoft Edge', macApp: 'Microsoft Edge.app', macData: 'Microsoft Edge', linuxData: 'microsoft-edge' },
  { id: 'vivaldi', name: 'Vivaldi', macApp: 'Vivaldi.app', macData: 'Vivaldi', linuxData: 'vivaldi' },
  { id: 'opera', name: 'Opera', macApp: 'Opera.app', macData: 'com.operasoftware.Opera' }
];

export const BROWSER_IDS = BROWSERS.map((browser) => browser.id);

export interface Environment {
  /** The person's home folder. */
  home: string;
  platform: NodeJS.Platform;
  /** Where applications are installed on macOS. */
  appDirs: string[];
}

export function defaultAppDirs(home: string): string[] {
  return ['/Applications', path.join(home, 'Applications')];
}

/** The folder this browser reads host manifests from, or null where this platform has none for it. */
export function manifestDir(browser: Browser, env: Environment): string | null {
  if (env.platform === 'darwin' && browser.macData) {
    return path.join(env.home, 'Library', 'Application Support', ...browser.macData.split('/'), 'NativeMessagingHosts');
  }
  if (env.platform === 'linux' && browser.linuxData) {
    return path.join(env.home, '.config', ...browser.linuxData.split('/'), 'NativeMessagingHosts');
  }
  return null;
}

/**
 * Whether the browser is installed. On macOS that is its application; a data folder alone is often
 * left behind by a browser since removed. On Linux it is the data folder, made when the browser first runs.
 */
export function isInstalled(browser: Browser, env: Environment): boolean {
  const dir = manifestDir(browser, env);
  if (!dir) return false;
  if (env.platform === 'darwin') {
    const app = browser.macApp;
    return app !== undefined && env.appDirs.some((apps) => existsSync(path.join(apps, app)));
  }
  return existsSync(path.dirname(dir));
}

export function findBrowser(id: string): Browser | undefined {
  const wanted = id.trim().toLowerCase();
  return BROWSERS.find((browser) => browser.id === wanted || browser.name.toLowerCase() === wanted);
}
