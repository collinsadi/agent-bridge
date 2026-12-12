// What the extension keeps about each tab it is attached to: how the latest screenshot maps to the
// page, a dialog that is blocking the page, and the isolated world it reads the page from.

import type { Cdp } from './cdp.ts';
import type { Geometry } from './tools/geometry.ts';

export interface DialogInfo {
  type: string;
  message: string;
  defaultPrompt: string;
}

export class PageState {
  /** The latest screenshot's geometry: the agent's coordinates are in its pixels. */
  geometry: Geometry | null = null;
  dialog: DialogInfo | null = null;
  /** An execution context of the extension's own, apart from the page's scripts. */
  world: number | null = null;
  readonly #dialogListeners = new Set<(dialog: DialogInfo) => void>();
  readonly #refs = new Map<string, number>();
  readonly #refOf = new Map<number, string>();
  #nextRef = 1;
  #queue: Promise<unknown> = Promise.resolve();

  /** The reference for a DOM node: the same for the same node, until the page navigates. */
  refFor(backendNodeId: number): string {
    let ref = this.#refOf.get(backendNodeId);
    if (!ref) {
      ref = `e${this.#nextRef++}`;
      this.#refOf.set(backendNodeId, ref);
      this.#refs.set(ref, backendNodeId);
    }
    return ref;
  }

  nodeFor(ref: string): number | undefined {
    return this.#refs.get(ref);
  }

  onDialog(listener: (dialog: DialogInfo) => void): () => void {
    this.#dialogListeners.add(listener);
    return () => this.#dialogListeners.delete(listener);
  }

  dialogOpened(dialog: DialogInfo): void {
    this.dialog = dialog;
    for (const listener of this.#dialogListeners) listener(dialog);
  }

  /**
   * The main frame loaded a new document: its world and its references are gone. Numbering carries
   * on, so a reference from the old page never names an element of the new one.
   */
  navigated(): void {
    this.world = null;
    this.#refs.clear();
    this.#refOf.clear();
  }

  /** Runs one call at a time in this tab, so two calls never interleave their input. */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => undefined);
    return run;
  }
}

export class Pages {
  readonly #states = new Map<number, PageState>();

  state(tabId: number): PageState {
    let state = this.#states.get(tabId);
    if (!state) {
      state = new PageState();
      this.#states.set(tabId, state);
    }
    return state;
  }

  /** Prepares a tab just attached to: page events, and focus as if its window had it. */
  async attached(cdp: Cdp, tabId: number): Promise<void> {
    const state = this.state(tabId);
    cdp.on(tabId, (method, params) => {
      if (method === 'Page.javascriptDialogOpening') {
        state.dialogOpened({
          type: String(params.type ?? 'alert'),
          message: String(params.message ?? ''),
          defaultPrompt: String(params.defaultPrompt ?? '')
        });
      } else if (method === 'Page.javascriptDialogClosed') {
        state.dialog = null;
      } else if (method === 'Page.frameNavigated' && !(params.frame as { parentId?: string } | undefined)?.parentId) {
        state.navigated();
      }
    });
    await cdp.raw(tabId, 'Page.enable');
    // Pages that check for focus (menus that close on blur, for one) behave as if the window had it.
    await cdp.raw(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined);
  }

  forget(tabId: number): void {
    this.#states.delete(tabId);
  }
}
