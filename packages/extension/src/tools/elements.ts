// Elements by reference: the e12 an agent got from read_page or find, back to the DOM node it names,
// where that node is on screen, and calls on it from the extension's isolated world.

import { ToolError } from './context.ts';
import { describeException, world, type EvaluateResult } from './evaluate.ts';
import type { Use } from './view.ts';

const GONE = /no node|does not belong|could not find node|node with given id/i;

/** The DOM node a reference names. */
export function nodeOf(use: Use, ref: unknown): number {
  if (typeof ref !== 'string' || !ref.trim()) throw new ToolError('ref is required: a reference from read_page or find, such as "e12".');
  const node = use.state.nodeFor(ref.trim());
  if (node === undefined) {
    throw new ToolError(
      `Tab ${use.tab.id} has no element ${ref}. References last until the page navigates: call read_page or find for new ones.`
    );
  }
  return node;
}

/** Runs a CDP command about an element, saying so plainly if the element has gone. */
export async function aboutNode<T>(use: Use, ref: string, method: string, params: Record<string, unknown>): Promise<T> {
  try {
    return await use.ctx.cdp.send<T>(use.tab.id, method, params);
  } catch (error) {
    if (GONE.test((error as Error).message)) throw new ToolError(`${ref} is no longer on the page. Call read_page or find again.`);
    throw error;
  }
}

function centre(quad: number[]): { x: number; y: number; area: number } {
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0, x4 = 0, y4 = 0] = quad;
  const area = Math.abs((x1 * y2 - x2 * y1 + (x2 * y3 - x3 * y2) + (x3 * y4 - x4 * y3) + (x4 * y1 - x1 * y4)) / 2);
  return { x: (x1 + x2 + x3 + x4) / 4, y: (y1 + y2 + y3 + y4) / 4, area };
}

/** The middle of the element's largest box, in CSS pixels of the viewport, or null if it has none. */
export async function boxCentre(use: Use, ref: string, backendNodeId: number): Promise<{ x: number; y: number } | null> {
  const { quads } = await aboutNode<{ quads: number[][] }>(use, ref, 'DOM.getContentQuads', { backendNodeId }).catch((error: Error) => {
    if (error instanceof ToolError) throw error;
    return { quads: [] };
  });
  const boxes = quads.map(centre).filter((box) => box.area > 0);
  boxes.sort((a, b) => b.area - a.area);
  const best = boxes[0];
  return best ? { x: best.x, y: best.y } : null;
}

/** Scrolls the element into view, and gives the middle of its box. */
export async function reveal(use: Use, ref: string, backendNodeId: number): Promise<{ x: number; y: number }> {
  await aboutNode(use, ref, 'DOM.scrollIntoViewIfNeeded', { backendNodeId });
  const point = await boxCentre(use, ref, backendNodeId);
  if (!point) throw new ToolError(`${ref} has no box on the page: it is hidden, or not drawn.`);
  return point;
}

/** Calls a function on the element, in the extension's isolated world, and returns its value. */
export async function callOn<T>(
  use: Use,
  ref: string,
  backendNodeId: number,
  functionDeclaration: string,
  args: unknown[] = []
): Promise<T> {
  const contextId = await world(use.ctx.cdp, use.tab.id, use.state);
  const { object } = await aboutNode<{ object: { objectId?: string } }>(use, ref, 'DOM.resolveNode', {
    backendNodeId,
    executionContextId: contextId
  });
  if (!object.objectId) throw new ToolError(`${ref} cannot be reached from script.`);
  try {
    const { result, exceptionDetails } = await use.ctx.cdp.send<EvaluateResult>(use.tab.id, 'Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
      awaitPromise: true
    });
    if (exceptionDetails) throw new ToolError(`It failed in the page: ${describeException(exceptionDetails)}`);
    return result.value as T;
  } finally {
    await use.ctx.cdp.send(use.tab.id, 'Runtime.releaseObject', { objectId: object.objectId }).catch(() => undefined);
  }
}
