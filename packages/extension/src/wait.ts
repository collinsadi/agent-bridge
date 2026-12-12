export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class TimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TimeoutError';
  }
}

/** Rejects with TimeoutError, carrying the message, if the promise has not settled in time. */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Waits for a tab to finish loading after something started a navigation. A navigation that never
 * shows as loading (a fragment change, a page from the back-forward cache) counts as done after a moment.
 */
export async function settle(tabId: number, timeoutMs: number): Promise<{ tab: chrome.tabs.Tab; loaded: boolean }> {
  const started = Date.now();
  let sawLoading = false;
  for (;;) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'loading' || tab.pendingUrl) sawLoading = true;
    const quiet = tab.status === 'complete' && !tab.pendingUrl;
    if (quiet && (sawLoading || Date.now() - started > 400)) return { tab, loaded: true };
    if (Date.now() - started >= timeoutMs) return { tab, loaded: false };
    await sleep(100);
  }
}
