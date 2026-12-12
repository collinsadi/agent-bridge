import { errorResult, type ContentBlock, type ToolResult } from '@agent-bridge/protocol';
import { computerTools } from './computer.ts';
import { ToolError, type Args, type ToolContext } from './context.ts';
import { moreTools } from './more.ts';
import { pageTools } from './page.ts';
import { scriptTools } from './script.ts';
import { tabTools } from './tabs.ts';

type Handler = (ctx: ToolContext, args: Args) => Promise<ToolResult>;

const HANDLERS: Record<string, Handler> = { ...tabTools, ...computerTools, ...pageTools, ...scriptTools, ...moreTools, batch };

export const TOOL_NAMES = Object.keys(HANDLERS);

/** Runs one tool call. Every failure becomes an error result the agent can read. */
export async function runTool(ctx: ToolContext, tool: string, args: Args): Promise<ToolResult> {
  const handler = HANDLERS[tool];
  if (!handler) return errorResult(`This version of the extension has no "${tool}" tool. Update the extension.`);
  try {
    return await handler(ctx, args);
  } catch (error) {
    if (error instanceof ToolError) return errorResult(error.message);
    return errorResult(`${tool} failed: ${(error as Error).message ?? String(error)}`);
  }
}

/** Runs steps in order, each as its own call, and stops at the first that fails. */
async function batch(ctx: ToolContext, args: Args): Promise<ToolResult> {
  const steps = Array.isArray(args.steps) ? (args.steps as { tool?: unknown; args?: unknown }[]) : [];
  if (!steps.length) throw new ToolError('steps is required: the calls to make, in order.');
  if (steps.some((step) => step?.tool === 'batch')) throw new ToolError('A step cannot be a batch.');
  const content: ContentBlock[] = [];
  for (const [index, step] of steps.entries()) {
    const tool = String(step?.tool);
    const halted = ctx.halted();
    if (halted) {
      content.push({ type: 'text', text: `Stopped before step ${index + 1} of ${steps.length}: ${halted}` });
      return { content, isError: true };
    }
    const stepArgs = step?.args && typeof step.args === 'object' && !Array.isArray(step.args) ? (step.args as Args) : {};
    const result = await runTool(ctx, tool, stepArgs);
    content.push({ type: 'text', text: `Step ${index + 1}, ${tool}${result.isError ? ', failed' : ''}:` }, ...result.content);
    if (result.isError) {
      if (index < steps.length - 1)
        content.push({ type: 'text', text: `Stopped at step ${index + 1} of ${steps.length}; the rest did not run.` });
      return { content, isError: true };
    }
  }
  return { content };
}
