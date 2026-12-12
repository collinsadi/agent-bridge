// Which addresses an agent may open and which tabs it may use, and how a bare address becomes a full one.
// The browser's own pages and the extension stores are off limits: extensions cannot use them, and
// an agent has no business there.

const BROWSER_SCHEMES = /^(chrome|dia|arc|edge|brave|vivaldi|opera|chrome-extension|chrome-untrusted|chrome-search|devtools|view-source):/i;
const STORES = [
  /^https:\/\/chromewebstore\.google\.com(\/|$)/i,
  /^https:\/\/chrome\.google\.com\/webstore(\/|$)/i,
  /^https:\/\/microsoftedge\.microsoft\.com\/addons(\/|$)/i
];
const LOCAL_HOST =
  /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|[\w-]+\.(local|localhost|test))(:\d+)?([/?#]|$)/i;

/** Turns "example.com" into "https://example.com" and "localhost:3000" into "http://localhost:3000". */
export function normalizeUrl(input: string): string {
  const value = input.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value;
  if (/^(about|data|javascript|mailto|blob|file):/i.test(value) || BROWSER_SCHEMES.test(value)) return value;
  return `${LOCAL_HOST.test(value) ? 'http' : 'https'}://${value}`;
}

/** Why an agent may not open this address, or null if it may. */
export function refusedDestination(url: string): string | null {
  if (BROWSER_SCHEMES.test(url)) return `${url} is one of the browser's own pages, which extensions cannot use.`;
  if (/^javascript:/i.test(url)) return 'A javascript: address is not a page. Use the javascript tool to run code in a page.';
  if (STORES.some((store) => store.test(url))) return 'Extension stores are off limits to extensions.';
  if (/^about:/i.test(url) && !/^about:blank$/i.test(url)) return `${url} is one of the browser's own pages, which extensions cannot use.`;
  return null;
}

/** Why an agent cannot act in a tab showing this address, or null if it can. */
export function unusableTab(url: string | undefined): string | null {
  if (!url) return null;
  if (BROWSER_SCHEMES.test(url) || (/^about:/i.test(url) && !/^about:blank/i.test(url))) {
    return `It shows ${url}, one of the browser's own pages, which extensions cannot use. Navigate it to a website first.`;
  }
  if (STORES.some((store) => store.test(url))) return 'It shows an extension store, which extensions cannot use.';
  return null;
}
