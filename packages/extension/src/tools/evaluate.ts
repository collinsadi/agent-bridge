// Reading the page from an isolated world: the extension's own JavaScript context in the page, which
// shares the DOM but not the page's scripts, so the page cannot change what it reads.

import type { Cdp } from '../cdp.ts';
import type { PageState } from '../pages.ts';

interface RemoteObject {
  type: string;
  subtype?: string;
  value?: unknown;
  description?: string;
  objectId?: string;
}

export interface ExceptionDetails {
  text: string;
  exception?: RemoteObject;
  lineNumber?: number;
  columnNumber?: number;
}

export interface EvaluateResult {
  result: RemoteObject;
  exceptionDetails?: ExceptionDetails;
}

export function describeException(details: ExceptionDetails): string {
  return details.exception?.description?.split('\n')[0] ?? details.exception?.value?.toString() ?? details.text;
}

/** The extension's isolated world in the tab's main frame, made once per document. */
export async function world(cdp: Cdp, tabId: number, state: PageState): Promise<number> {
  if (state.world !== null) return state.world;
  const { frameTree } = await cdp.send<{ frameTree: { frame: { id: string } } }>(tabId, 'Page.getFrameTree');
  const { executionContextId } = await cdp.send<{ executionContextId: number }>(tabId, 'Page.createIsolatedWorld', {
    frameId: frameTree.frame.id,
    worldName: 'agent-bridge'
  });
  state.world = executionContextId;
  return executionContextId;
}

/** Evaluates an expression in the extension's isolated world in the tab, and returns its value. */
export async function evaluateIsolated<T>(cdp: Cdp, tabId: number, state: PageState, expression: string): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    const contextId = await world(cdp, tabId, state);
    try {
      const { result, exceptionDetails } = await cdp.send<EvaluateResult>(tabId, 'Runtime.evaluate', {
        expression,
        contextId,
        returnByValue: true,
        awaitPromise: true
      });
      if (exceptionDetails) throw new Error(describeException(exceptionDetails));
      return result.value as T;
    } catch (error) {
      // The page navigated since the world was made: make another, once.
      if (attempt === 0 && /context/i.test((error as Error).message)) {
        state.world = null;
        continue;
      }
      throw error;
    }
  }
}
